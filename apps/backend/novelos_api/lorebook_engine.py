"""SillyTavern/NovelAI-inspired Recursive Dynamic Lorebook activation engine."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.context_compactor import estimate_tokens
from novelos_api.core.database import Database
from novelos_api.project_domain.model import Command, Forbidden, Grant, NotFound, Principal

PHASE_C_REVISION = "0029_memory_graph_lorebook_rag"
_VALID_LOGIC = frozenset({"OR", "AND", "REGEX"})


@dataclass(frozen=True, slots=True)
class LorebookEntry:
    id: str
    title: str
    keys: tuple[str, ...]
    secondary_keys: tuple[str, ...]
    logic: str
    scan_depth: int
    recursive_enabled: bool
    priority: int
    token_budget: int
    content: str
    enabled: bool
    updated_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "keys": list(self.keys),
            "secondaryKeys": list(self.secondary_keys),
            "logic": self.logic,
            "scanDepth": self.scan_depth,
            "recursiveEnabled": self.recursive_enabled,
            "priority": self.priority,
            "tokenBudget": self.token_budget,
            "content": self.content,
            "enabled": self.enabled,
            "updatedAt": self.updated_at,
        }


def _matches(entry: LorebookEntry, haystack: str) -> list[str]:
    """Return matched trigger keys for an entry against haystack text."""
    if not entry.enabled or not entry.keys or not haystack:
        return []
    lower = haystack.lower()
    matched_primary: list[str] = []
    if entry.logic == "REGEX":
        for pat in entry.keys:
            try:
                if re.search(pat, haystack, re.IGNORECASE):
                    matched_primary.append(pat)
            except re.error:
                continue
        return matched_primary

    for key in entry.keys:
        if key.lower() in lower:
            matched_primary.append(key)
    if not matched_primary:
        return []
    if entry.logic == "AND" and entry.secondary_keys:
        matched_secondary = [sk for sk in entry.secondary_keys if sk.lower() in lower]
        if not matched_secondary:
            return []
        return [*matched_primary, *matched_secondary]
    return matched_primary


def activate_lorebook(
    entries: list[LorebookEntry],
    seed_text: str,
    *,
    max_depth: int = 3,
    total_token_budget: int = 4096,
) -> dict[str, Any]:
    """Run cycle-safe recursive Lorebook activation sorted by priority within token budget."""
    ordered = sorted(
        (e for e in entries if e.enabled),
        key=lambda e: (-e.priority, e.title),
    )
    activated: list[dict[str, Any]] = []
    visited: set[str] = set()
    used_tokens = 0
    current_scan_text = seed_text

    for depth in range(max_depth):
        newly_triggered: list[LorebookEntry] = []
        for entry in ordered:
            if entry.id in visited:
                continue
            hits = _matches(entry, current_scan_text)
            if not hits:
                continue
            entry_tokens = min(entry.token_budget, estimate_tokens(entry.content))
            if used_tokens + entry_tokens > total_token_budget:
                continue
            visited.add(entry.id)
            used_tokens += entry_tokens
            activated.append(
                {
                    "id": entry.id,
                    "title": entry.title,
                    "depth": depth,
                    "matchedKeys": hits,
                    "tokens": entry_tokens,
                    "content": entry.content,
                }
            )
            if entry.recursive_enabled:
                newly_triggered.append(entry)
        if not newly_triggered:
            break
        current_scan_text = "\n".join(e.content for e in newly_triggered)

    return {
        "activated": activated,
        "totalTokens": used_tokens,
        "budget": total_token_budget,
    }


class LorebookService:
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

    @staticmethod
    def _row_to_entry(row: dict[str, Any]) -> LorebookEntry:
        return LorebookEntry(
            id=str(row["id"]),
            title=str(row["title"]),
            keys=tuple(str(k) for k in json.loads(row["keys_json"])),
            secondary_keys=tuple(str(k) for k in json.loads(row["secondary_keys_json"])),
            logic=str(row["logic"]),
            scan_depth=int(row["scan_depth"]),
            recursive_enabled=bool(row["recursive_enabled"]),
            priority=int(row["priority"]),
            token_budget=int(row["token_budget"]),
            content=str(row["content"]),
            enabled=bool(row["enabled"]),
            updated_at=str(row["updated_at"]),
        )

    def list_entries(self) -> list[dict[str, Any]]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            rows = db.execute(
                text(
                    """SELECT id,title,keys_json,secondary_keys_json,logic,scan_depth,
                    recursive_enabled,priority,token_budget,content,enabled,updated_at
                    FROM lorebook_entries
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch
                    ORDER BY priority DESC, title ASC"""
                ),
                self.scope,
            ).mappings()
            return [self._row_to_entry(dict(r)).to_dict() for r in rows]

    def save_entry(self, data: dict[str, Any]) -> dict[str, Any]:
        raw_id = data.get("id")
        eid = str(raw_id).strip() if isinstance(raw_id, str) and raw_id.strip() else str(uuid4())
        title = str(data.get("title", "")).strip()
        content = str(data.get("content", "")).strip()
        if not 1 <= len(title) <= 120 or not 1 <= len(content) <= 16_000:
            raise ValueError("Invalid lorebook title or content")
        logic = str(data.get("logic", "OR"))
        if logic not in _VALID_LOGIC:
            raise ValueError("Invalid lorebook logic")
        keys = [str(k).strip() for k in (data.get("keys") or []) if str(k).strip()][:32]
        sec_keys = [str(k).strip() for k in (data.get("secondaryKeys") or []) if str(k).strip()][:32]
        if not keys:
            raise ValueError("At least one trigger key is required")
        scan_depth = max(1, min(int(data.get("scanDepth", 4)), 32))
        recursive = bool(data.get("recursiveEnabled", True))
        priority = max(0, min(int(data.get("priority", 100)), 1000))
        budget = max(64, min(int(data.get("tokenBudget", 600)), 8192))
        enabled = bool(data.get("enabled", True))
        now = datetime.now(UTC).isoformat()
        with self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
            db.execute(
                text(
                    """INSERT OR REPLACE INTO lorebook_entries
                    (author_id,project_id,branch_id,id,title,keys_json,secondary_keys_json,
                     logic,scan_depth,recursive_enabled,priority,token_budget,content,enabled,updated_at)
                    VALUES (:author,:project,:branch,:id,:title,:keys,:sec,:logic,:depth,
                            :rec,:prio,:budget,:content,:enabled,:now)"""
                ),
                {
                    **self.scope,
                    "id": eid,
                    "title": title,
                    "keys": json.dumps(keys, ensure_ascii=False),
                    "sec": json.dumps(sec_keys, ensure_ascii=False),
                    "logic": logic,
                    "depth": scan_depth,
                    "rec": 1 if recursive else 0,
                    "prio": priority,
                    "budget": budget,
                    "content": content,
                    "enabled": 1 if enabled else 0,
                    "now": now,
                },
            )
            db.commit()
        return LorebookEntry(
            eid,
            title,
            tuple(keys),
            tuple(sec_keys),
            logic,
            scan_depth,
            recursive,
            priority,
            budget,
            content,
            enabled,
            now,
        ).to_dict()

    def delete_entry(self, entry_id: str) -> None:
        with self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
            db.execute(
                text(
                    """DELETE FROM lorebook_entries
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:id"""
                ),
                {**self.scope, "id": entry_id},
            )
            db.commit()

    def simulate_activation(self, sample_text: str, total_budget: int = 4096) -> dict[str, Any]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            rows = db.execute(
                text(
                    """SELECT id,title,keys_json,secondary_keys_json,logic,scan_depth,
                    recursive_enabled,priority,token_budget,content,enabled,updated_at
                    FROM lorebook_entries
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch"""
                ),
                self.scope,
            ).mappings()
            entries = [self._row_to_entry(dict(r)) for r in rows]
        return activate_lorebook(entries, sample_text, total_token_budget=total_budget)
