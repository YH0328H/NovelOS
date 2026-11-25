"""Restrictive inheritance for registered workflow model capabilities."""

from json import dumps, loads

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
    Unavailable,
)
from novelos_api.story_agents import SPECIALISTS
from novelos_api.workflow_capabilities import CAPABILITIES, TOOLS
from novelos_api.workflow_packs import pack_reference, resolve_plan
from novelos_api.workflow_plan import PLANS, SPECIALIST_PLANS, capability_ids

RESTRICTIONS_REVISION = "0023_workflow_restrictions"
SCOPED_POLICY_REVISION = "0025_scoped_workflow_policy"
AGENT_POLICY_REVISION = "0026_agent_policy"
LEVELS = ("author", "project", "branch")
RUN_LEVELS = ("workflow", "task")
WORKFLOW_RESTRICTABLE = (
    frozenset(cap.id for cap in CAPABILITIES.values() if cap.model) | TOOLS.keys()
)
PUBLIC_PREVIEW_CAPABILITIES = {
    **{f"agent:{role}": f"Specialist ({role})" for role in SPECIALISTS},
    "intents": "Creative Studio",
    "directions": "Creative Studio",
}
RESTRICTABLE = WORKFLOW_RESTRICTABLE | PUBLIC_PREVIEW_CAPABILITIES.keys()
_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"


def workflow_subject(definition: str) -> str:
    return (
        definition
        if definition in PLANS or definition in SPECIALIST_PLANS
        else "pack:" + pack_reference(definition)[0]
    )


def validate_denied(raw: object, *, include_previews: bool = False) -> list[str]:
    allowed = RESTRICTABLE if include_previews else WORKFLOW_RESTRICTABLE
    if (
        not isinstance(raw, list)
        or len(raw) > len(allowed)
        or any(not isinstance(item, str) or item not in allowed for item in raw)
        or len(set(raw)) != len(raw)
    ):
        raise ValueError("Invalid workflow restrictions")
    return sorted(raw)


def _scoped_available(session: Session) -> bool:
    return bool(
        session.scalar(
            text("SELECT 1 FROM sqlite_master WHERE name='scoped_workflow_policy' AND type='table'")
        )
    )


def _scoped_rules(session: Session, scope: dict, definition: str, run: str | None) -> dict:
    result = {level: {"version": 0, "denied": []} for level in RUN_LEVELS}
    for row in session.execute(
        text(f"""SELECT level,version,denied FROM scoped_workflow_policy WHERE {_SCOPE}
        AND ((level='workflow' AND subject=:workflow) OR (level='task' AND subject=:run))"""),
        {**scope, "workflow": workflow_subject(definition), "run": run},
    ):
        result[row.level] = {"version": row.version, "denied": loads(row.denied)}
    return result


def save_scoped_rule(
    session: Session, scope: dict, level: str, subject: str, version: int, denied: list[str]
) -> None:
    session.execute(
        text("""INSERT INTO scoped_workflow_policy
        (author_id,project_id,branch_id,level,subject,version,denied)
        VALUES(:author,:project,:branch,:level,:subject,:version,:denied)
        ON CONFLICT(author_id,project_id,branch_id,level,subject)
        DO UPDATE SET version=excluded.version,denied=excluded.denied"""),
        {
            **scope,
            "level": level,
            "subject": subject,
            "version": version,
            "denied": dumps(denied),
        },
    )


def _available(session: Session) -> bool:
    return bool(
        session.scalar(
            text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workflow_restrictions'")
        )
    )


def rules(session: Session, scope: dict) -> dict:
    result = {level: {"version": 0, "denied": []} for level in LEVELS}
    for row in session.execute(
        text("""SELECT project_id,branch_id,version,denied
        FROM workflow_restrictions WHERE author_id=:author AND (project_id IS NULL OR
        (project_id=:project AND (branch_id IS NULL OR branch_id=:branch)))"""),
        scope,
    ):
        level = "branch" if row.branch_id else "project" if row.project_id else "author"
        result[level] = {"version": row.version, "denied": loads(row.denied)}
    return result


