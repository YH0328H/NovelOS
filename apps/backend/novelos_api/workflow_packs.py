"""Local declarative workflow packs; graphs grant no new capabilities."""

from datetime import UTC, datetime
from json import dumps, loads
from uuid import UUID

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
    ordinary_name,
)
from novelos_api.workflow_plan import PLANS, SPECIALIST_PLANS, compose

PACK_REVISION = "0018_workflow_packs"
_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"
_FIELDS = "id,version,name,enabled,graph,at"


def pack_definition(identifier: str, version: int) -> str:
    return f"pack:{identifier}:{version}"


def pack_reference(value: str) -> tuple[str, int]:
    parts = value.split(":")
    if (
        len(parts) != 3
        or parts[0] != "pack"
        or not parts[2].isascii()
        or not parts[2].isdigit()
        or len(parts[2]) > 16
    ):
        raise ValueError("Unknown workflow definition")
    identifier, version = str(UUID(parts[1])), int(parts[2])
    if value != pack_definition(identifier, version) or not 1 <= version < 2**53:
        raise ValueError("Invalid workflow pack version")
    return identifier, version


def _head(db: Session, scope: dict, identifier: str, version: int | None = None):
    return (
        db.execute(
            text(f"""SELECT {_FIELDS} FROM workflow_packs
        WHERE {_SCOPE} AND id=:id AND (:version IS NULL OR version=:version)
        ORDER BY version DESC LIMIT 1"""),
            {**scope, "id": identifier, "version": version},
        )
        .mappings()
        .first()
    )


def resolve_plan(db: Session, scope: dict, definition: str, *, starting: bool = False):
    if definition in PLANS:
        return PLANS[definition], None
    if definition in SPECIALIST_PLANS:
        return SPECIALIST_PLANS[definition], None
    identifier, version = pack_reference(definition)
    row = _head(db, scope, identifier, None if starting else version)
    if row is None:
        raise NotFound()
    if row.version != version or not row.enabled:
        raise Conflict()
    return compose(loads(row.graph)), row.name


def pack_heads(db: Session, scope: dict, after: str = "", *, enabled_only: bool = False):
    return db.execute(
        text(f"""SELECT {_FIELDS} FROM workflow_packs WHERE {_SCOPE}
        AND id>:after AND (:enabled_only=0 OR enabled=1) AND (id,version) IN
        (SELECT id,max(version) FROM workflow_packs WHERE {_SCOPE} GROUP BY id)
        ORDER BY id LIMIT 20"""),
        {**scope, "after": after, "enabled_only": enabled_only},
    ).mappings()


def _view(row) -> dict:
    return {
        **{key: row[key] for key in ("id", "version", "name", "at")},
        "enabled": bool(row["enabled"]),
        "graph": loads(row["graph"]),
    }


class WorkflowPacks:
    def __init__(self, database: Database, principal: Principal, grant: Grant) -> None:
        principal.require(grant)
        self.database, self.grant = database, grant
        self.scope = {
            "author": str(principal.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }

    def _guard(self, db: Session, *, write: bool = False) -> None:
        expected = Command.WRITE_WORKFLOW_PACK if write else Command.READ_WORKFLOW_PACK
        if self.grant.command is not expected:
            raise Forbidden()
        archived = db.scalar(
            text("""SELECT p.archived FROM projects p JOIN branches b ON b.project_id=p.id
            WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
            self.scope,
        )
        if archived is None:
            raise NotFound()
        if write and archived:
            raise Forbidden()

    def heads(self, after: UUID | None) -> list[dict]:
        with self.database.session() as db:
            self._guard(db)
            return [_view(row) for row in pack_heads(db, self.scope, str(after) if after else "")]

    def read(self, identifier: UUID, version: int) -> dict:
        with self.database.session() as db:
            self._guard(db)
            row = _head(db, self.scope, str(identifier), version)
            if row is None:
                raise NotFound()
            return _view(row)

    def save(
        self,
        command: UUID,
        identifier: UUID | None,
        expected: int,
        name: object,
        enabled: object,
        graph: object,
    ) -> dict:
        if (
            (identifier is None) != (expected == 0)
            or not isinstance(name, str)
            or type(enabled) is not bool
        ):
            raise ValueError("Invalid workflow pack")
        normalized = {step.id: step.dependencies for step in compose(graph)}
        pack_id = str(identifier or command)
        params = {
            **self.scope,
            "id": pack_id,
            "command": str(command),
            "version": expected + 1,
            "name": ordinary_name(name),
            "enabled": int(enabled),
            "graph": dumps(normalized, sort_keys=True),
            "at": datetime.now(UTC).isoformat(),
        }
        with self.database.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            self._guard(db, write=True)
            prior = (
                db.execute(
                    text(
                        "SELECT * FROM workflow_packs WHERE author_id=:author AND command_id=:command"
                    ),
                    params,
                )
                .mappings()
                .first()
            )
            if prior is not None:
                if (prior.project_id, prior.branch_id) != (
                    params["project"],
                    params["branch"],
                ) or any(
                    prior[key] != params[key]
                    for key in ("id", "version", "name", "enabled", "graph")
                ):
                    raise Conflict()
                return _view(prior)
            head = _head(db, self.scope, pack_id)
            if head is None and identifier is not None:
                raise NotFound()
            if (head.version if head else 0) != expected:
                raise Conflict()
            return _view(
                db.execute(
                    text(f"""INSERT INTO workflow_packs
                (author_id,project_id,branch_id,id,version,command_id,name,enabled,graph,at)
                VALUES (:author,:project,:branch,:id,:version,:command,:name,:enabled,:graph,:at)
                RETURNING {_FIELDS}"""),
                    params,
                )
                .mappings()
                .one()
            )
