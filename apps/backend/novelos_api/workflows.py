"""Persistent chapter workflows with scoped checkpoints and explicit recovery."""

from __future__ import annotations

from builtins import list as _list
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime
from json import dumps, loads
from logging import getLogger
from threading import RLock, Thread
from time import monotonic, sleep
from typing import Any, cast
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Session

from novelos_api.capabilities import SkillRegistry
from novelos_api.chapter_context import ChapterContext, RequiredContextTooLarge
from novelos_api.chapter_writer import WRITER_CONTEXT_BUDGET
from novelos_api.core.database import Database
from novelos_api.model_gateway import (
    GenerationRequest,
    ModelError,
    ModelGateway,
    ModelRateLimited,
    reservation_tokens,
)
from novelos_api.preview_jobs import ModelBusy
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
    Unavailable,
)
from novelos_api.project_domain.ordinary_storage import CorruptContent, OrdinaryStorage
from novelos_api.story_storage import StoryStorage
from novelos_api.workflow_budgets import fits_shared_caps
from novelos_api.workflow_capabilities import CAPABILITIES, TOOLS, Invocation, quality_assessment
from novelos_api.workflow_packs import pack_definition, pack_heads, resolve_plan
from novelos_api.workflow_plan import (
    DEFINITION,
    PLANS,
    SPECIALIST_PLANS,
    capability_ids,
    compose,
    describe_steps,
    is_analysis_plan,
    is_specialist_plan,
    resolve_capability,
    task_policy,
)
from novelos_api.workflow_restrictions import (
    agent_rule,
    denied_by,
    inherited_model_restrictions,
    save_scoped_rule,
    validate_denied,
)

_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"
_LOG = getLogger(__name__)
PRIORITIES = {"low": 0, "normal": 1, "high": 2}


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _json(value: object) -> str:
    return dumps(value, ensure_ascii=False, default=str, separators=(",", ":"))


def _restricted_policy(decision: dict, restrictions: list[str], capability: str) -> str:
    return _json(
        {
            **decision,
            "decision": "DENY",
            "reason": "EXPLICIT_CAPABILITY_RESTRICTION",
            "source": "author_settings",
            "restrictedBy": restrictions,
            "restrictedCapability": capability,
        }
    )


def evidence_gate(output: dict) -> bool:
    return output.get("evidenceStatus") == "reviewed" and output.get("evidenceIssues") == []


def quality_gates(request: dict, completed: dict) -> dict[str, bool | None]:
    gates: dict[str, bool | None] = {}
    continuity = completed.get("continuity")
    gates["continuity"] = (
        None
        if continuity is None
        else bool(
            quality_assessment(
                continuity["findings"],
                request.get("quality", "review_all"),
            )["passed"]
        )
    )
    if request.get("requireNoStyleFindings"):
        style = completed.get("style")
        gates["style"] = None if style is None else style.get("observations") == []
    if request.get("requireVerifiedEvidence"):
        research = completed.get("research")
        gates["research"] = None if research is None else evidence_gate(research)
    return gates


class _BudgetGateway(ModelGateway):
    def __init__(
        self,
        gateway: ModelGateway,
        tokens: int,
        deadline: float,
        reserve: Callable[[int, bool], bool],
        authorized: Callable[[], bool],
    ) -> None:
        self.gateway, self.tokens, self.deadline = gateway, tokens, deadline
        self.reserve, self.authorized = reserve, authorized

    def generate(self, request: GenerationRequest):
        estimate = reservation_tokens(request)
        if estimate > self.tokens or monotonic() >= self.deadline:
            raise ModelError("WORKFLOW_BUDGET")
        if not self.authorized() or not self.reserve(estimate, False):
            raise Forbidden()
        raw, trace = self.gateway.generate(replace(request, deadline=self.deadline))
        if trace.input_tokens is not None and trace.output_tokens is not None:
            consumed = trace.input_tokens + trace.output_tokens
            if not self.reserve(consumed, True):
                raise Forbidden()
            if consumed > self.tokens:
                raise ModelError("WORKFLOW_BUDGET")
        return raw, trace