def _effective_rules(
    session: Session, scope: dict, definition: str | None, run: str | None
) -> dict:
    settings = rules(session, scope) if _available(session) else {}
    if definition is not None and _scoped_available(session):
        settings.update(_scoped_rules(session, scope, definition, run))
    return settings


def _sources(settings: dict, capability: object) -> list[str]:
    return [level for level, value in settings.items() if capability in value["denied"]]


def denied_by(
    session: Session,
    scope: dict,
    capability: object,
    *,
    definition: str | None = None,
    run: str | None = None,
) -> list[str]:
    if capability not in RESTRICTABLE:
        return []
    return _sources(_effective_rules(session, scope, definition, run), capability)


def agent_rule(session: Session, scope: dict, agent: str) -> dict:
    row = session.execute(
        text(f"""SELECT version,block_generation,block_review FROM agent_policy
        WHERE {_SCOPE} AND agent_id=:agent"""),
        {**scope, "agent": agent},
    ).first()
    return {
        "version": row.version if row else 0,
        "blockGeneration": bool(row and row.block_generation),
        "blockReview": bool(row and row.block_review),
    }


def inherited_model_restrictions(
    session: Session, scope: dict, definition: str, capabilities: list[str]
) -> dict[str, list[str]]:
    settings = _effective_rules(session, scope, definition, None)
    return {
        capability: sources
        for capability in capabilities
        if (sources := _sources(settings, capability))
    }


