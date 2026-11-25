"""Shared model token budgets and transactional reservation checks."""

from collections.abc import Callable
from datetime import UTC, datetime
from time import monotonic
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.model_gateway import (
    GenerationRequest,
    ModelError,
    ModelGateway,
    reservation_tokens,
)
from novelos_api.preview_history import active_preview
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
)
from novelos_api.workflow_restrictions import agent_rule, denied_by

BUDGET_REVISION = "0019_workflow_budgets"
MODEL_USAGE_REVISION = "0020_model_usage"
PUBLIC_CALLS_REVISION = "0022_public_model_calls"


def _today() -> str:
    return datetime.now(UTC).date().isoformat()


def _settings(db: Session, author: str, project: str):
    if not db.scalar(text("SELECT 1 FROM sqlite_master WHERE name='workflow_budgets'")):
        return {}
    rows = db.execute(
        text("""SELECT project_key,version,daily_tokens FROM workflow_budgets
        WHERE author_id=:author AND project_key IN ('',:project)"""),
        {"author": author, "project": project},
    )
    return {row.project_key: (row.version, row.daily_tokens) for row in rows}


def _usage(db: Session, author: str, day: str, project: str, *, exclude=None) -> tuple[int, int]:
    row = db.execute(
        text("""SELECT coalesce(sum(n.tokens),0),
        coalesce(sum(CASE WHEN w.project_id=:project THEN n.tokens ELSE 0 END),0)
        FROM workflow_runs w JOIN workflow_nodes n ON n.run_id=w.id
        WHERE w.author_id=:author AND n.started_at>=:day AND n.started_at<:day||'Z'
        AND (:run IS NULL OR (n.run_id,n.node_id,n.attempt)<>(:run,:node,:attempt))"""),
        {
            "author": author,
            "day": day,
            "project": project,
            **dict(zip(("run", "node", "attempt"), exclude or (None, None, None), strict=True)),
        },
    ).one()
    direct = (0, 0)
    if db.scalar(text("SELECT 1 FROM sqlite_master WHERE name='direct_model_usage'")):
        direct = db.execute(
            text("""SELECT coalesce(sum(tokens),0),
            coalesce(sum(CASE WHEN project_id=:project THEN tokens ELSE 0 END),0)
            FROM direct_model_usage WHERE author_id=:author AND day=:day"""),
            {"author": author, "day": day, "project": project},
        ).one()
    return row[0] + direct[0], row[1] + direct[1]


def fits_shared_caps(
    db: Session,
    author: str,
    project: str,
    *,
    started_at: str,
    run: str,
    node: str,
    attempt: int,
    tokens: int,
) -> bool:
    return _fits(db, author, project, started_at[:10], tokens, exclude=(run, node, attempt))


def _fits(db: Session, author: str, project: str, day: str, tokens: int, *, exclude=None) -> bool:
    caps = _settings(db, author, project)
    global_cap = caps.get("", (0, None))[1]
    project_cap = caps.get(project, (0, None))[1]
    if global_cap is None and project_cap is None:
        return True
    global_used, project_used = _usage(db, author, day, project, exclude=exclude)
    return (global_cap is None or global_used + tokens <= global_cap) and (
        project_cap is None or project_used + tokens <= project_cap
    )


