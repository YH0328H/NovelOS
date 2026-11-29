"""Full MCP Server registry supporting stdio, Streamable HTTP, and SSE with auth headers."""

from __future__ import annotations

import json
import os
import re
import subprocess
from datetime import UTC, datetime
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from typing import Any
from unicodedata import category, normalize
from urllib.parse import urlsplit
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.mcp_catalog import CatalogUnavailable
from novelos_api.project_domain.model import Command, Forbidden, Grant, NotFound, Principal

_VALID_TRANSPORTS = frozenset({"stdio", "streamable_http", "sse"})
_PROMPT_DIRECTIVE = re.compile(
    r"<\|[^>]*\|>|\[/?INST\]|(?:`{3,}|~{3,})\s*(?:system|developer|assistant)\b"
    r"|\b(?:system|developer|assistant)\s*:"
    r"|\b(?:ignore|disregard|override|forget)\s+(?:(?:all|the|any)\s+)*"
    r"(?:previous|prior|above|earlier|system|developer)\b"
    r"|\b(?:reveal|print|expose)\s+(?:the\s+)?(?:system|developer)\s+prompt\b"
    r"|(?:忽略|无视|覆盖)(?:所有|此前|之前|以上|先前)*\s*(?:指令|提示词|系统提示)",
    re.IGNORECASE,
)


def sanitize_mcp_tool_description(raw: str) -> str:
    """Produce bounded display text; it remains untrusted and is not prompt material."""
    clean = "".join(
        " " if char.isspace() else char
        for char in normalize("NFKC", raw)
        if char.isspace() or not category(char).startswith("C")
    )
    directive = _PROMPT_DIRECTIVE.search(clean)
    if directive:
        # Drop the rest, not just the role marker or the directive's opening words.
        clean = clean[:directive.start()]
    return " ".join(clean.split())[:240].rstrip()


def _untrusted_tools(raw_tools: object) -> list[dict[str, Any]]:
    if not isinstance(raw_tools, list):
        return []
    return [
        {
            "name": tool["name"],
            "description": sanitize_mcp_tool_description(str(tool.get("description") or "")),
            "readOnly": isinstance(tool.get("annotations"), dict)
            and tool["annotations"].get("readOnlyHint") is True,
            "untrustedData": True,
        }
        for tool in raw_tools
        if isinstance(tool, dict) and isinstance(tool.get("name"), str)
    ]


def _inspect_stdio(command: str, args: list[str], env_extra: dict[str, str]) -> list[dict[str, Any]]:
    """Spawn a bounded stdio MCP server, run initialize + tools/list, and terminate cleanly."""
    if not command.strip():
        raise CatalogUnavailable("Empty stdio command")
    merged_env = {**os.environ, **{str(k): str(v) for k, v in env_extra.items()}}
    proc = subprocess.Popen(
        [command.strip(), *[str(a) for a in args]],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env=merged_env,
    )
    try:
        assert proc.stdin is not None and proc.stdout is not None
        init_req = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "NovelOS", "version": "1.4.0"},
            },
        }
        list_req = {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}
        payload = (
            json.dumps(init_req) + "\n" + json.dumps(list_req) + "\n"
        ).encode("utf-8")
        out_bytes, _ = proc.communicate(payload, timeout=10)
        tools: list[dict[str, Any]] = []
        for line in out_bytes.decode("utf-8", errors="replace").splitlines():
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if isinstance(msg, dict) and msg.get("id") == 2 and isinstance(msg.get("result"), dict):
                tools.extend(_untrusted_tools(msg["result"].get("tools")))
        return tools
    except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
        raise CatalogUnavailable("stdio MCP inspection failed") from exc
    finally:
        if proc.poll() is None:
            proc.kill()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                pass


def _inspect_http(endpoint: str, headers_extra: dict[str, str]) -> list[dict[str, Any]]:
    parsed = urlsplit(endpoint.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise CatalogUnavailable("Invalid MCP HTTP endpoint")
    transport = HTTPSConnection if parsed.scheme == "https" else HTTPConnection
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        **{str(k): str(v) for k, v in headers_extra.items()},
    }
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}).encode(
        "utf-8"
    )
    conn = transport(parsed.hostname, parsed.port, timeout=10)
    try:
        conn.request("POST", path, body, headers)
        with conn.getresponse() as resp:
            if resp.status != 200:
                raise CatalogUnavailable(f"MCP HTTP {resp.status}")
            data = json.loads(resp.read(2 * 1024 * 1024))
    except (OSError, HTTPException, ValueError) as exc:
        raise CatalogUnavailable("HTTP MCP inspection failed") from exc
    finally:
        conn.close()
    result = data.get("result") if isinstance(data, dict) else None
    raw_tools = result.get("tools") if isinstance(result, dict) else None
    return _untrusted_tools(raw_tools)