class WorkflowRestrictions:
    def __init__(self, db: Database, actor: Principal, grant: Grant) -> None:
        actor.require(grant)
        if grant.project_id is None or grant.branch_id is None:
            raise Forbidden()
        self.db, self.grant = db, grant
        self.scope = {
            "author": str(actor.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }

    def _guard(self, session: Session, *, write: bool) -> None:
        if self.grant.command is not (
            Command.WRITE_WORKFLOW_RESTRICTIONS if write else Command.READ_WORKFLOW_RESTRICTIONS
        ):
            raise Forbidden()
        archived = session.scalar(
            text("""SELECT p.archived FROM projects p JOIN branches b ON b.project_id=p.id
            WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
            self.scope,
        )
        if archived is None:
            raise NotFound()
        if write and archived:
            raise Forbidden()
        if not _available(session):
            raise Unavailable("Upgrade the workspace before editing restrictions")

    def read(self) -> dict:
        with self.db.session() as session, session.begin():
            session.execute(text("BEGIN"))
            self._guard(session, write=False)
            return rules(session, self.scope)

    def save(self, level: object, expected: int, raw: object) -> dict:
        if level not in LEVELS:
            raise ValueError("Invalid workflow restrictions")
        denied = validate_denied(raw, include_previews=True)
        with self.db.session() as session, session.begin():
            session.execute(text("BEGIN IMMEDIATE"))
            self._guard(session, write=True)
            before = rules(session, self.scope)[level]
            if before["version"] == expected + 1 and before["denied"] == denied:
                return rules(session, self.scope)
            if before["version"] != expected:
                raise Conflict()
            session.execute(
                text("""INSERT INTO workflow_restrictions(author_id,project_id,branch_id,version,denied)
                VALUES(:author,:project,:branch,:version,:denied)
                ON CONFLICT(author_id,project_key,branch_key) DO UPDATE SET version=excluded.version,denied=excluded.denied"""),
                {
                    "author": self.scope["author"],
                    "project": self.scope["project"] if level != "author" else None,
                    "branch": self.scope["branch"] if level == "branch" else None,
                    "version": expected + 1,
                    "denied": dumps(denied),
                },
            )
            return rules(session, self.scope)

    def scoped(self, run: str, change: tuple[object, int, object] | None = None) -> dict:
        with self.db.session() as session, session.begin():
            session.execute(text("BEGIN IMMEDIATE" if change else "BEGIN"))
            self._guard(session, write=change is not None)
            row = session.execute(
                text(f"SELECT definition,state FROM workflow_runs WHERE {_SCOPE} AND id=:run"),
                {**self.scope, "run": run},
            ).first()
            if row is None:
                raise NotFound()
            if not _scoped_available(session):
                raise Unavailable("Upgrade the workspace before editing restrictions")
            local = _scoped_rules(session, self.scope, row.definition, run)
            if change is not None:
                level, expected, raw = change
                if level not in RUN_LEVELS:
                    raise ValueError("Invalid workflow restriction level")
                if level == "task" and row.state in ("Completed", "Cancelled"):
                    raise Conflict()
                denied = validate_denied(raw)
                before = local[level]
                if before != {"version": expected + 1, "denied": denied}:
                    if before["version"] != expected:
                        raise Conflict()
                    subject = workflow_subject(row.definition) if level == "workflow" else run
                    save_scoped_rule(session, self.scope, level, subject, expected + 1, denied)
                    local[level] = {"version": expected + 1, "denied": denied}
            return {**rules(session, self.scope), **local}

    def definition(self, definition: str, change: tuple[int, object] | None = None) -> dict:
        with self.db.session() as session, session.begin():
            session.execute(text("BEGIN IMMEDIATE" if change else "BEGIN"))
            self._guard(session, write=change is not None)
            plan, _ = resolve_plan(session, self.scope, definition, starting=True)
            if not _scoped_available(session):
                raise Unavailable("Upgrade the workspace before editing restrictions")
            rule = _scoped_rules(session, self.scope, definition, None)["workflow"]
            if change is not None:
                expected, raw = change
                denied = validate_denied(raw)
                active = set(capability_ids(plan))
                # Retain dormant restrictions from earlier versions of this pack.
                if set(denied) - active != set(rule["denied"]) - active:
                    raise ValueError("Restriction does not match this workflow")
                if rule != {"version": expected + 1, "denied": denied}:
                    if rule["version"] != expected:
                        raise Conflict()
                    save_scoped_rule(
                        session,
                        self.scope,
                        "workflow",
                        workflow_subject(definition),
                        expected + 1,
                        denied,
                    )
                    rule = {"version": expected + 1, "denied": denied}
            return {**rules(session, self.scope), "workflow": rule}

    def agent(self, agent: str, change: tuple[int, object, object] | None = None) -> dict:
        with self.db.session() as session, session.begin():
            session.execute(text("BEGIN IMMEDIATE" if change else "BEGIN"))
            self._guard(session, write=change is not None)
            if not session.scalar(
                text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_policy'")
            ):
                raise Unavailable("Upgrade the workspace before editing agent restrictions")
            args = {**self.scope, "agent": agent}
            role = session.scalar(
                text(f"""SELECT role FROM agent_definitions WHERE {_SCOPE} AND id=:agent
                ORDER BY version DESC LIMIT 1"""),
                args,
            )
            if role is None:
                raise NotFound()
            inherited = denied_by(session, self.scope, f"agent:{role}")
            rule = agent_rule(session, self.scope, agent)
            if change is not None:
                expected, generation, review = change
                if type(generation) is not bool or type(review) is not bool:
                    raise ValueError("Invalid agent restrictions")
                next_rule = {
                    "version": expected + 1,
                    "blockGeneration": generation,
                    "blockReview": review,
                }
                if rule != next_rule:
                    if rule["version"] != expected:
                        raise Conflict()
                    session.execute(
                        text("""INSERT INTO agent_policy
                        (author_id,project_id,branch_id,agent_id,version,block_generation,block_review)
                        VALUES (:author,:project,:branch,:agent,:version,:generation,:review)
                        ON CONFLICT(author_id,project_id,branch_id,agent_id) DO UPDATE SET
                        version=excluded.version,block_generation=excluded.block_generation,
                        block_review=excluded.block_review"""),
                        {
                            **args,
                            "version": expected + 1,
                            "generation": generation,
                            "review": review,
                        },
                    )
                    rule = next_rule
            return {**rule, "inherited": inherited}
