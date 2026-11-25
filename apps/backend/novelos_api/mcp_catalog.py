"""Author-initiated MCP requests with no implicit workspace data."""

from hashlib import sha256
from http.client import HTTPConnection, HTTPException, HTTPResponse
from json import dumps, loads
from re import fullmatch
from socket import SHUT_RDWR, socket
from threading import Timer
from time import monotonic
from urllib.parse import urlsplit

_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")
_BODY_LIMIT = 128 * 1024


class CatalogUnavailable(Exception):
    pass


class ToolChanged(Exception):
    pass


def _fingerprint(value: object) -> str:
    return sha256(dumps(value, sort_keys=True, allow_nan=False).encode()).hexdigest()


def validate_tool_request(
    endpoint: object, name: object, revision: object, arguments: object
) -> None:
    _endpoint(endpoint)
    if (
        not isinstance(name, str)
        or not fullmatch(r"[A-Za-z0-9_.-]{1,128}", name)
        or not isinstance(revision, str)
        or not fullmatch(r"[0-9a-f]{64}", revision)
        or not isinstance(arguments, dict)
    ):
        raise ValueError("Invalid MCP tool request")
    try:
        if len(dumps(arguments, allow_nan=False)) > 8192:
            raise ValueError("MCP arguments exceed limit")
    except RecursionError as exc:
        raise ValueError("MCP arguments exceed nesting limit") from exc


def call_tool(endpoint: object, name: str, revision: str, arguments: dict) -> dict:
    validate_tool_request(endpoint, name, revision, arguments)
    return discover_catalog(endpoint, selection=(name, revision, arguments))


def _interrupt(connection: socket) -> None:
    try:
        connection.shutdown(SHUT_RDWR)
    except OSError:
        pass


def _endpoint(raw: object) -> tuple[str, int, str]:
    if (
        not isinstance(raw, str)
        or len(raw) > 256
        or not fullmatch(
            r"http://(?:127\.0\.0\.1|\[::1\]):[0-9]{1,5}/[A-Za-z0-9._~/-]*",
            raw,
        )
    ):
        raise ValueError("Expected a literal loopback MCP endpoint")
    url = urlsplit(raw)
    if not url.port or url.hostname is None:
        raise ValueError("Expected a loopback port")
    return url.hostname, url.port, url.path


def _message(response: HTTPResponse, identifier: int, deadline: float) -> dict:
    mime = response.getheader("Content-Type", "").split(";", 1)[0].strip().lower()
    if mime == "application/json":
        body = response.read(_BODY_LIMIT + 1)
        if len(body) > _BODY_LIMIT or monotonic() >= deadline:
            raise CatalogUnavailable()
        result = loads(body)
        if (
            isinstance(result, dict)
            and type(result.get("id")) is int
            and result["id"] == identifier
        ):
            return result
    elif mime == "text/event-stream":
        remaining, data = _BODY_LIMIT, []
        while remaining and monotonic() < deadline:
            line = response.readline(remaining + 1)
            remaining -= len(line)
            if not line or remaining < 0:
                break
            line = line.rstrip(b"\r\n")
            if line.startswith(b"data:"):
                data.append(line[5:].removeprefix(b" "))
            elif not line and data:
                result = loads(b"\n".join(data))
                if (
                    isinstance(result, dict)
                    and type(result.get("id")) is int
                    and result["id"] == identifier
                ):
                    return result
                data.clear()
    raise CatalogUnavailable()


def _label(value: object, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value[:limit].split())


