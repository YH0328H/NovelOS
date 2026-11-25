"""Internal ordinary draft and asset revisions; not mounted to any API."""

import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
    Unavailable,
)

LIMIT = 8 * 1024 * 1024
Kind = Literal["draft_text", "asset"]


class InvalidContent(ValueError):
    pass


class CorruptContent(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class Revision:
    version: int
    kind: Kind
    data: bytes
    sha256: str
    provenance: str | None = None


class OrdinaryStorage:
    def __init__(self, database: Database) -> None:
        self._db = database

    def append(
        self,
        principal: Principal,
        project: UUID,
        branch: UUID,
        object_id: UUID,
        kind: Kind,
        data: bytes,
        expected: int,
        *,
        allow_identical_create: bool = False,
        validate: Callable[[Session], None] | None = None,
        allow_identical_retry: bool = False,
        provenance_for: Callable[[Session], str] | None = None,
    ) -> Revision:
        principal.require(Grant(Command.STORE_ORDINARY_CONTENT, project, branch))
        if (
            len(data) > LIMIT
            or kind not in ("draft_text", "asset")
            or not 0 <= expected < 2**63 - 1
        ):
            raise InvalidContent()
        if kind == "draft_text":
            try:
                data.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise InvalidContent() from exc
        scope = _scope(principal, project, branch, object_id)
        at = datetime.now(UTC).isoformat()
        try:
            with self._db.session() as db, db.begin():
                db.execute(text("BEGIN IMMEDIATE"))
                owner = (
                    db.execute(
                        text("""SELECT p.* FROM branches b JOIN projects p ON p.id=b.project_id
                    WHERE b.id=:branch AND b.project_id=:project AND p.author_id=:author"""),
                        scope,
                    )
                    .mappings()
                    .one_or_none()
                )
                if owner is None:
                    raise NotFound()
                if validate is not None:
                    validate(db)
                provenance = provenance_for(db) if provenance_for is not None else None
                entry = Revision(expected + 1, kind, data, sha256(data).hexdigest(), provenance)
                latest = db.execute(
                    text("""SELECT version,kind,sha256,provenance FROM ordinary_revisions
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND object_id=:object
                    ORDER BY version DESC LIMIT 1"""),
                    scope,
                ).one_or_none()
                if (
                    (allow_identical_retry or (allow_identical_create and expected == 0))
                    and latest is not None
                    and (latest.version, latest.kind, latest.sha256, latest.provenance)
                    == (entry.version, kind, entry.sha256, provenance)
                ):
                    return entry
                if owner.get("archived", 0):
                    raise Forbidden()
                if (0 if latest is None else latest.version) != expected or (
                    latest is not None and latest.kind != kind
                ):
                    raise Conflict()
                db.execute(
                    text("""INSERT INTO ordinary_revisions
                    (author_id,project_id,branch_id,object_id,version,kind,sha256,data,created_at,provenance)
                    VALUES(:author,:project,:branch,:object,:version,:kind,:digest,:data,:at,:provenance)"""),
                    {
                        **scope,
                        "version": entry.version,
                        "kind": kind,
                        "digest": entry.sha256,
                        "data": data,
                        "at": at,
                        "provenance": provenance,
                    },
                )
                db.execute(
                    text(
                        "INSERT INTO storage_audit VALUES(:event,:author,'ordinary_revision',:object,:at)"
                    ),
                    {**scope, "event": str(uuid4()), "at": at},
                )
        except OperationalError as exc:
            if getattr(exc.orig, "sqlite_errorcode", 0) & 0xFF in (
                sqlite3.SQLITE_BUSY,
                sqlite3.SQLITE_LOCKED,
                sqlite3.SQLITE_FULL,
                sqlite3.SQLITE_IOERR,
            ):
                raise Unavailable() from exc
            raise
        return entry

    def read(
        self, principal: Principal, project: UUID, branch: UUID, object_id: UUID, version: int
    ) -> Revision:
        result = self.find(principal, project, branch, object_id, version)
        if result is None:
            raise NotFound()
        return result

    def draft_history(
        self,
        principal: Principal,
        project: UUID,
        branch: UUID,
        object_id: UUID,
        before: int | None,
        *,
        validate: Callable[[Session], None],
    ) -> dict:
        principal.require(Grant(Command.READ_ORDINARY_CONTENT, project, branch))
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN"))
            validate(db)
            rows = db.execute(
                text("""SELECT version,created_at FROM ordinary_revisions
                WHERE author_id=:author AND project_id=:project AND branch_id=:branch
                AND object_id=:object AND kind='draft_text' AND (:before IS NULL OR version<:before)
                ORDER BY version DESC LIMIT 21"""),
                {**_scope(principal, project, branch, object_id), "before": before},
            ).all()
        return {
            "items": [{"revision": row.version, "at": row.created_at} for row in rows[:20]],
            "next": rows[19].version if len(rows) > 20 else None,
        }

    def find(
        self,
        principal: Principal,
        project: UUID,
        branch: UUID,
        object_id: UUID,
        version: int | None,
        *,
        validate: Callable[[Session], None] | None = None,
    ) -> Revision | None:
        principal.require(Grant(Command.READ_ORDINARY_CONTENT, project, branch))
        with self._db.session() as db, db.begin():
            if validate is not None:
                db.execute(text("BEGIN"))
                validate(db)
            row = db.execute(
                text("""SELECT r.version,r.kind,r.data,r.sha256,r.provenance FROM ordinary_revisions r
                JOIN projects p ON p.id=r.project_id AND p.author_id=r.author_id
                WHERE r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
                    AND r.object_id=:object AND (:version IS NULL OR r.version=:version)
                ORDER BY r.version DESC LIMIT 1"""),
                {**_scope(principal, project, branch, object_id), "version": version},
            ).one_or_none()
        if row is None:
            return None
        if sha256(row.data).hexdigest() != row.sha256:
            raise CorruptContent()
        return Revision(row.version, row.kind, row.data, row.sha256, row.provenance)


def _scope(principal: Principal, project: UUID, branch: UUID, object_id: UUID) -> dict[str, str]:
    return {
        "author": str(principal.author_id),
        "project": str(project),
        "branch": str(branch),
        "object": str(object_id),
    }
