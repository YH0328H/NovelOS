"""Public preview metadata; result and session credentials are never persisted here."""

from contextvars import ContextVar
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import text

from novelos_api.core.database import Database
from novelos_api.project_domain.model import Command, Forbidden, Grant, NotFound, Principal

PREVIEW_HISTORY_REVISION = "0024_preview_history"
active_preview: ContextVar[tuple[str, str, str, str, str] | None] = ContextVar(
    "active_public_preview", default=None
)
_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"


class PreviewHistory:
    def __init__(self, db: Database, author: UUID, project: UUID, branch: UUID) -> None:
        self.url = db.engine.url.render_as_string(hide_password=False)
        self.author, self.project, self.branch = map(str, (author, project, branch))

    def start(self, identifier: UUID, kind: str, target: UUID, version: int, started: str) -> None:
        db = Database(self.url)
        try:
            with db.session() as session, session.begin():
                session.execute(
                    text("""INSERT INTO public_preview_runs
                    (id,author_id,project_id,branch_id,kind,target_id,target_version,started_at,status)
                    VALUES(:id,:author,:project,:branch,:kind,:target,:version,:started,'running')"""),
                    {
                        "id": str(identifier),
                        "author": self.author,
                        "project": self.project,
                        "branch": self.branch,
                        "kind": kind,
                        "target": str(target),
                        "version": version,
                        "started": started,
                    },
                )
        finally:
            db.close()

    def finish(self, identifier: UUID, status: str) -> None:
        db = Database(self.url)
        try:
            with db.session() as session, session.begin():
                session.execute(
                    text(f"""UPDATE public_preview_runs SET status=:status,finished_at=:at
                    WHERE id=:id AND {_SCOPE} AND status='running'"""),
                    {
                        "id": str(identifier),
                        "status": status,
                        "at": datetime.now(UTC).isoformat(),
                        "author": self.author,
                        "project": self.project,
                        "branch": self.branch,
                    },
                )
        finally:
            db.close()


def history_page(
    db: Database,
    principal: Principal,
    grant: Grant,
    before: UUID | None,
    live: tuple[str, str] | None,
) -> dict:
    principal.require(grant)
    if (
        grant.command is not Command.READ_PREVIEW_RUNS
        or grant.project_id is None
        or grant.branch_id is None
    ):
        raise Forbidden()
    scope = {
        "author": str(principal.author_id),
        "project": str(grant.project_id),
        "branch": str(grant.branch_id),
    }
    with db.session() as session:
        session.execute(text("BEGIN"))
        if (
            session.scalar(
                text("""SELECT 1 FROM projects p JOIN branches b ON b.project_id=p.id
            WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
                scope,
            )
            is None
        ):
            raise NotFound()
        if not session.scalar(text("SELECT 1 FROM sqlite_master WHERE name='public_preview_runs'")):
            if before is not None:
                raise NotFound()
            return {"items": [], "next": None}
        boundary = ""
        if before is not None:
            started = session.scalar(
                text(f"SELECT started_at FROM public_preview_runs WHERE {_SCOPE} AND id=:id"),
                {**scope, "id": str(before)},
            )
            if started is None:
                raise NotFound()
            scope.update(at=started, id=str(before))
            boundary = "AND (started_at,id)<(:at,:id)"
        rows = (
            session.execute(
                text(f"""SELECT id,kind,target_id AS targetId,target_version AS targetVersion,
            started_at AS startedAt,finished_at AS finishedAt,status FROM public_preview_runs
            WHERE {_SCOPE} {boundary} ORDER BY started_at DESC,id DESC LIMIT 51"""),
                scope,
            )
            .mappings()
            .all()
        )
        items = []
        for row in rows[:50]:
            status = row.status
            if status == "running":
                status = live[1] if live is not None and live[0] == row.id else "interrupted"
            items.append({**dict(row), "status": status})
        return {"items": items, "next": rows[49].id if len(rows) > 50 else None}