def discover_catalog(endpoint: object, *, selection: tuple[str, str, dict] | None = None) -> dict:
    host, port, path = _endpoint(endpoint)
    session = None
    version = None
    deadline = monotonic() + 4

    def exchange(method: str, params: dict, identifier: int | None = None, *, delete: bool = False):
        headers = {
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
        }
        if version:
            headers["MCP-Protocol-Version"] = version
        if session:
            headers["Mcp-Session-Id"] = session
        request: dict[str, object] = {"jsonrpc": "2.0", "method": method, "params": params}
        if identifier is not None:
            request["id"] = identifier
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise CatalogUnavailable()
        conn = HTTPConnection(host, port, timeout=min(1.5, remaining))
        watchdog = None
        try:
            conn.connect()
            watchdog = Timer(max(0, deadline - monotonic()), _interrupt, (conn.sock,))
            watchdog.daemon = True
            watchdog.start()
            conn.request(
                "DELETE" if delete else "POST", path, None if delete else dumps(request), headers
            )
            with conn.getresponse() as response:
                if delete:
                    return None
                if identifier is None:
                    if response.status != 202:
                        raise CatalogUnavailable()
                    return None
                if response.status != 200:
                    raise CatalogUnavailable()
                reply = _message(response, identifier, deadline)
                if (
                    reply.get("jsonrpc") != "2.0"
                    or "error" in reply
                    or not isinstance(reply.get("result"), dict)
                ):
                    raise CatalogUnavailable()
                return reply["result"], response.getheader("Mcp-Session-Id")
        finally:
            if watchdog is not None:
                watchdog.cancel()
            conn.close()

    try:
        result, session = exchange(
            "initialize",
            {
                "protocolVersion": _VERSIONS[0],
                "capabilities": {},
                "clientInfo": {"name": "NovelOS", "version": "1"},
            },
            1,
        )
        if session is not None and not fullmatch(r"[\x21-\x7e]{1,256}", session):
            session = None
            raise CatalogUnavailable()
        version = result.get("protocolVersion")
        capabilities = result.get("capabilities")
        server = result.get("serverInfo")
        if (
            version not in _VERSIONS
            or not isinstance(capabilities, dict)
            or not isinstance(server, dict)
        ):
            raise CatalogUnavailable()
        name = _label(server.get("name"), 128)
        if not name:
            raise CatalogUnavailable()
        exchange("notifications/initialized", {})
        tools = []
        names = set()
        cursor = None
        for identifier in range(2, 6) if "tools" in capabilities else ():
            page, _ = exchange("tools/list", {"cursor": cursor} if cursor else {}, identifier)
            items = page.get("tools")
            if not isinstance(items, list):
                raise CatalogUnavailable()
            for item in items:
                tool_name = item.get("name") if isinstance(item, dict) else None
                if (
                    not isinstance(tool_name, str)
                    or not fullmatch(r"[A-Za-z0-9_.-]{1,128}", tool_name)
                    or tool_name in names
                    or not isinstance(item.get("inputSchema"), dict)
                ):
                    raise CatalogUnavailable()
                annotations = item.get("annotations")
                readonly = isinstance(annotations, dict) and annotations.get("readOnlyHint") is True
                revision = _fingerprint([endpoint, version, server, item])
                if selection is not None and tool_name == selection[0]:
                    if not readonly or revision != selection[1]:
                        raise ToolChanged()
                    output, _ = exchange(
                        "tools/call", {"name": tool_name, "arguments": selection[2]}, 6
                    )
                    if (
                        not isinstance(output.get("content"), list)
                        or type(output.get("isError", False)) is not bool
                    ):
                        raise CatalogUnavailable()
                    structured = output.get("structuredContent")
                    if structured is not None and not isinstance(structured, dict):
                        raise CatalogUnavailable()
                    dumps(structured, allow_nan=False)
                    return {
                        "isError": output.get("isError", False),
                        "text": [
                            block["text"][:8192]
                            for block in output["content"][:32]
                            if isinstance(block, dict)
                            and block.get("type") == "text"
                            and isinstance(block.get("text"), str)
                        ],
                        "structuredContent": structured,
                    }
                tools.append(
                    {
                        "name": tool_name,
                        "description": _label(item.get("description"), 360),
                        "declaredReadOnly": readonly,
                        "revision": revision,
                        "schema": dumps(item["inputSchema"], ensure_ascii=True, sort_keys=True)[
                            :4096
                        ],
                    }
                )
                names.add(tool_name)
                if len(tools) >= 64:
                    if selection is not None:
                        raise ToolChanged()
                    return {
                        "server": name,
                        "version": _label(server.get("version"), 64),
                        "protocol": version,
                        "tools": tools,
                        "truncated": True,
                    }
            next_cursor = page.get("nextCursor")
            if next_cursor is not None and (
                not isinstance(next_cursor, str)
                or not 1 <= len(next_cursor) <= 512
                or next_cursor == cursor
            ):
                raise CatalogUnavailable()
            cursor = next_cursor
            if cursor is None:
                break
        if selection is not None:
            raise ToolChanged()
        return {
            "server": name,
            "version": _label(server.get("version"), 64),
            "protocol": version,
            "tools": tools,
            "truncated": cursor is not None,
        }
    except (OSError, HTTPException, ValueError, RecursionError) as exc:
        raise CatalogUnavailable() from exc
    finally:
        if session and version in _VERSIONS:
            try:
                exchange("", {}, delete=True)
            except (OSError, HTTPException, CatalogUnavailable):
                pass