class WorkflowStore:
    def __init__(self, db: Database, actor: Principal, grant: Grant) -> None:
        actor.require(grant)
        self.db = db
        self.actor, self.grant = actor, grant
        self.scope = {
            "author": str(actor.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }

    @contextmanager
    def transaction(self, *, write: bool = False) -> Iterator[Session]:
        with self.db.session() as session, session.begin():
            session.execute(text("BEGIN IMMEDIATE" if write else "BEGIN"))
            archived = session.scalar(
                text("""SELECT p.archived FROM projects p JOIN branches b
                ON b.project_id=p.id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
                self.scope,
            )
            if archived is None:
                raise NotFound()
            if write and archived:
                raise Forbidden()
            yield session

    def _get(self, session: Session, run: str):
        row = (
            session.execute(
                text(f"SELECT * FROM workflow_runs WHERE {_SCOPE} AND id=:run"),
                {**self.scope, "run": run},
            )
            .mappings()
            .first()
        )
        if row is None:
            raise NotFound()
        return row

    def _state(self, session: Session, run: str, state: str, owner: str | None = None) -> None:
        session.execute(
            text(f"""UPDATE workflow_runs SET state=:state,owner=:owner,updated_at=:at
            WHERE {_SCOPE} AND id=:run"""),
            {**self.scope, "run": run, "state": state, "owner": owner, "at": _now()},
        )

    @staticmethod
    def _summary(row, running: str | None) -> dict[str, object]:
        specialist = loads(row.request).get("specialist")
        return {
            "id": row.id,
            "chapterId": row.chapter_id,
            "chapterVersion": row.chapter_version,
            "definition": row.definition,
            **({"specialistRole": specialist["role"]} if specialist is not None else {}),
            "updatedAt": row.updated_at,
            "state": "Interrupted"
            if row.state == "Running" and row.owner != running
            else row.state,
        }

    def list(self, running: str | None) -> list[dict[str, object]]:
        with self.transaction() as session:
            rows = session.execute(
                text(f"""SELECT * FROM workflow_runs WHERE {_SCOPE}
                ORDER BY updated_at DESC,id LIMIT 40"""),
                self.scope,
            ).mappings()
            items = []
            for row in rows:
                _, name = resolve_plan(session, self.scope, row.definition)
                items.append(
                    {**self._summary(row, running), **({"definitionName": name} if name else {})}
                )
            return items

    def list_analysis(self, after: UUID | None) -> _list[dict[str, object]]:
        with self.transaction() as session:
            rows = session.execute(
                text("""SELECT r.*,
                json_extract(r.request, '$.manuscriptRevision') AS manuscript_revision,
                json_extract(c.payload, '$.title') AS chapter_title
                FROM workflow_runs r LEFT JOIN story_draft_revisions c
                  ON c.author_id=r.author_id AND c.project_id=r.project_id AND c.branch_id=r.branch_id
                  AND c.id=r.chapter_id AND c.version=r.chapter_version
                WHERE r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
                  AND r.state='Completed' AND json_extract(r.request, '$.autonomy')='L1'
                  AND json_type(r.request, '$.manuscriptRevision')='integer'
                  AND r.id>:after ORDER BY r.id LIMIT 20"""),
                {**self.scope, "after": str(after) if after else ""},
            ).mappings()
            items = []
            for row in rows:
                _, name = resolve_plan(session, self.scope, row.definition)
                items.append(
                    {
                        **self._summary(row, None),
                        "chapterTitle": row.chapter_title,
                        "manuscriptRevision": row.manuscript_revision,
                        **({"definitionName": name} if name else {}),
                    }
                )
            return items

    def catalog(self, after: UUID | None) -> _list[dict[str, object]]:
        with self.transaction() as session:

            def describe(definition, steps):
                return {
                    "id": definition,
                    "plan": describe_steps(steps),
                    "restrictedCapabilities": inherited_model_restrictions(
                        session,
                        self.scope,
                        definition,
                        capability_ids(steps),
                    ),
                }

            results: _list[dict[str, object]] = (
                []
                if after
                else [describe(key, steps) for key, steps in (PLANS | SPECIALIST_PLANS).items()]
            )
            if (
                session.scalar(text("SELECT 1 FROM sqlite_master WHERE name='workflow_packs'"))
                is None
            ):
                return results
            for pack in pack_heads(
                session, self.scope, str(after) if after else "", enabled_only=True
            ):
                results.append(
                    {
                        **describe(
                            pack_definition(pack.id, pack.version), compose(loads(pack.graph))
                        ),
                        "packId": pack.id,
                        "name": pack.name,
                        "version": pack.version,
                    }
                )
            return results

    def _effective_request(self, session: Session, row) -> dict:
        request = loads(row.request)
        # Keep the original submission immutable for start-command replay.
        amendment = session.scalar(
            text("""SELECT action FROM workflow_actions
            WHERE author_id=:author AND run_id=:run AND json_valid(action)
            ORDER BY rowid DESC LIMIT 1"""),
            {**self.scope, "run": row.id},
        )
        if amendment:
            request.update(loads(amendment)["budget"])
        return request

    def read(self, run: str, running: str | None) -> dict[str, Any]:
        with self.transaction() as session:
            row = self._get(session, run)
            plan, name = resolve_plan(session, self.scope, row.definition)
            nodes = session.execute(
                text("""SELECT node_id,attempt,state,policy,output,error,started_at,finished_at,tokens
                FROM workflow_nodes WHERE run_id=:run ORDER BY started_at,node_id,attempt"""),
                {"run": run},
            ).mappings()
            attempts = []
            completed = {}
            for node in nodes:
                result = loads(node.output) if node.output else None
                if node.state == "Succeeded" and result is not None:
                    completed[node.node_id] = result
                if node.node_id == "context" and result:
                    result = (
                        {
                            "specialistContext": result["manifest"],
                            "specialistSources": result["components"],
                        }
                        if is_specialist_plan(plan)
                        else {
                            "manifest": result["manifest"],
                            "sources": [
                                {key: val for key, val in source.items() if key != "content"}
                                for source in result["components"]
                            ],
                        }
                    )
                attempts.append({**dict(node), "output": result, "policy": loads(node.policy)})
            request = self._effective_request(session, row)
            return {
                **self._summary(row, running),
                **({"definitionName": name} if name else {}),
                "plan": describe_steps(plan),
                "request": request,
                "qualityGates": quality_gates(request, completed),
                "attempts": attempts[-40:],
                "budgetTokensUsed": sum(node["tokens"] for node in attempts),
            }

    def create(
        self,
        run: str,
        chapter: str,
        version: int,
        request: dict[str, object],
        definition: str = DEFINITION,
    ) -> str:
        denied = validate_denied(request.get("initialDeniedCapabilities", []))
        request = {
            key: value for key, value in request.items() if key != "initialDeniedCapabilities"
        }
        if denied:
            request["initialDeniedCapabilities"] = denied
        payload = _json(request)
        with self.transaction(write=True) as session:
            old = (
                session.execute(text("SELECT * FROM workflow_runs WHERE id=:id"), {"id": run})
                .mappings()
                .first()
            )
            if old:
                self._get(session, run)
                if (old.chapter_id, old.chapter_version, old.request, old.definition) != (
                    chapter,
                    version,
                    payload,
                    definition,
                ):
                    raise Conflict()
                return old.state
            plan, _ = resolve_plan(session, self.scope, definition, starting=True)
            analysis = is_analysis_plan(plan)
            if analysis != (request.get("autonomy") == "L1"):
                raise ValueError("Workflow plan and autonomy do not match")
            specialist = is_specialist_plan(plan)
            if specialist != ("specialist" in request):
                raise ValueError("Specialist input and workflow plan do not match")
            if (
                analysis
                and not specialist
                and not any(step.id == "style" for step in plan)
                and {"skill", "taskStyle"} & request.keys()
            ):
                raise ValueError("Style guidance needs a style review step")
            if (
                analysis
                and not specialist
                and "knowledgePack" in request
                and not any(step.id == "research" for step in plan)
            ):
                raise ValueError("A knowledge pack needs a research review step")
            if not set(denied) <= set(capability_ids(plan)):
                raise ValueError("Task restriction does not match its workflow")
            if request.get("requireVerifiedEvidence") and not any(
                step.id == "research" for step in plan
            ):
                raise ValueError("Evidence gate requires a research review step")
            if request.get("requireNoStyleFindings") and not any(
                step.id == "style" for step in plan
            ):
                raise ValueError("Style gate requires a style review step")
            if request.get("styleSkill") is not None and not any(
                step.id == "style" for step in plan
            ):
                raise ValueError("Style skill requires a style review step")
            for key in ("skill", "styleSkill"):
                if isinstance(ref := request.get(key), dict):
                    SkillRegistry(self.db, self.actor, self.grant).bind(
                        session, UUID(str(ref["id"])), int(ref["version"])
                    )
            session.execute(
                text("""INSERT INTO workflow_runs VALUES
                (:id,:author,:project,:branch,:chapter,:version,:definition,:request,NULL,'Queued',:at,:at)"""),
                {
                    **self.scope,
                    "id": run,
                    "chapter": chapter,
                    "version": version,
                    "definition": definition,
                    "request": payload,
                    "at": _now(),
                },
            )
            if denied:
                save_scoped_rule(session, self.scope, "task", run, 1, denied)
            return "Queued"

    def control(
        self, run: str, command: str, action: str, active: str | None, *, budget: dict | None = None
    ) -> str:
        recorded = action if budget is None else _json({"action": action, "budget": budget})
        with self.transaction(write=True) as session:
            row = self._get(session, run)
            old = session.execute(
                text("""SELECT run_id,action FROM workflow_actions
                WHERE author_id=:author AND command_id=:command"""),
                {**self.scope, "command": command},
            ).first()
            if old:
                if tuple(old) != (run, recorded):
                    raise Conflict()
                return row.state
            state = self._summary(row, active)["state"]
            allowed = {
                "pause": ({"Queued", "Running", "Interrupted"}, "Paused"),
                "resume": ({"Paused", "Queued", "Interrupted"}, "Queued"),
                "retry": ({"Failed", "Interrupted"}, "Queued"),
                "cancel": (
                    {"Queued", "Running", "Interrupted", "Paused", "Failed", "Reviewing"},
                    "Cancelled",
                ),
                "accept": ({"Reviewing"}, "Completed"),
            }
            permitted, target = allowed.get(action, (set(), ""))
            if state not in permitted:
                raise Conflict()
            if budget is not None:
                last_error = session.scalar(
                    text("""SELECT error FROM workflow_nodes WHERE run_id=:run
                    ORDER BY rowid DESC LIMIT 1"""),
                    {"run": run},
                )
                if action != "retry" or state != "Failed" or last_error != "WORKFLOW_BUDGET":
                    raise Conflict()
                current = self._effective_request(session, row)
                if any(budget[key] < current[key] for key in budget) or all(
                    budget[key] == current[key] for key in budget
                ):
                    raise ValueError("New workflow limits must increase the existing budget")
            if action == "accept":
                latest = session.execute(
                    text("""SELECT n.node_id,n.state,n.output FROM workflow_nodes n
                    WHERE n.run_id=:run AND n.attempt=(SELECT MAX(a.attempt) FROM workflow_nodes a
                        WHERE a.run_id=n.run_id AND a.node_id=n.node_id)"""),
                    {"run": run},
                ).mappings()
                completed = {
                    item.node_id: item.output for item in latest if item.state == "Succeeded"
                }
                plan, _ = resolve_plan(session, self.scope, row.definition)
                if any(not completed.get(step.id) for step in plan):
                    raise Conflict()
                request = loads(row.request)
                if not all(
                    quality_gates(
                        request, {key: loads(value) for key, value in completed.items()}
                    ).values()
                ):
                    raise ModelError("WORKFLOW_QUALITY")
                checkpoint = loads(completed["context"])
                chapter = UUID(row.chapter_id)
                _require_current_snapshot(
                    self.db,
                    session,
                    self.actor,
                    self.grant,
                    chapter,
                    row.chapter_version,
                    checkpoint,
                )
            self._state(session, run, target)
            session.execute(
                text("INSERT INTO workflow_actions VALUES(:author,:command,:run,:action,:at)"),
                {**self.scope, "command": command, "run": run, "action": recorded, "at": _now()},
            )
            return target

    def claim(self, run: str, owner: str) -> None:
        with self.transaction(write=True) as session:
            if self._get(session, run).state != "Queued":
                raise Conflict()
            session.execute(
                text("""UPDATE workflow_nodes SET state='Interrupted',finished_at=:at
                WHERE run_id=:run AND state='Running'"""),
                {"at": _now(), "run": run},
            )
            self._state(session, run, "Running", owner)

    def checkpoint(self, run: str, owner: str, step: str, decision: dict[str, object]):
        with self.transaction(write=True) as session:
            row = self._get(session, run)
            if row.state != "Running" or row.owner != owner:
                return None
            prior = session.execute(
                text("""SELECT attempt,state,output,policy,error FROM workflow_nodes
                WHERE run_id=:run AND node_id=:step ORDER BY attempt DESC LIMIT 1"""),
                {"run": run, "step": step},
            ).first()
            if prior and prior.state == "Succeeded" and decision["decision"] != "DENY":
                return 0, loads(prior.output)
            attempt = prior.attempt + 1 if prior else 1
            blocked, restrictions = self._blocked(session, row, step)
            if restrictions and decision["decision"] == "ALLOW":
                if (
                    prior
                    and prior.error == "WORKFLOW_CAPABILITY_RESTRICTED"
                    and prior.state == "Failed"
                    and loads(prior.policy).get("restrictedBy") == restrictions
                    and loads(prior.policy).get("restrictedCapability", decision.get("capability"))
                    == blocked
                ):
                    self._state(session, run, "Paused")
                    return None
                if attempt > 10:
                    self._state(session, run, "Failed")
                    return None
                at = _now()
                session.execute(
                    text("""INSERT INTO workflow_nodes
                    (run_id,node_id,attempt,state,policy,error,started_at,finished_at)
                    VALUES (:run,:step,:attempt,'Failed',:policy,'WORKFLOW_CAPABILITY_RESTRICTED',:at,:at)"""),
                    {
                        "run": run,
                        "step": step,
                        "attempt": attempt,
                        "at": at,
                        "policy": _restricted_policy(decision, restrictions, blocked),
                    },
                )
                self._state(session, run, "Paused")
                return None
            if attempt > 10:
                self._state(session, run, "Failed")
                return None
            session.execute(
                text("""INSERT INTO workflow_nodes(run_id,node_id,attempt,state,policy,started_at)
                VALUES (:run,:step,:attempt,'Running',:policy,:at)"""),
                {
                    "run": run,
                    "step": step,
                    "attempt": attempt,
                    "policy": _json(decision),
                    "at": _now(),
                },
            )
            return attempt, None

    def usage(self, run: str) -> tuple[int, float]:
        with self.transaction() as session:
            row = session.execute(
                text("""SELECT COALESCE(SUM(tokens),0),COALESCE(SUM(
                MAX(0,(julianday(finished_at)-julianday(started_at))*86400)),0)
                FROM workflow_nodes WHERE run_id=:run"""),
                {"run": run},
            ).one()
            return row[0], row[1]

    def reserve(
        self, run: str, owner: str, step: str, attempt: int, tokens: int, settled: bool
    ) -> bool:
        with self.transaction(write=True) as session:
            row = self._get(session, run)
            live = row.state == "Running" and row.owner == owner
            if not live and not settled:
                return False
            params = {"run": run, "step": step, "attempt": attempt, "tokens": tokens}
            node = session.execute(
                text("""SELECT started_at,policy FROM workflow_nodes WHERE run_id=:run
                AND node_id=:step AND attempt=:attempt AND state='Running'"""),
                params,
            ).first()
            if node is None:
                return False
            if not settled:
                blocked, restrictions = self._blocked(session, row, step)
                if restrictions:
                    self._pause_restricted(session, params, node.policy, blocked, restrictions)
                    return False
            fits = fits_shared_caps(
                session,
                self.scope["author"],
                self.scope["project"],
                started_at=node.started_at,
                run=run,
                node=step,
                attempt=attempt,
                tokens=tokens,
            )
            if not fits and not settled:
                raise ModelError("WORKFLOW_SHARED_BUDGET")
            changed = session.execute(
                text("""UPDATE workflow_nodes SET tokens=:tokens
                WHERE run_id=:run AND node_id=:step AND attempt=:attempt AND state='Running'"""),
                params,
            )
        if live and not fits:
            raise ModelError("WORKFLOW_SHARED_BUDGET")
        return live and cast(CursorResult[Any], changed).rowcount == 1

    def _blocked(self, session: Session, row, step: str) -> tuple[str, _list[str]]:
        capability = CAPABILITIES.get(step)
        if capability is not None:
            for identifier in (capability.id, *capability.tools):
                restrictions = denied_by(
                    session, self.scope, identifier, definition=row.definition, run=row.id
                )
                if restrictions:
                    return identifier, restrictions
        if step in ("specialist_generate", "specialist_assess"):
            specialist = loads(row.request)["specialist"]
            role_capability = f"agent:{specialist['role']}"
            restrictions = denied_by(
                session, self.scope, role_capability, definition=row.definition, run=row.id
            )
            if restrictions:
                return role_capability, restrictions
            if ref := specialist.get("agent"):
                rule = agent_rule(session, self.scope, ref["id"])
                if rule["blockReview" if step == "specialist_assess" else "blockGeneration"]:
                    return role_capability, ["agent"]
        return "", []

    def _pause_restricted(
        self, session: Session, params: dict, policy: str, capability: str, restrictions: _list[str]
    ) -> None:
        session.execute(
            text("""UPDATE workflow_nodes SET state='Failed',policy=:policy,
            error='WORKFLOW_CAPABILITY_RESTRICTED',finished_at=:at
            WHERE run_id=:run AND node_id=:step AND attempt=:attempt AND state='Running'"""),
            {
                **params,
                "policy": _restricted_policy(loads(policy), restrictions, capability),
                "at": _now(),
            },
        )
        self._state(session, params["run"], "Paused")

    def authorize_tool(
        self, run: str, owner: str, step: str, attempt: int, identifier: str, version: int
    ) -> dict:
        capability = CAPABILITIES.get(step)
        if (
            capability is None
            or identifier not in capability.tools
            or TOOLS.get(identifier) != version
        ):
            raise Forbidden()
        with self.transaction(write=True) as session:
            row = self._get(session, run)
            if row.state != "Running" or row.owner != owner:
                raise Forbidden()
            params = {"run": run, "step": step, "attempt": attempt}
            policy = session.scalar(
                text("""SELECT policy FROM workflow_nodes WHERE run_id=:run
                AND node_id=:step AND attempt=:attempt AND state='Running'"""),
                params,
            )
            if policy is None:
                raise Forbidden()
            blocked, restrictions = self._blocked(session, row, step)
            if restrictions:
                self._pause_restricted(session, params, policy, blocked, restrictions)
        if restrictions:
            raise Forbidden()
        return {
            "decision": "ALLOW",
            "reason": "REGISTERED_LOCAL_TOOL",
            "source": "author_session",
            "projectId": self.scope["project"],
            "branchId": self.scope["branch"],
        }

    def finish(
        self,
        run: str,
        owner: str,
        step: str,
        attempt: int,
        result=None,
        error=None,
        transition=None,
    ) -> bool:
        with self.transaction(write=True) as session:
            row = self._get(session, run)
            live = row.state == "Running" and row.owner == owner
            if live:
                blocked, restrictions = self._blocked(session, row, step)
                if restrictions:
                    params = {"run": run, "step": step, "attempt": attempt}
                    policy = session.scalar(
                        text("""SELECT policy FROM workflow_nodes WHERE run_id=:run
                        AND node_id=:step AND attempt=:attempt AND state='Running'"""),
                        params,
                    )
                    if policy is not None:
                        self._pause_restricted(session, params, policy, blocked, restrictions)
                    return False
            session.execute(
                text("""UPDATE workflow_nodes SET state=:state,output=:output,error=:error,finished_at=:at
                WHERE run_id=:run AND node_id=:step AND attempt=:attempt AND state='Running'"""),
                {
                    "run": run,
                    "step": step,
                    "attempt": attempt,
                    "at": _now(),
                    "state": ("Failed" if error else "Succeeded") if live else "Interrupted",
                    "output": _json(result) if live and result is not None else None,
                    "error": error if live else None,
                },
            )
            if live and transition:
                self._state(session, run, transition)
            return live

    def pause_if_owned(self, run: str, owner: str) -> None:
        with self.transaction(write=True) as session:
            row = self._get(session, run)
            if row.state == "Running" and row.owner == owner:
                self._state(session, run, "Paused")

    def is_owned(self, run: str, owner: str) -> bool:
        with self.transaction() as session:
            row = self._get(session, run)
            return row.state == "Running" and row.owner == owner


class WorkflowExecutor:
    def __init__(self, max_concurrent: int = 3) -> None:
        if type(max_concurrent) is not int or max_concurrent < 1:
            raise ValueError("Expected a positive workflow concurrency limit")
        self._max_concurrent = max_concurrent
        self._active: dict[tuple[str, str, str], str] = {}
        self.model_slot = RLock()
        self._pending: dict[
            tuple[str, str], tuple[int, Callable[[], None], Callable[[], bool], Callable[[], bool]]
        ] = {}
        self._scheduler: Thread | None = None

    @property
    def owner(self) -> str | None:
        with self.model_slot:
            return next(iter(self._active.values()), None)

    @property
    def active_owners(self) -> set[str]:
        with self.model_slot:
            return set(self._active.values())

    def owner_for(self, branch: tuple[str, str, str]) -> str | None:
        with self.model_slot:
            return self._active.get(branch)

    def available(self, branch: tuple[str, str, str], *, preview_active: bool = False) -> bool:
        with self.model_slot:
            return branch not in self._active and len(self._active) + preview_active < self._max_concurrent

    @property
    def has_pending(self) -> bool:
        with self.model_slot:
            return any(check() for _, _, check, _ in self._pending.values())

    def dispatch_snapshot(self, database: str, branch: tuple[str, str, str] | None = None) -> tuple[str | None, frozenset[str]]:
        with self.model_slot:
            return (self.owner_for(branch) if branch else self.owner), frozenset(
                run
                for (url, run), (_, _, check, _) in self._pending.items()
                if url == database and check()
            )

    def schedule(
        self,
        key: tuple[str, str],
        launch: Callable[[], None],
        authorized: Callable[[], bool],
        preview_busy: Callable[[], bool],
        *,
        priority: str = "normal",
    ) -> bool:
        rank = PRIORITIES[priority]
        with self.model_slot:
            if not self._pending and len(self._active) < self._max_concurrent and not preview_busy():
                launch()
                return True
            if key not in self._pending and len(self._pending) >= 32:
                raise ModelBusy()
            self._pending[key] = (rank, launch, authorized, preview_busy)
            if self._scheduler is None:
                self._scheduler = Thread(
                    target=self._dispatch, name="novelos-workflow-queue", daemon=True
                )
                self._scheduler.start()
            return False

    def drop_pending(self, key: tuple[str, str]) -> None:
        with self.model_slot:
            self._pending.pop(key, None)

    def _dispatch(self) -> None:
        while True:
            with self.model_slot:
                expired = [key for key, (_, _, check, _) in self._pending.items() if not check()]
                for key in expired:
                    del self._pending[key]
                if not self._pending:
                    self._scheduler = None
                    return
                # Dict iteration order preserves FIFO for equal priorities.
                eligible = (
                    (key, entry) for key, entry in self._pending.items() if not entry[3]()
                )
                next_job = max(eligible, key=lambda item: item[1][0], default=None)
                if len(self._active) < self._max_concurrent and next_job is not None:
                    key, (_, launch, _, _) = next_job
                    del self._pending[key]
                    try:
                        launch()
                    except Exception:  # noqa: BLE001 - The persisted queue is recoverable from the UI.
                        _LOG.warning("A queued workflow could not claim its execution slot")
                    continue
            sleep(0.2)

    def start(
        self,
        store: WorkflowStore,
        run: str,
        context: Callable,
        gateway: ModelGateway,
        authorized: Callable[[], bool],
        definition: str = DEFINITION,
        *,
        review_context: Callable,
        reviewer: ModelGateway | None = None,
    ) -> None:
        branch = (str(store.db.engine.url), store.scope["project"], store.scope["branch"])
        owner = str(uuid4())
        with store.transaction() as session:
            row = store._get(session, run)
            if row.definition != definition:
                raise Conflict()
            plan, _ = resolve_plan(session, store.scope, definition)
            request = store._effective_request(session, row)
        analysis_only = is_analysis_plan(plan)
        specialist = is_specialist_plan(plan)

        def read_manuscript() -> tuple[str, int]:
            return saved_manuscript(
                store.db,
                store.actor,
                store.grant,
                UUID(row.chapter_id),
                request["manuscriptRevision"],
            )

        def selected_skill(step_id: str):
            ref = (
                request.get("styleSkill", request.get("skill"))
                if step_id == "style"
                else request.get("skill")
            )
            if ref is None:
                return None
            row = SkillRegistry(store.db, store.actor, store.grant).pinned(
                UUID(ref["id"]), ref["version"]
            )
            return {key: row[key] for key in ("id", "version", "name", "instruction")}

        def execute() -> None:
            outputs: dict[str, dict[str, Any]] = {}
            try:
                _, elapsed = store.usage(run)
                deadline = monotonic() + request["seconds"] - elapsed
                index = 0
                while index < len(plan):
                    step = plan[index]
                    if not authorized():
                        store.pause_if_owned(run, owner)
                        return
                    decision, reason = task_policy(step, plan)
                    capability = resolve_capability(step, plan)
                    if not all(key in outputs for key in step.dependencies):
                        raise RuntimeError("Workflow dependency has no checkpoint")
                    checked = store.checkpoint(
                        run,
                        owner,
                        step.id,
                        {
                            "decision": decision,
                            "reason": reason,
                            "source": "author_session",
                            "capability": step.capability,
                            **(
                                {"capabilityVersion": capability.version}
                                if capability is not None
                                else {}
                            ),
                            "projectId": store.scope["project"],
                            "branchId": store.scope["branch"],
                        },
                    )
                    if checked is None:
                        return
                    attempt, result = checked
                    if attempt:
                        try:
                            if decision == "DENY" or capability is None:
                                raise Forbidden()
                            if monotonic() >= deadline:
                                raise ModelError("WORKFLOW_BUDGET")
                            fresh = context()
                            if (
                                step.id != "context"
                                and fresh["manifest"] != outputs["context"]["manifest"]
                            ):
                                raise Conflict()
                            if decision == "REQUIRE_APPROVAL":
                                store.finish(
                                    run,
                                    owner,
                                    step.id,
                                    attempt,
                                    {"authorReviewRequired": True},
                                    transition="Reviewing",
                                )
                                return
                            consumed, _ = store.usage(run)
                            token_limit = request["tokens"]
                            rate = request.get("rateMicros", 0)
                            if rate:
                                token_limit = min(
                                    token_limit, request["costCapMicros"] * 1_000_000 // rate
                                )

                            def reserve(
                                tokens: int, settled: bool, step_id=step.id, node_attempt=attempt
                            ) -> bool:
                                return store.reserve(
                                    run, owner, step_id, node_attempt, tokens, settled
                                )

                            guarded = _BudgetGateway(
                                (
                                    reviewer
                                    if step.id
                                    in ("continuity", "style", "research", "specialist_assess")
                                    else None
                                )
                                or gateway,
                                token_limit - consumed,
                                deadline,
                                reserve,
                                authorized,
                            )
                            if capability.execute is None:
                                raise Forbidden()

                            def authorize_tool(
                                identifier: str,
                                version: int,
                                step_id: str = step.id,
                                node_attempt: int = attempt,
                            ) -> dict:
                                if not authorized():
                                    store.pause_if_owned(run, owner)
                                    raise Forbidden()
                                if monotonic() >= deadline:
                                    raise ModelError("WORKFLOW_BUDGET")
                                return store.authorize_tool(
                                    run, owner, step_id, node_attempt, identifier, version
                                )

                            def current_skill(step_id: str = step.id) -> dict[str, Any] | None:
                                return selected_skill(step_id)

                            result = capability.execute(
                                Invocation(
                                    guarded,
                                    fresh,
                                    {key: outputs[key] for key in step.dependencies},
                                    request["brief"],
                                    request.get("taskStyle", ""),
                                    request.get("quality", "review_all"),
                                    current_skill,
                                    review_context,
                                    read_manuscript if analysis_only and not specialist else None,
                                    authorize_tool,
                                )
                            )
                            if analysis_only and capability.model:
                                if not specialist:
                                    read_manuscript()
                                if context()["manifest"] != fresh["manifest"]:
                                    raise Conflict()
                            if not authorized():
                                store.pause_if_owned(run, owner)
                            if monotonic() >= deadline:
                                raise ModelError("WORKFLOW_BUDGET")
                        except Exception as exc:  # noqa: BLE001 - Persist failure across the worker boundary.
                            known_error = str(exc) if isinstance(exc, ModelError) else ""
                            code = (
                                "SOURCE_CHANGED"
                                if isinstance(exc, (Conflict, NotFound))
                                else known_error
                                if known_error
                                in (
                                    "WORKFLOW_BUDGET",
                                    "WORKFLOW_SHARED_BUDGET",
                                    "MODEL_LOCAL_NOT_INSTALLED",
                                    "MODEL_LOCAL_UNREACHABLE",
                                    "MODEL_AUTH",
                                    "MODEL_RATE_LIMIT",
                                    "MODEL_OUTPUT_TRUNCATED",
                                    "MODEL_INVALID_RESPONSE",
                                    "MODEL_EVIDENCE_MISMATCH",
                                    "WORKFLOW_CONTEXT_LIMIT",
                                    "CONTINUITY_INPUT_LIMIT",
                                    "WORKFLOW_CAPABILITY_RESTRICTED",
                                    "WORKFLOW_KNOWLEDGE_PACK_EMPTY",
                                )
                                else "FORBIDDEN"
                                if isinstance(exc, Forbidden)
                                else "NODE_FAILED"
                            )
                            delay = (
                                max(3, exc.retry_after) if isinstance(exc, ModelRateLimited) else 3
                            )
                            retry = (
                                code == "MODEL_RATE_LIMIT"
                                and request.get("retryRateLimit") is True
                                and attempt == 1
                                and delay <= 10
                                and authorized()
                                and deadline - monotonic() > delay
                            )
                            live = store.finish(
                                run,
                                owner,
                                step.id,
                                attempt,
                                error=code,
                                transition=None
                                if retry
                                else "Paused"
                                if code
                                in (
                                    "WORKFLOW_SHARED_BUDGET",
                                    "WORKFLOW_CAPABILITY_RESTRICTED",
                                )
                                else "Failed",
                            )
                            if retry and live:
                                retry_at = monotonic() + delay
                                while True:
                                    if not authorized():
                                        store.pause_if_owned(run, owner)
                                        return
                                    if not store.is_owned(run, owner):
                                        return
                                    remaining = retry_at - monotonic()
                                    if remaining <= 0:
                                        break
                                    sleep(min(0.2, remaining))
                                continue
                            return
                        terminal = "Completed" if analysis_only and index == len(plan) - 1 else None
                        if not store.finish(
                            run, owner, step.id, attempt, result, transition=terminal
                        ):
                            return
                    outputs[step.id] = result
                    index += 1
            finally:
                try:
                    store.db.close()
                finally:
                    with self.model_slot:
                        del self._active[branch]

        with self.model_slot:
            if not self.available(branch):
                raise ModelBusy()
            store.claim(run, owner)
            self._active[branch] = owner
            try:
                Thread(target=execute, name="novelos-chapter-workflow", daemon=True).start()
            except RuntimeError:
                del self._active[branch]
                store.pause_if_owned(run, owner)
                raise


def saved_manuscript(
    db: Database, actor: Principal, grant: Grant, chapter: UUID, revision: int
) -> tuple[str, int]:
    actor.require(grant)
    if grant.project_id is None or grant.branch_id is None:
        raise Forbidden()
    reader = Principal(
        actor.author_id,
        frozenset(
            {
                Grant(Command.READ_ORDINARY_CONTENT, grant.project_id, grant.branch_id),
            }
        ),
    )
    try:
        item = OrdinaryStorage(db).find(reader, grant.project_id, grant.branch_id, chapter, None)
    except CorruptContent as exc:
        raise Unavailable() from exc
    if item is None or item.kind != "draft_text":
        raise NotFound()
    if item.version != revision:
        raise Conflict()
    body = item.data.decode()
    if not body.strip():
        raise ValueError("Empty manuscript")
    return body, revision


def chapter_snapshot(
    db: Database,
    actor: Principal,
    scope: Grant,
    chapter: UUID,
    version: int,
    *,
    for_review: bool = False,
    transaction: Session | None = None,
    byte_budget: int = WRITER_CONTEXT_BUDGET,
    knowledge_pack: tuple[UUID, int] | None = None,
    blueprint: tuple[UUID, int] | None = None,
) -> ChapterContext:
    grant = Grant(Command.WRITE_STORY_DRAFT, scope.project_id, scope.branch_id)
    delegated = Principal(actor.author_id, frozenset({grant}))
    try:
        result = StoryStorage(db).chapter_context(
            delegated,
            grant,
            chapter,
            version,
            byte_budget,
            for_generation=True,
            for_review=for_review,
            transaction=transaction,
            knowledge_pack=knowledge_pack,
            blueprint=blueprint,
        )
    except RequiredContextTooLarge as exc:
        raise ModelError("WORKFLOW_CONTEXT_LIMIT") from exc
    if knowledge_pack is not None and not any(
        item["authority"] == "verified_research" for item in result["components"]
    ):
        raise ModelError("WORKFLOW_KNOWLEDGE_PACK_EMPTY")
    return result


def _require_current_snapshot(
    db: Database,
    session: Session,
    actor: Principal,
    grant: Grant,
    chapter: UUID,
    version: int,
    checkpoint: dict,
) -> ChapterContext:
    byte_budget = checkpoint["manifest"]["byte_budget"]
    pack = checkpoint["manifest"].get("knowledge_pack")
    knowledge_pack = (UUID(pack["id"]), pack["version"]) if pack else None
    plan_source = next(
        (
            source
            for source in checkpoint["components"]
            if source["reason"] == "confirmed_blueprint"
        ),
        None,
    )
    blueprint = (
        (UUID(plan_source["source_id"]), plan_source["source_version"]) if plan_source else None
    )
    try:
        current = chapter_snapshot(
            db,
            actor,
            grant,
            chapter,
            version,
            transaction=session,
            byte_budget=byte_budget,
            knowledge_pack=knowledge_pack,
            blueprint=blueprint,
        )
        review = (
            chapter_snapshot(
                db,
                actor,
                grant,
                chapter,
                version,
                for_review=True,
                transaction=session,
                byte_budget=byte_budget,
                knowledge_pack=knowledge_pack,
                blueprint=blueprint,
            )
            if "reviewManifest" in checkpoint
            else None
        )
    except (NotFound, Conflict) as exc:
        if pack is None and blueprint is None:
            raise
        raise ModelError("WORKFLOW_SOURCE_CHANGED") from exc
    except ModelError as exc:
        if str(exc) not in ("WORKFLOW_CONTEXT_LIMIT", "WORKFLOW_KNOWLEDGE_PACK_EMPTY"):
            raise
        raise ModelError("WORKFLOW_SOURCE_CHANGED") from exc
    if checkpoint["manifest"] != current["manifest"]:
        raise ModelError("WORKFLOW_SOURCE_CHANGED")
    if review is not None and review["manifest"] != checkpoint["reviewManifest"]:
        raise ModelError("WORKFLOW_SOURCE_CHANGED")
    return current


def accepted_suggestion(
    db: Database,
    session: Session,
    actor: Principal,
    grant: Grant,
    run: UUID,
    chapter: UUID,
    version: int,
) -> tuple[dict[str, Any], ChapterContext]:
    actor.require(grant)
    row = session.execute(
        text("""SELECT w.output AS suggestion,c.output AS context
        FROM workflow_runs r JOIN workflow_nodes w ON w.run_id=r.id AND w.node_id='write' AND w.state='Succeeded'
        JOIN workflow_nodes c ON c.run_id=r.id AND c.node_id='context' AND c.state='Succeeded'
        WHERE r.id=:run AND r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
        AND r.chapter_id=:chapter AND r.chapter_version=:version AND r.state='Completed'"""),
        {
            "run": str(run),
            "author": str(actor.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
            "chapter": str(chapter),
            "version": version,
        },
    ).one_or_none()
    if row is None:
        raise NotFound()
    current = _require_current_snapshot(
        db, session, actor, grant, chapter, version, loads(row.context)
    )
    return loads(row.suggestion), current