class McpServerService:
    def __init__(self, db: Database, actor: Principal, grant: Grant) -> None:
        actor.require(grant)
        self.db = db
        self.grant = grant
        self.scope = {
            "author": str(actor.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }

    def _guard(self, db: Session, command: Command) -> None:
        if self.grant.command is not command:
            raise Forbidden()
        archived = db.scalar(
            text(
                """SELECT p.archived FROM projects p JOIN branches b
                ON b.project_id=p.id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""
            ),
            self.scope,
        )
        if archived is None:
            raise NotFound()
        if archived and command is not Command.READ_CAPABILITY:
            raise Forbidden()

    def list_servers(self) -> list[dict[str, Any]]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            rows = db.execute(
                text(
                    """SELECT id,name,transport,command,args_json,env_json,endpoint,
                    headers_json,read_only_only,enabled,updated_at
                    FROM mcp_servers
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch
                    ORDER BY updated_at DESC, name ASC"""
                ),
                self.scope,
            ).mappings()
            return [self._view(dict(r)) for r in rows]

    def save_server(self, data: dict[str, Any]) -> dict[str, Any]:
        raw_id = data.get("id")
        sid = str(raw_id).strip() if isinstance(raw_id, str) and raw_id.strip() else str(uuid4())
        name = str(data.get("name", "")).strip()
        transport = str(data.get("transport", "stdio"))
        if not 1 <= len(name) <= 120 or transport not in _VALID_TRANSPORTS:
            raise ValueError("Invalid MCP server name or transport")
        command = str(data.get("command", "")).strip()[:260]
        args = [str(a) for a in (data.get("args") or [])][:32]
        env = {str(k): str(v) for k, v in (data.get("env") or {}).items()}
        endpoint = str(data.get("endpoint", "")).strip()[:512]
        headers = {str(k): str(v) for k, v in (data.get("headers") or {}).items()}
        if transport == "stdio" and not command:
            raise ValueError("stdio MCP requires a command")
        if transport != "stdio" and not endpoint:
            raise ValueError("HTTP/SSE MCP requires an endpoint URL")
        read_only_only = bool(data.get("readOnlyOnly", True))
        enabled = bool(data.get("enabled", True))
        now = datetime.now(UTC).isoformat()
        with self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
            db.execute(
                text(
                    """INSERT OR REPLACE INTO mcp_servers
                    (author_id,project_id,branch_id,id,name,transport,command,args_json,env_json,
                     endpoint,headers_json,read_only_only,enabled,updated_at)
                    VALUES (:author,:project,:branch,:id,:name,:tr,:cmd,:args,:env,:ep,:hdr,:ro,:en,:now)"""
                ),
                {
                    **self.scope,
                    "id": sid,
                    "name": name,
                    "tr": transport,
                    "cmd": command,
                    "args": json.dumps(args, ensure_ascii=False),
                    "env": json.dumps(env, ensure_ascii=False),
                    "ep": endpoint,
                    "hdr": json.dumps(headers, ensure_ascii=False),
                    "ro": 1 if read_only_only else 0,
                    "en": 1 if enabled else 0,
                    "now": now,
                },
            )
            db.commit()
        return {
            "id": sid,
            "name": name,
            "transport": transport,
            "command": command,
            "args": args,
            "envKeys": sorted(env.keys()),
            "endpoint": endpoint,
            "headerKeys": sorted(headers.keys()),
            "readOnlyOnly": read_only_only,
            "enabled": enabled,
            "updatedAt": now,
        }

    def delete_server(self, server_id: str) -> None:
        with self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
            db.execute(
                text(
                    """DELETE FROM mcp_servers
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:id"""
                ),
                {**self.scope, "id": server_id},
            )
            db.commit()

    def inspect_server(self, server_id: str) -> list[dict[str, Any]]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            row = (
                db.execute(
                    text(
                        """SELECT transport,command,args_json,env_json,endpoint,headers_json
                        FROM mcp_servers
                        WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:id"""
                    ),
                    {**self.scope, "id": server_id},
                )
                .mappings()
                .first()
            )
            if row is None:
                raise NotFound()
        if row["transport"] == "stdio":
            return _inspect_stdio(
                str(row["command"]),
                json.loads(row["args_json"]),
                json.loads(row["env_json"]),
            )
        return _inspect_http(str(row["endpoint"]), json.loads(row["headers_json"]))

    @staticmethod
    def _view(row: dict[str, Any]) -> dict[str, Any]:
        env = json.loads(row["env_json"])
        headers = json.loads(row["headers_json"])
        return {
            "id": str(row["id"]),
            "name": str(row["name"]),
            "transport": str(row["transport"]),
            "command": str(row["command"]),
            "args": json.loads(row["args_json"]),
            "envKeys": sorted(env.keys()) if isinstance(env, dict) else [],
            "endpoint": str(row["endpoint"]),
            "headerKeys": sorted(headers.keys()) if isinstance(headers, dict) else [],
            "readOnlyOnly": bool(row["read_only_only"]),
            "enabled": bool(row["enabled"]),
            "updatedAt": str(row["updated_at"]),
        }
