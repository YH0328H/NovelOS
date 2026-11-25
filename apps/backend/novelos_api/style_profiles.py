"""Explicit author style decisions; no inferred preferences are promoted."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
)

STYLE_REVISION = "0014_style_profiles"


def _profile(layer: str, project: str, branch: str, chapter: str | None) -> str:
    if layer == "author" and chapter is None:
        return "author"
    if layer == "project" and chapter is None:
        return f"project:{project}"
    if layer == "chapter" and chapter is not None:
        return f"chapter:{project}:{branch}:{chapter}"
    raise ValueError("Invalid style layer")


def _head(db: Session, author: str, profile: str, version: int | None = None):
    return (
        db.execute(
            text("""SELECT id,version,content,frozen,at FROM style_revisions
        WHERE author_id=:author AND profile=:profile AND (:version IS NULL OR version=:version)
        ORDER BY version DESC LIMIT 1"""),
            {"author": author, "profile": profile, "version": version},
        )
        .mappings()
        .first()
    )


def style_sources(db: Session, scope: dict[str, str], chapter: UUID):
    if not db.scalar(text("SELECT 1 FROM sqlite_master WHERE name='style_revisions'")):
        return []
    rows = []
    for layer in ("author", "project", "chapter"):
        row = _head(
            db,
            scope["author"],
            _profile(
                layer,
                scope["project"],
                scope["branch"],
                str(chapter) if layer == "chapter" else None,
            ),
        )
        if row and row.content.strip():
            rows.append((layer, row))
    return rows


class StyleProfiles:
    def __init__(
        self, database: Database, actor: Principal, grant: Grant, layer: str, chapter: UUID | None
    ) -> None:
        if grant.command not in (Command.READ_STYLE, Command.WRITE_STYLE):
            raise Forbidden()
        actor.require(grant)
        self._db, self._grant = database, grant
        self._author = str(actor.author_id)
        self._project = str(grant.project_id)
        self._branch = str(grant.branch_id)
        self._chapter = str(chapter) if chapter is not None else None
        self._profile = _profile(
            layer,
            self._project,
            self._branch,
            self._chapter,
        )
        self._params = {
            "author": self._author,
            "project": self._project,
            "branch": self._branch,
            "chapter": self._chapter,
            "profile": self._profile,
        }

    def _scope(self, db: Session, write: bool) -> None:
        if self._grant.command is not (Command.WRITE_STYLE if write else Command.READ_STYLE):
            raise Forbidden()
        archived = db.scalar(
            text("""SELECT p.archived FROM projects p JOIN branches b ON b.project_id=p.id
            WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
            self._params,
        )
        if archived is None:
            raise NotFound()
        if write and archived:
            raise Forbidden()
        if self._params["chapter"] is not None and not db.scalar(
            text("""SELECT 1 FROM story_draft_revisions
            WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:chapter
            AND json_extract(payload,'$.kind')='chapter' LIMIT 1"""),
            self._params,
        ):
            raise NotFound()

    @staticmethod
    def _view(row):
        return None if row is None else {**dict(row), "frozen": bool(row.frozen)}

    def read(self, version: int | None):
        with self._db.session() as db:
            db.execute(text("BEGIN"))
            self._scope(db, False)
            row = _head(db, self._author, self._profile, version)
            if row is None and version is not None:
                raise NotFound()
            return self._view(row)

    def read_source(self, identifier: UUID, version: int) -> dict:
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN"))
            self._scope(db, False)
            project, branch, chapter = self._project, self._branch, self._chapter
            if chapter is None:
                raise ValueError("A chapter is required for a style source")
            profiles = {
                layer: _profile(layer, project, branch, chapter if layer == "chapter" else None)
                for layer in ("author", "project", "chapter")
            }
            row = (
                db.execute(
                    text("""SELECT id,version,content,frozen,at,profile FROM style_revisions
                WHERE author_id=:author AND id=:id AND version=:version
                AND profile IN (:author_profile,:project_profile,:chapter_profile)"""),
                    {
                        "author": self._params["author"],
                        "id": str(identifier),
                        "version": version,
                        **{f"{layer}_profile": key for layer, key in profiles.items()},
                    },
                )
                .mappings()
                .one_or_none()
            )
            if row is None:
                raise NotFound()
            layer = next(layer for layer, profile in profiles.items() if profile == row.profile)
            return {
                **{key: row[key] for key in ("id", "version", "content", "at")},
                "frozen": bool(row.frozen),
                "layer": layer,
            }

    def save(self, command: UUID, expected: int, content: object, frozen: object):
        if (
            not isinstance(content, str)
            or len(content) > 3000
            or "\0" in content
            or type(frozen) is not bool
        ):
            raise ValueError("Invalid style profile")
        content = content.strip()
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            self._scope(db, True)
            params = {
                **self._params,
                "command": str(command),
                "content": content,
                "frozen": int(frozen),
                "version": expected + 1,
                "at": datetime.now(UTC).isoformat(),
                "id": str(uuid4()),
            }
            replay = (
                db.execute(
                    text(
                        "SELECT * FROM style_revisions WHERE author_id=:author AND command_id=:command"
                    ),
                    params,
                )
                .mappings()
                .first()
            )
            if replay is not None:
                if any(
                    replay[key] != params[key]
                    for key in ("profile", "content", "frozen", "version")
                ):
                    raise Conflict()
                return self._view(_head(db, self._author, self._profile, expected + 1))
            head = _head(db, self._author, self._profile)
            if expected != (head.version if head else 0):
                raise Conflict()
            if head and head.frozen and content != head.content:
                raise Forbidden()
            row = (
                db.execute(
                    text("""INSERT INTO style_revisions VALUES
                (:id,:author,:profile,:version,:command,:content,:frozen,:at)
                RETURNING id,version,content,frozen,at"""),
                    params,
                )
                .mappings()
                .one()
            )
            db.execute(
                text("INSERT INTO storage_audit VALUES(:event,:author,'style_revision',:id,:at)"),
                {**params, "event": str(uuid4())},
            )
            return self._view(row)