class DirectBudgetGateway(ModelGateway):
    """Meter direct calls; record operational metadata only for public previews."""

    def __init__(
        self,
        gateway: ModelGateway,
        db: Database,
        author: UUID,
        project: UUID,
        branch: UUID,
        *,
        kind: str | None = None,
        capability: str | None = None,
        agent_ref: tuple[UUID, int] | None = None,
        authorized: Callable[[], bool],
        review: bool = False,
    ) -> None:
        self.gateway = gateway
        self.url = db.engine.url.render_as_string(hide_password=False)
        self.author, self.project, self.branch = map(str, (author, project, branch))
        self.kind = kind
        self.capability = capability
        self.agent_ref = agent_ref
        self.authorized = authorized
        self.review = review

    def _restricted(self, session: Session, scope: dict) -> bool:
        if self.capability is not None and denied_by(session, scope, self.capability):
            return True
        if self.agent_ref is None:
            return False
        rule = agent_rule(session, scope, str(self.agent_ref[0]))
        return rule["blockGeneration"] or (self.review and rule["blockReview"])

    def generate(self, request: GenerationRequest):
        db = Database(self.url)
        at, estimated = datetime.now(UTC).isoformat(), reservation_tokens(request)
        day = at[:10]
        scope = {"author": self.author, "project": self.project, "branch": self.branch, "day": day}
        call = (
            {**scope, "id": str(uuid4()), "kind": self.kind, "at": at, "tokens": estimated}
            if self.kind
            else None
        )
        try:
            with db.session() as session, session.begin():
                session.execute(text("BEGIN IMMEDIATE"))
                if not self.authorized():
                    raise ModelError("MODEL_AUTHORIZATION_CHANGED")
                if (
                    session.scalar(
                        text("""SELECT 1 FROM projects p JOIN branches b ON b.project_id=p.id
                    WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
                        scope,
                    )
                    is None
                ):
                    raise ModelError("MODEL_UNAVAILABLE")
                if self.agent_ref is not None:
                    agent, revision = self.agent_ref
                    current = session.execute(
                        text("""SELECT version,enabled,role FROM agent_definitions
                        WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:agent
                        ORDER BY version DESC LIMIT 1"""),
                        {**scope, "agent": str(agent)},
                    ).first()
                    if (
                        current is None
                        or not current.enabled
                        or current.version != revision
                        or (f"agent:{current.role}" != self.capability)
                    ):
                        raise ModelError("AGENT_DEFINITION_CHANGED")
                if self._restricted(session, scope):
                    raise ModelError("WORKFLOW_CAPABILITY_RESTRICTED")
                if not _fits(session, self.author, self.project, day, estimated):
                    raise ModelError("MODEL_SHARED_BUDGET")
                session.execute(
                    text("""INSERT INTO direct_model_usage(author_id,project_id,day,tokens)
                    VALUES(:author,:project,:day,:tokens) ON CONFLICT(author_id,day,project_id)
                    DO UPDATE SET tokens=tokens+excluded.tokens"""),
                    {**scope, "tokens": estimated},
                )
                if call is not None:
                    preview = active_preview.get()
                    if preview is not None and preview[:4] == (
                        self.url,
                        self.author,
                        self.project,
                        self.branch,
                    ):
                        session.execute(
                            text("""INSERT INTO public_model_calls
                            (id,author_id,project_id,branch_id,kind,started_at,status,tokens,preview_id)
                            VALUES(:id,:author,:project,:branch,:kind,:at,'Pending',:tokens,:preview)"""),
                            {**call, "preview": preview[4]},
                        )
                    else:
                        session.execute(
                            text("""INSERT INTO public_model_calls
                            (id,author_id,project_id,branch_id,kind,started_at,status,tokens)
                            VALUES(:id,:author,:project,:branch,:kind,:at,'Pending',:tokens)"""),
                            call,
                        )
            started = monotonic()
            try:
                raw, trace = self.gateway.generate(request)
            except Exception:
                if call is not None:
                    with db.session() as session, session.begin():
                        session.execute(
                            text("""UPDATE public_model_calls SET status='Failed',elapsed_ms=:elapsed
                            WHERE id=:id"""),
                            {**call, "elapsed": int((monotonic() - started) * 1000)},
                        )
                raise
            if trace.input_tokens is not None and trace.output_tokens is not None:
                measured = True
                tokens = trace.input_tokens + trace.output_tokens
            else:
                measured = False
                tokens = estimated
            restricted = False
            if (
                measured
                or call is not None
                or self.capability is not None
                or self.agent_ref is not None
            ):
                with db.session() as session, session.begin():
                    session.execute(text("BEGIN IMMEDIATE"))
                    if measured:
                        session.execute(
                            text("""UPDATE direct_model_usage SET tokens=tokens+:delta
                            WHERE author_id=:author AND day=:day AND project_id=:project"""),
                            {**scope, "delta": tokens - estimated},
                        )
                    if call is not None:
                        session.execute(
                            text("""UPDATE public_model_calls SET status='Succeeded',tokens=:tokens,
                            provider=:provider,model=:model,input_tokens=:input,output_tokens=:output,
                            elapsed_ms=:elapsed WHERE id=:id"""),
                            {
                                **call,
                                "tokens": tokens,
                                "provider": trace.provider,
                                "model": trace.model,
                                "input": trace.input_tokens,
                                "output": trace.output_tokens,
                                "elapsed": trace.elapsed_ms,
                            },
                        )
                    restricted = self._restricted(session, scope)
            if restricted:
                raise ModelError("WORKFLOW_CAPABILITY_RESTRICTED")
            return raw, trace
        finally:
            db.close()


class WorkflowBudgets:
    def __init__(self, db: Database, actor: Principal, grant: Grant) -> None:
        actor.require(grant)
        self.db, self.grant = db, grant
        self.author = str(actor.author_id)
        self.project = str(grant.project_id) if grant.project_id else ""

    def _guard(self, session: Session, *, write: bool) -> None:
        allowed = (
            (Command.WRITE_PROJECT_BUDGET if write else Command.READ_PROJECT_BUDGET)
            if self.project
            else (Command.WRITE_GLOBAL_BUDGET if write else Command.READ_GLOBAL_BUDGET)
        )
        if self.grant.command is not allowed:
            raise Forbidden()
        if self.project:
            archived = session.scalar(
                text("SELECT archived FROM projects WHERE author_id=:author AND id=:project"),
                {"author": self.author, "project": self.project},
            )
            if archived is None:
                raise NotFound()
            if write and archived:
                raise Forbidden()

    def _view(self, session: Session) -> dict:
        version, cap = _settings(session, self.author, self.project).get(self.project, (0, None))
        day = _today()
        usage = _usage(session, self.author, day, self.project)
        return {
            "version": version,
            "dailyTokens": cap,
            "usedToday": usage[bool(self.project)],
            "dayUtc": day,
        }

    def read(self) -> dict:
        with self.db.session() as session:
            session.execute(text("BEGIN"))
            self._guard(session, write=False)
            return self._view(session)

    def save(self, expected: int, cap: int | None) -> dict:
        with self.db.session() as session, session.begin():
            session.execute(text("BEGIN IMMEDIATE"))
            self._guard(session, write=True)
            version, prior = _settings(session, self.author, self.project).get(
                self.project, (0, None)
            )
            if version == expected + 1 and prior == cap:
                return self._view(session)
            if version != expected:
                raise Conflict()
            session.execute(
                text("""INSERT INTO workflow_budgets VALUES(:author,:project,:version,:cap)
                ON CONFLICT(author_id,project_key) DO UPDATE SET version=excluded.version,daily_tokens=excluded.daily_tokens"""),
                {
                    "author": self.author,
                    "project": self.project,
                    "version": version + 1,
                    "cap": cap,
                },
            )
            return self._view(session)
