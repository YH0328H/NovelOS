"""Local declarative skills and specialists without tools or executable code."""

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
from novelos_api.story_agents import SPECIALISTS

CAPABILITY_REVISION = "0015_capability_revisions"
AGENT_REVISION = "0021_agent_definitions"
_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"
_FIELDS = "id,version,name,instruction,enabled,at"


class SkillRegistry:
    _table = "capability_revisions"
    _fields = _FIELDS
    _extra_columns = ""
    _extra_values = ""

    def __init__(self, db: Database, actor: Principal, grant: Grant) -> None:
        actor.require(grant)
        self.db, self.grant = db, grant
        self.scope = {
            "author": str(actor.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }

    def _guard(self, db: Session, command: Command) -> None:
        if self.grant.command is not command:
            raise Forbidden()
        archived = db.scalar(
            text("""SELECT p.archived FROM projects p JOIN branches b
            ON b.project_id=p.id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
            self.scope,
        )
        if archived is None:
            raise NotFound()
        if archived and command is not Command.READ_CAPABILITY:
            raise Forbidden()

    @staticmethod
    def _view(row) -> dict:
        return {**dict(row), "enabled": bool(row["enabled"])}

    def list(self, after: UUID | None) -> list[dict]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            rows = db.execute(
                text(f"""SELECT {self._fields} FROM {self._table} WHERE {_SCOPE}
                AND id>:after AND (id,version) IN (SELECT id,max(version) FROM {self._table}
                    WHERE {_SCOPE} GROUP BY id) ORDER BY id LIMIT 20"""),
                {**self.scope, "after": str(after) if after else ""},
            ).mappings()
            return [self._view(row) for row in rows]

    def _fetch(self, db: Session, identifier: UUID, version: int | None):
        return (
            db.execute(
                text(f"""SELECT {self._fields} FROM {self._table} WHERE {_SCOPE}
            AND id=:id AND (:version IS NULL OR version=:version) ORDER BY version DESC LIMIT 1"""),
                {**self.scope, "id": str(identifier), "version": version},
            )
            .mappings()
            .first()
        )

    def read(self, identifier: UUID, version: int) -> dict:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            row = self._fetch(db, identifier, version)
            if row is None:
                raise NotFound()
            return self._view(row)

    def bind(self, db: Session, identifier: UUID, version: int) -> dict:
        return self._bind(db, identifier, version, Command.CONTROL_WORKFLOW)

    def bind_specialist(self, identifier: UUID, version: int) -> dict:
        with self.db.session() as db:
            return self._bind(db, identifier, version, Command.CONSULT_SPECIALIST)

    def _bind(self, db: Session, identifier: UUID, version: int, command: Command) -> dict:
        self._guard(db, command)
        head = self._fetch(db, identifier, None)
        if head is None:
            raise NotFound()
        if head.version != version or not head.enabled:
            raise Conflict()
        return {key: head[key] for key in ("id", "version", "name", "instruction")}

    def pinned(self, identifier: UUID, version: int) -> dict:
        with self.db.session() as db:
            self._guard(db, Command.CONTROL_WORKFLOW)
            row = self._fetch(db, identifier, version)
            if row is None or not row.enabled:
                raise NotFound()
            return self._view(row)

    def save(
        self,
        command: UUID,
        identifier: UUID | None,
        expected: int,
        name: object,
        instruction: object,
        enabled: object,
        *,
        role: object = None,
    ) -> dict:
        valid_role = isinstance(role, str) and role in SPECIALISTS if self._extra_columns else role is None
        if (
            (identifier is None) != (expected == 0)
            or not isinstance(name, str)
            or not 1 <= len(name.strip()) <= 120
            or not name.strip().isprintable()
            or not isinstance(instruction, str)
            or not 1 <= len(instruction.strip()) <= 2000
            or "\0" in instruction
            or type(enabled) is not bool
            or not valid_role
        ):
            raise ValueError("Invalid capability definition")
        with self.db.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            self._guard(db, Command.WRITE_CAPABILITY)
            values = {
                **self.scope,
                "id": str(identifier or command),
                "command": str(command),
                "version": expected + 1,
                "name": name.strip(),
                "instruction": instruction.strip(),
                "enabled": int(enabled),
                "at": datetime.now(UTC).isoformat(),
            }
            if self._extra_columns:
                values["role"] = role
            prior = (
                db.execute(
                    text(f"""SELECT * FROM {self._table} WHERE author_id=:author
                AND command_id=:command"""),
                    values,
                )
                .mappings()
                .first()
            )
            if prior is not None:
                if (prior.project_id, prior.branch_id) != (values["project"], values["branch"]):
                    raise Conflict()
                if any(
                    prior[key] != values[key]
                    for key in self._fields.split(",") if key != "at"
                ):
                    raise Conflict()
                return self._view({key: prior[key] for key in self._fields.split(",")})
            head = self._fetch(db, identifier or command, None)
            if identifier is not None and head is None:
                raise NotFound()
            if (head.version if head else 0) != expected:
                raise Conflict()
            row = (
                db.execute(
                    text(f"""INSERT INTO {self._table}
                (id,author_id,project_id,branch_id,version,command_id,name,instruction,enabled,at{self._extra_columns})
                VALUES (:id,:author,:project,:branch,:version,:command,:name,:instruction,:enabled,:at{self._extra_values})
                RETURNING {self._fields}"""),
                    values,
                )
                .mappings()
                .one()
            )
            db.execute(
                text(
                    "INSERT INTO storage_audit VALUES(:event,:author,'capability_revision',:id,:at)"
                ),
                {**values, "event": str(uuid4())},
            )
            return self._view(row)


class AgentRegistry(SkillRegistry):
    _table = "agent_definitions"
    _fields = _FIELDS + ",role"
    _extra_columns = ",role"
    _extra_values = ",:role"

    def resolve(self, identifier: UUID, version: int, *, for_start: bool) -> dict:
        with self.db.session() as db:
            db.execute(text("BEGIN"))
            self._guard(db, Command.CONSULT_SPECIALIST)
            head = self._fetch(db, identifier, None if for_start else version)
            if head is None:
                raise NotFound()
            if head.version != version or not head.enabled:
                raise Conflict()
            return self._view(head)
