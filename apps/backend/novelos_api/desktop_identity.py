"""Session authority for the private desktop pipe. No HTTP routes."""

import json
import re
import sqlite3
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from os import getenv
from pathlib import Path
from secrets import compare_digest, token_urlsafe
from time import monotonic
from typing import Any
from uuid import UUID, uuid4

from alembic.util.exc import CommandError
from sqlalchemy.exc import SQLAlchemyError

from novelos_api.chapter_context import context_cache, default_cache_capacity
from novelos_api.chapter_writer import WRITER_CONTEXT_BUDGET, parse_task_style
from novelos_api.command_overview import overview
from novelos_api.connector_calls import AlreadySubmitted
from novelos_api.core.database import Database
from novelos_api.core.local_secret import protect, unprotect
from novelos_api.desktop_recovery import ensure_current, manage_backup
from novelos_api.desktop_workspace import (
    WorkspaceCall,
    _configured_gateway,
    _id,
    _integer,
    open_workspace,
)
from novelos_api.mcp_catalog import CatalogUnavailable, ToolChanged
from novelos_api.model_gateway import ModelError, ModelGateway
from novelos_api.ollama_provider import OllamaProvider, installed_models
from novelos_api.preview_jobs import ModelBusy, PreviewJobs
from novelos_api.project_domain.model import (
    Conflict,
    Forbidden,
    Grant,
    InvalidName,
    NotFound,
    Principal,
    Unavailable,
)
from novelos_api.project_domain.recovery import RecoveryError
from novelos_api.project_domain.service import ProjectStateManager
from novelos_api.project_domain.sqlite_store import SQLiteProjectStorage
from novelos_api.remote_model import RemoteProvider
from novelos_api.specialist_context import specialist_snapshot
from novelos_api.story_agents import SPECIALISTS
from novelos_api.workflow_packs import resolve_plan
from novelos_api.workflow_plan import (
    ANALYSIS_DEFINITION,
    ANALYSIS_PLANS,
    DEFINITION,
    SPECIALIST_PLANS,
    is_specialist_plan,
    plan_chapter_request,
)
from novelos_api.workflows import (
    PRIORITIES,
    WorkflowExecutor,
    WorkflowStore,
    chapter_snapshot,
    saved_manuscript,
)

MAX_FRAME = 2 * 1024 * 1024
_WINDOW = re.compile(r"[a-zA-Z0-9_-]{1,64}")
_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")


class IdentityRejected(Exception):
    pass


class Profile:
    def __init__(self, root: Path) -> None:
        if not root.is_absolute() or not root.is_dir() or root.resolve() != root:
            raise ValueError("Identity requires a canonical local directory")
        self.root = root
        self._file = root / "desktop-identity.sqlite3"
        if self._file.is_symlink() or (self._file.exists() and not self._file.is_file()):
            raise ValueError("Invalid identity file")
        with self._open() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute(
                "CREATE TABLE IF NOT EXISTS profile (slot INTEGER PRIMARY KEY CHECK(slot=1), author TEXT NOT NULL)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS session_audit (id INTEGER PRIMARY KEY, at TEXT NOT NULL, run TEXT NOT NULL, window TEXT NOT NULL, event TEXT NOT NULL)"
            )
            db.execute("INSERT OR IGNORE INTO profile VALUES (1, ?)", (str(uuid4()),))
            db.execute("""CREATE TABLE IF NOT EXISTS remote_credential
                (slot INTEGER PRIMARY KEY CHECK(slot=1), blob BLOB NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS context_cache_preferences (
                slot INTEGER PRIMARY KEY CHECK(slot=1), version INTEGER NOT NULL CHECK(version>0),
                capacity INTEGER NOT NULL CHECK(capacity BETWEEN 0 AND 128))""")
            db.execute("""CREATE TABLE IF NOT EXISTS local_model_preference (
                slot INTEGER PRIMARY KEY CHECK(slot=1), version INTEGER NOT NULL CHECK(version>0),
                model TEXT, review_model TEXT)""")
            if not any(
                column[1] == "review_model"
                for column in db.execute("PRAGMA table_info(local_model_preference)")
            ):
                db.execute("ALTER TABLE local_model_preference ADD COLUMN review_model TEXT")
            row = db.execute("SELECT author FROM profile WHERE slot=1").fetchone()
            self.author = UUID(row[0])

    @contextmanager
    def _open(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self._file, timeout=2)
        try:
            with db:
                yield db
        finally:
            db.close()

    def audit(self, run: UUID, window: str, event: str) -> None:
        with self._open() as db:
            db.execute(
                "INSERT INTO session_audit(at, run, window, event) VALUES(?, ?, ?, ?)",
                (datetime.now(UTC).isoformat(), str(run), window, event),
            )

    def _credential_scope(self) -> bytes:
        return b"NovelOS:remote-credential:v1:" + self.author.bytes

    @staticmethod
    def _cache_preference(db: sqlite3.Connection) -> tuple[int, int]:
        row = db.execute(
            "SELECT version,capacity FROM context_cache_preferences WHERE slot=1"
        ).fetchone()
        return row if row else (0, default_cache_capacity())

    def cache_preference(self) -> tuple[int, int]:
        with self._open() as db:
            return self._cache_preference(db)

    def save_cache_preference(self, expected: int, capacity: int) -> tuple[int, int]:
        if not 0 <= capacity <= 128:
            raise ValueError("Invalid cache capacity")
        with self._open() as db:
            db.execute("BEGIN IMMEDIATE")
            version, current = self._cache_preference(db)
            if version == expected + 1 and current == capacity:
                return version, current
            if version != expected:
                raise Conflict()
            db.execute(
                "INSERT OR REPLACE INTO context_cache_preferences VALUES (1,?,?)",
                (version + 1, capacity),
            )
            return version + 1, capacity

    @staticmethod
    def _local_model(db: sqlite3.Connection) -> tuple[int, str | None, str | None]:
        row = db.execute(
            "SELECT version,model,review_model FROM local_model_preference WHERE slot=1"
        ).fetchone()
        return row if row else (0, None, None)

    def local_model(self) -> tuple[int, str | None, str | None]:
        with self._open() as db:
            return self._local_model(db)

    def select_local_model(
        self, expected: int, model: str | None, review_model: str | None
    ) -> tuple[int, str | None, str | None]:
        with self._open() as db:
            db.execute("BEGIN IMMEDIATE")
            version, current, current_reviewer = self._local_model(db)
            if version == expected + 1 and (current, current_reviewer) == (model, review_model):
                return version, current, current_reviewer
            if version != expected:
                raise Conflict()
            db.execute(
                "INSERT OR REPLACE INTO local_model_preference (slot,version,model,review_model) VALUES (1,?,?,?)",
                (version + 1, model, review_model),
            )
            return version + 1, model, review_model

    def remember_model(self, settings: RemoteProvider, key: str) -> None:
        payload = json.dumps(
            [
                settings.base_url,
                key,
                settings.model,
                settings.token_limit_field,
                settings.json_mode,
                settings.review_model,
            ]
        ).encode("ascii")
        ciphertext = protect(payload, self._credential_scope())
        with self._open() as db:
            db.execute("INSERT OR REPLACE INTO remote_credential VALUES(1,?)", (ciphertext,))

    def saved_model(self, allow_work: bool) -> RemoteProvider | None:
        with self._open() as db:
            row = db.execute("SELECT blob FROM remote_credential WHERE slot=1").fetchone()
        if row is None:
            return None
        try:
            payload = json.loads(unprotect(row[0], self._credential_scope()))
            if not isinstance(payload, list) or len(payload) not in (3, 5, 6):
                raise ValueError("Invalid saved model")
            base_url, key, model = payload[:3]
            field, json_mode = (
                payload[3:5] if len(payload) >= 5 else ("max_completion_tokens", True)
            )
            return RemoteProvider(
                base_url,
                key,
                model,
                allow_work,
                token_limit_field=field,
                json_mode=json_mode,
                review_model=payload[5] if len(payload) == 6 else None,
            )
        except (OSError, ValueError, TypeError, RecursionError) as exc:
            raise Unavailable() from exc

    def forget_model(self) -> None:
        with self._open() as db:
            db.execute("DELETE FROM remote_credential WHERE slot=1")


@dataclass(frozen=True, slots=True)
class _Lease:
    id: UUID
    digest: bytes
    expires: float
    end: float
    can_write: bool


class DesktopSessions:
    def __init__(self, profile: Profile, *, clock: Callable[[], float] = monotonic) -> None:
        self.profile = profile
        self._run = uuid4()
        self._clock = clock
        self._leases: dict[str, _Lease] = {}
        self._remote: dict[UUID, RemoteProvider] = {}
        self._saved_remote_leases: set[UUID] = set()
        self.previews = PreviewJobs()
        self.workflows = WorkflowExecutor()
        self._local_model = profile.local_model()
        context_cache.configure(profile.cache_preference()[1])
        self.profile.audit(self._run, "host", "started")

    def _expire(self, window: str) -> _Lease | None:
        lease = self._leases.get(window)
        if lease is not None and lease.expires <= self._clock():
            del self._leases[window]
            self.previews.forget(lease.id)
            self._remote.pop(lease.id, None)
            self._saved_remote_leases.discard(lease.id)
            self.profile.audit(self._run, window, "expired")
            return None
        return lease

    def _match(self, window: str, credential: str) -> _Lease:
        lease = self._expire(window)
        if (
            lease is None
            or not _TOKEN.fullmatch(credential)
            or not compare_digest(lease.digest, sha256(credential.encode()).digest())
        ):
            self.profile.audit(self._run, window, "denied")
            raise IdentityRejected()
        return lease

    def issue(
        self, window: str, credential: str | None, *, can_write: bool = True
    ) -> tuple[str, int]:
        if not _WINDOW.fullmatch(window):
            raise IdentityRejected()
        now = self._clock()
        if credential is None:
            if self._expire(window) is not None:
                raise IdentityRejected()
            identifier, end, event = uuid4(), now + 8 * 3600, "issued"
        else:
            lease = self._match(window, credential)
            identifier, end, event, can_write = lease.id, lease.end, "renewed", lease.can_write
        token = token_urlsafe(32)
        expires = min(now + 900, end)
        self.profile.audit(self._run, window, event)
        self._leases[window] = _Lease(
            identifier, sha256(token.encode()).digest(), expires, end, can_write
        )
        return token, int(expires - now)

    def status(self, window: str, credential: str) -> int:
        return max(0, int(self._match(window, credential).expires - self._clock()))

    def authorize(
        self, window: str, credential: str, requested: Grant, grants: frozenset[Grant]
    ) -> Principal:
        """Used only with grants constructed by backend policy, never by the pipe peer/UI."""
        self._match(window, credential)
        try:
            principal = Principal(self.profile.author, grants)
            principal.require(requested)
        except (Forbidden, NotFound):
            self.profile.audit(self._run, window, "authorization_denied")
            raise
        return principal

    def revoke(self, window: str, credential: str) -> None:
        lease = self._match(window, credential)
        del self._leases[window]
        self.previews.forget(lease.id)
        self._remote.pop(lease.id, None)
        self._saved_remote_leases.discard(lease.id)
        self.profile.audit(self._run, window, "revoked")

    def authorize_workspace(self, window: str, credential: str, call: WorkspaceCall) -> Principal:
        lease = self._match(window, credential)
        if (call.is_write or call.is_preview) and not lease.can_write:
            self.profile.audit(self._run, window, "authorization_denied")
            raise Forbidden()
        # The command is from the server's allowlist. The author-scoped store establishes ownership.
        return Principal(self.profile.author, frozenset({call.grant}))

    def preview_lease(self, window: str, credential: str) -> UUID:
        return self._match(window, credential).id

    def can_upgrade(self, window: str, credential: str) -> bool:
        return self._match(window, credential).can_write

    def remote_gateway(self, lease: UUID, *, review: bool = False) -> ModelGateway | None:
        settings = self._remote.get(lease)
        if settings is None:
            return None
        if not settings.allow_work:
            raise ModelError("MODEL_REMOTE_DISABLED")
        return ModelGateway(settings.reviewer() if review else settings)

    def selected_gateway(self, lease: UUID, *, review: bool = False) -> ModelGateway | None:
        remote = self.remote_gateway(lease, review=review)
        _, primary, reviewer = self._local_model
        model = (reviewer if review else None) or primary
        return remote or (ModelGateway(OllamaProvider(model)) if model else None)

    def model_authorization(self, window: str, lease: UUID) -> Callable[[], bool]:
        settings = self._remote.get(lease)
        local_version = self._local_model[0]

        def authorized() -> bool:
            current = self._leases.get(window)
            return bool(
                current
                and current.id == lease
                and current.can_write
                and current.expires > self._clock()
                and self._remote.get(lease) is settings
                and (
                    settings.allow_work
                    if settings is not None
                    else self._local_model[0] == local_version
                )
            )

        return authorized

    def model_settings(self, lease: UUID, call: WorkspaceCall) -> object:
        r = call.request
        settings = self._remote.get(lease)
        if call.op == "model.localDiscover":
            try:
                return {"models": installed_models()}
            except ModelError as exc:
                raise ModelError("MODEL_LOCAL_UNREACHABLE") from exc
        if call.op in ("model.localGet", "model.localSave"):
            if call.op == "model.localSave":
                model = r["model"]
                reviewer = r.get("reviewModel", self._local_model[2])
                selected = [name for name in (model, reviewer) if name is not None]
                for name in selected:
                    OllamaProvider(name)
                if selected:
                    try:
                        available = installed_models()
                    except ModelError as exc:
                        raise ModelError("MODEL_LOCAL_UNREACHABLE") from exc
                    if any(name not in available for name in selected):
                        raise ModelError("MODEL_LOCAL_NOT_INSTALLED")
                self._local_model = self.profile.select_local_model(
                    _integer(r["expected"], 0), model, reviewer
                )
            version, model, reviewer = self._local_model
            return {
                "version": version,
                "model": model,
                "reviewModel": reviewer,
                "startupModel": getenv("NOVELOS_LOCAL_OLLAMA_MODEL") or None,
            }
        if call.op == "model.get":
            return settings.settings() if settings is not None else None
        if call.op == "model.clear":
            self._remote.pop(lease, None)
            self._saved_remote_leases.discard(lease)
            return None
        if call.op == "model.forget":
            self.profile.forget_model()
            for active in self._saved_remote_leases:
                self._remote.pop(active, None)
            self._saved_remote_leases.clear()
            return None
        if call.op in ("model.saved", "model.activate"):
            allow_work = r.get("allowWork", False)
            if type(allow_work) is not bool:
                raise ValueError("Invalid model permission")
            saved = self.profile.saved_model(allow_work)
            if saved is None:
                if call.op == "model.activate":
                    raise NotFound()
                return None
            if call.op == "model.activate":
                self._remote[lease] = saved
                self._saved_remote_leases.add(lease)
            return saved.settings()
        if call.op == "model.set":
            remember = r.get("remember", False)
            if type(remember) is not bool:
                raise ValueError("Invalid credential preference")
            remote_selected = RemoteProvider(
                r["baseUrl"],
                r["key"],
                r["model"],
                r["allowWork"],
                token_limit_field=r.get("tokenLimitField", "max_completion_tokens"),
                json_mode=r.get("jsonMode", True),
                review_model=r.get("reviewModel"),
            )
            if remember:
                self.profile.remember_model(remote_selected, r["key"])
                self._saved_remote_leases.add(lease)
            else:
                self._saved_remote_leases.discard(lease)
            self._remote[lease] = remote_selected
            return None
        if r["confirmed"] is not True:
            raise ValueError("Explicit connection check confirmation required")
        if settings is None:
            raise ModelError("MODEL_UNAVAILABLE")
        review = r.get("review", False)
        if type(review) is not bool:
            raise ValueError("Invalid connection test target")
        return (settings.reviewer() if review else settings).test()

    def workflow(
        self, window: str, lease: UUID, call: WorkspaceCall, actor: Principal, db: Database
    ) -> object:
        store = WorkflowStore(db, actor, call.grant)
        op, r = call.op, call.request
        if op == "workflow.analysisList":
            return store.list_analysis(None if r["after"] is None else _id(r["after"]))
        if op in ("workflow.list", "workflow.read"):
            owner, pending = self.workflows.dispatch_snapshot(str(db.engine.url))

            def dispatch(item):
                if item["state"] == "Queued":
                    item["dispatch"] = "Scheduled" if item["id"] in pending else "NeedsResume"
                return item

            if op == "workflow.list":
                return [dispatch(item) for item in store.list(owner)]
            return dispatch(store.read(str(_id(r["runId"])), owner))
        if op == "workflow.catalog":
            return store.catalog(None if r.get("after") is None else _id(r["after"]))
        command = str(_id(r["commandId"]))
        specialist_review = False
        if op == "workflow.start":
            definition = r.get("definition", DEFINITION)
            if not isinstance(definition, str) or len(definition) > 64:
                raise ValueError("Invalid workflow definition")
            run, chapter, version = command, _id(r["id"]), _integer(r["version"], 1)
            brief, tokens, seconds = (
                r["brief"],
                _integer(r["tokens"], 8192),
                _integer(r["seconds"], 5),
            )
            if (
                not isinstance(brief, str)
                or not brief.strip()
                or len(brief) > 2048
                or "\0" in brief
                or tokens > 262144
                or seconds > 600
            ):
                raise ValueError("Invalid workflow constraints")
            context_bytes = _integer(r.get("contextBytes", WRITER_CONTEXT_BUDGET), 8192)
            if context_bytes > WRITER_CONTEXT_BUDGET:
                raise ValueError("Invalid workflow context capacity")
            selection = r.get("knowledgePack")
            if "knowledgePack" in r and (
                not isinstance(selection, dict) or selection.keys() != {"id", "version"}
            ):
                raise ValueError("Invalid workflow knowledge pack reference")
            pack = (
                (_id(selection["id"]), _integer(selection["version"], 1))
                if selection is not None
                else None
            )
            plan_ref = r.get("blueprint")
            if "blueprint" in r and (
                not isinstance(plan_ref, dict) or plan_ref.keys() != {"id", "version"}
            ):
                raise ValueError("Invalid blueprint reference")
            blueprint = (
                (_id(plan_ref["id"]), _integer(plan_ref["version"], 1))
                if plan_ref is not None
                else None
            )
            request: dict[str, Any] = {"brief": brief, "tokens": tokens, "seconds": seconds}
            if "initialDeniedCapabilities" in r:
                request["initialDeniedCapabilities"] = r["initialDeniedCapabilities"]
            if pack is not None:
                request["knowledgePack"] = {"id": str(pack[0]), "version": pack[1]}
            if blueprint is not None:
                request["blueprint"] = {"id": str(blueprint[0]), "version": blueprint[1]}
            if context_bytes != WRITER_CONTEXT_BUDGET:
                request["contextBytes"] = context_bytes
            priority = r.get("priority", "normal")
            if not isinstance(priority, str) or priority not in PRIORITIES:
                raise ValueError("Invalid workflow priority")
            if priority != "normal":
                request["priority"] = priority
            retry_rate_limit = r.get("retryRateLimit", False)
            if type(retry_rate_limit) is not bool:
                raise ValueError("Invalid workflow recovery setting")
            evidence_required = r.get("requireVerifiedEvidence", False)
            if type(evidence_required) is not bool:
                raise ValueError("Invalid research quality setting")
            if evidence_required:
                request["requireVerifiedEvidence"] = True
            style_required = r.get("requireNoStyleFindings", False)
            if type(style_required) is not bool:
                raise ValueError("Invalid style quality setting")
            if style_required:
                request["requireNoStyleFindings"] = True
            task_style = parse_task_style(r.get("taskStyle", ""))
            if task_style:
                request["taskStyle"] = task_style
            auto_plan = r.get("autoPlan", False)
            if type(auto_plan) is not bool:
                raise ValueError("Invalid workflow planning mode")
            if "autonomy" in r:
                level = r["autonomy"]
                if level not in ("L1", "L2", "L3", "L4"):
                    raise ValueError("Invalid chapter workflow autonomy")
                if ("autoPlan" in r and auto_plan != (level in ("L3", "L4"))) or (
                    "retryRateLimit" in r and retry_rate_limit != (level == "L4")
                ):
                    raise ValueError("Workflow settings conflict with the selected autonomy")
                request["autonomy"] = level
                auto_plan = level in ("L3", "L4")
                retry_rate_limit = level == "L4"
            if definition in SPECIALIST_PLANS or "specialist" in r:
                with store.transaction() as db_session:
                    steps, _ = resolve_plan(db_session, store.scope, definition)
                if not is_specialist_plan(steps):
                    raise ValueError("Specialist input requires a specialist workflow")
                specialist_review = any(step.id == "specialist_assess" for step in steps)
                specialist = r.get("specialist")
                if (
                    not isinstance(specialist, dict)
                    or "role" not in specialist
                    or specialist.keys() - {"role", "agent", "localStoryContext"}
                    or not isinstance(specialist["role"], str)
                    or specialist["role"] not in SPECIALISTS
                    or type(specialist.get("localStoryContext", False)) is not bool
                    or request.get("autonomy") != "L1"
                    or r.keys()
                    & {
                        "manuscriptRevision",
                        "contextBytes",
                        "blueprint",
                        "taskStyle",
                        "styleSkill",
                        "quality",
                        "requireVerifiedEvidence",
                        "requireNoStyleFindings",
                    }
                    or (
                        specialist["role"] == "memory"
                        and (
                            r.keys() & {"skill", "knowledgePack"}
                            or specialist.get("localStoryContext")
                        )
                    )
                ):
                    raise ValueError("Invalid specialist workflow request")
                request["specialist"] = {"role": specialist["role"]}
                if specialist.get("localStoryContext"):
                    request["specialist"]["localStoryContext"] = True
                if "agent" in specialist:
                    ref = specialist["agent"]
                    if not isinstance(ref, dict) or ref.keys() != {"id", "version"}:
                        raise ValueError("Invalid specialist Agent reference")
                    request["specialist"]["agent"] = {
                        "id": str(_id(ref["id"])),
                        "version": _integer(ref["version"], 1),
                    }
            elif request.get("autonomy") == "L1":
                definition = r.get("definition", ANALYSIS_DEFINITION)
                if {"requireVerifiedEvidence", "requireNoStyleFindings"} & r.keys():
                    raise ValueError(
                        "Analysis-only task cannot request draft generation or draft acceptance gates"
                    )
                revision = _integer(r.get("manuscriptRevision"), 1)
                saved_manuscript(db, actor, call.grant, chapter, revision)
                request["manuscriptRevision"] = revision
            elif "manuscriptRevision" in r or definition in ANALYSIS_PLANS:
                raise ValueError("Saved manuscript analysis requires L1 autonomy")
            if retry_rate_limit:
                request["retryRateLimit"] = True
            if auto_plan:
                selected = plan_chapter_request(
                    style=style_required or bool(task_style) or r.get("styleSkill") is not None,
                    evidence=evidence_required or pack is not None,
                )
                if "definition" in r and definition != selected:
                    raise ValueError("Expected workflow does not match the selected plan")
                definition = selected
                request["autoPlan"] = True
            for key in ("skill", "styleSkill"):
                if key not in r:
                    continue
                ref = r[key]
                if key == "styleSkill" and ref is None:
                    request[key] = None
                    continue
                if not isinstance(ref, dict) or ref.keys() != {"id", "version"}:
                    raise ValueError("Invalid workflow skill reference")
                request[key] = {"id": str(_id(ref["id"])), "version": _integer(ref["version"], 1)}
            if "costCapMicros" in r or "rateMicros" in r:
                if "costCapMicros" not in r or "rateMicros" not in r:
                    raise ValueError("Set both the workflow rate and cost cap")
                request["costCapMicros"] = _integer(r["costCapMicros"], 0)
                request["rateMicros"] = _integer(r["rateMicros"], 0)
            if "quality" in r:
                if r["quality"] not in ("review_all", "no_canon_conflicts", "no_findings"):
                    raise ValueError("Invalid workflow quality floor")
                request["quality"] = r["quality"]
            if "specialist" in request:
                specialist_snapshot(db, actor, call.grant, chapter, version, request)
            else:
                chapter_snapshot(
                    db,
                    actor,
                    call.grant,
                    chapter,
                    version,
                    byte_budget=context_bytes,
                    knowledge_pack=pack,
                    blueprint=blueprint,
                    for_review=request.get("autonomy") == "L1",
                )
            state = store.create(run, str(chapter), version, request, definition)
        elif op == "workflow.control":
            run, action = str(_id(r["runId"])), r["action"]
            if not isinstance(action, str):
                raise ValueError("Invalid workflow action")
            amended = None
            if "budget" in r:
                budget = r["budget"]
                if (
                    action != "retry"
                    or not isinstance(budget, dict)
                    or budget.keys() != {"tokens", "seconds"}
                ):
                    raise ValueError("Invalid workflow budget amendment")
                amended = {
                    "tokens": _integer(budget["tokens"], 8192),
                    "seconds": _integer(budget["seconds"], 5),
                }
                if amended["tokens"] > 262144 or amended["seconds"] > 600:
                    raise ValueError("Workflow budget amendment exceeds allowed limits")
            state = store.control(run, command, action, self.workflows.owner, budget=amended)
            if state != "Queued":
                self.workflows.drop_pending((str(db.engine.url), run))
                return {"id": run, "state": state}
            item = store.read(run, self.workflows.owner)
            definition = item["definition"]
            specialist_review = any(step["id"] == "specialist_assess" for step in item["plan"])
            chapter, version, request = (
                UUID(item["chapterId"]),
                item["chapterVersion"],
                item["request"],
            )
        else:
            raise ValueError("Unknown workflow operation")
        if state != "Queued":
            return {"id": run, "state": state}
        priority = request.get("priority", "normal")
        if not isinstance(priority, str) or priority not in PRIORITIES:
            raise ValueError("Invalid saved workflow priority")
        authorized = self.model_authorization(window, lease)
        try:
            gateway = self.selected_gateway(lease) or _configured_gateway()
            reviewer = self.selected_gateway(lease, review=True)
        except ModelError as exc:
            return {
                "id": run,
                "state": "Queued",
                "waitReason": str(exc)
                if str(exc) == "MODEL_REMOTE_DISABLED"
                else "MODEL_UNAVAILABLE",
            }
        if request.get("specialist", {}).get("localStoryContext") and (
            not gateway.uses_provider(OllamaProvider)
            or (
                specialist_review
                and reviewer is not None
                and not reviewer.uses_provider(OllamaProvider)
            )
        ):
            return {"id": run, "state": "Queued", "waitReason": "MODEL_LOCAL_CONTEXT_REQUIRED"}

        url = str(db.engine.url)
        pack = request.get("knowledgePack")
        knowledge_pack = (UUID(pack["id"]), pack["version"]) if pack is not None else None
        plan_ref = request.get("blueprint")
        blueprint = (UUID(plan_ref["id"]), plan_ref["version"]) if plan_ref is not None else None

        def launch() -> None:
            if not authorized():
                raise Forbidden()
            worker_db = Database(url)
            try:

                def context():
                    if "specialist" in request:
                        return specialist_snapshot(
                            worker_db, actor, call.grant, chapter, version, request
                        )
                    return chapter_snapshot(
                        worker_db,
                        actor,
                        call.grant,
                        chapter,
                        version,
                        byte_budget=request.get("contextBytes", WRITER_CONTEXT_BUDGET),
                        knowledge_pack=knowledge_pack,
                        blueprint=blueprint,
                        for_review=request.get("autonomy") == "L1",
                    )

                self.workflows.start(
                    WorkflowStore(worker_db, actor, call.grant),
                    run,
                    context,
                    gateway,
                    authorized,
                    definition,
                    review_context=lambda: chapter_snapshot(
                        worker_db,
                        actor,
                        call.grant,
                        chapter,
                        version,
                        for_review=True,
                        byte_budget=request.get("contextBytes", WRITER_CONTEXT_BUDGET),
                        knowledge_pack=knowledge_pack,
                        blueprint=blueprint,
                    ),
                    reviewer=reviewer,
                )
            except Exception:
                worker_db.close()
                raise

        started = self.workflows.schedule(
            (url, run),
            launch,
            authorized,
            lambda: self.previews.busy,
            priority=priority,
        )
        return {"id": run, "state": "Running" if started else "Queued"}

    def close(self) -> None:
        self.invalidate_workspaces()
        self.profile.audit(self._run, "host", "closed")

    def invalidate_workspaces(self) -> None:
        context_cache.clear()
        for lease in self._leases.values():
            self.previews.forget(lease.id)
        self._leases.clear()
        self._remote.clear()
        self._saved_remote_leases.clear()


def _request(
    sessions: DesktopSessions,
    message: object,
    generation: UUID | None = None,
    *,
    selection: sqlite3.Connection | None = None,
) -> dict[str, object]:
    if not isinstance(message, dict) or set(message) not in (
        {"op", "window"},
        {"op", "window", "credential"},
        {"op", "window", "credential", "request"},
    ):
        raise IdentityRejected()
    op, window, token = message["op"], message["window"], message.get("credential")
    if not isinstance(window, str) or not _WINDOW.fullmatch(window):
        raise IdentityRejected()
    if op == "begin" and "credential" not in message:
        token, ttl = sessions.issue(window, None)
        return {"ok": True, "credential": token, "ttl": ttl}
    if not isinstance(token, str):
        raise IdentityRejected()
    if "request" in message:
        if op != "workspace":
            raise IdentityRejected()
        sessions.status(window, token)
        try:
            call = WorkspaceCall(message["request"])
            principal = sessions.authorize_workspace(window, token, call)
            lease = sessions.preview_lease(window, token)
            if call.op.startswith("model."):
                principal.require(call.grant)
                return {"ok": True, "data": sessions.model_settings(lease, call)}
            if call.op in ("runtime.cacheRead", "runtime.cacheSave"):
                principal.require(call.grant)
                if call.op == "runtime.cacheSave":
                    version, capacity = sessions.profile.save_cache_preference(
                        _integer(call.request["expected"], 0),
                        _integer(call.request["capacity"], 0),
                    )
                    context_cache.configure(capacity)
                else:
                    version, capacity = sessions.profile.cache_preference()
                return {"ok": True, "data": {"version": version, "capacity": capacity}}
            if call.op.startswith("backup."):
                result = manage_backup(
                    call, principal, sessions.profile.root, generation, selection
                )
                if call.op == "backup.restore":
                    sessions.invalidate_workspaces()
                return {"ok": True, "data": result}
            if (
                call.op == "project.list"
                and selection is not None
                and sessions.can_upgrade(window, token)
            ):
                generation = ensure_current(
                    sessions.profile.root, principal.author_id, generation, selection
                )
            db = open_workspace(sessions.profile.root, principal.author_id, generation)
            try:
                if call.op == "runtime.overview":
                    return {"ok": True, "data": overview(db, principal, sessions.workflows.owner)}
                if call.op in (
                    "workflow.list",
                    "workflow.analysisList",
                    "workflow.catalog",
                    "workflow.read",
                    "workflow.start",
                    "workflow.control",
                ):
                    return {
                        "ok": True,
                        "data": sessions.workflow(window, lease, call, principal, db),
                    }
                if call.is_preview:
                    with sessions.workflows.model_slot:
                        start = call.op.endswith("Start") or call.op == "advisor.start"
                        if start and (
                            sessions.workflows.owner is not None or sessions.workflows.has_pending
                        ):
                            raise ModelBusy()
                        return {
                            "ok": True,
                            "data": call.preview(
                                principal,
                                db,
                                lease,
                                sessions.previews,
                                sessions.selected_gateway(lease) if start else None,
                                authorized=sessions.model_authorization(window, lease),
                                review_gateway=sessions.selected_gateway(lease, review=True)
                                if call.op == "story.continuityStart"
                                or (
                                    call.op == "agent.previewStart"
                                    and call.request.get("evaluate") is True
                                )
                                else None,
                            ),
                        }
                manager = ProjectStateManager(SQLiteProjectStorage(db))
                return {
                    "ok": True,
                    "data": call.dispatch(manager, principal, db, lease, sessions.previews),
                }
            finally:
                db.close()
        except Conflict:
            return {"ok": False, "error": "CONFLICT"}
        except NotFound:
            return {"ok": False, "error": "NOT_FOUND"}
        except Forbidden:
            return {"ok": False, "error": "FORBIDDEN"}
        except ModelBusy:
            return {"ok": False, "error": "MODEL_BUSY"}
        except ModelError as exc:
            code = str(exc)
            return {
                "ok": False,
                "error": code
                if code
                in {
                    "MODEL_AUTH",
                    "MODEL_RATE_LIMIT",
                    "MODEL_OUTPUT_TRUNCATED",
                    "MODEL_INVALID_RESPONSE",
                    "MODEL_EVIDENCE_MISMATCH",
                    "MODEL_REMOTE_DISABLED",
                    "MODEL_LOCAL_UNREACHABLE",
                    "MODEL_LOCAL_NOT_INSTALLED",
                    "MODEL_LOCAL_CONTEXT_REQUIRED",
                    "MODEL_SHARED_BUDGET",
                    "WORKFLOW_CAPABILITY_RESTRICTED",
                    "AGENT_DEFINITION_CHANGED",
                    "MODEL_AUTHORIZATION_CHANGED",
                    "MODEL_PREVIEW_CANCELLED",
                    "CONTINUITY_INPUT_LIMIT",
                    "WORKFLOW_QUALITY",
                    "WORKFLOW_SOURCE_CHANGED",
                    "WORKFLOW_CONTEXT_LIMIT",
                    "KNOWLEDGE_PACK_NO_VERIFIED_SOURCES",
                    "WORKFLOW_KNOWLEDGE_PACK_EMPTY",
                }
                else "MODEL_UNAVAILABLE",
            }
        except AlreadySubmitted:
            return {"ok": False, "error": "CONNECTOR_ALREADY_SUBMITTED"}
        except ToolChanged:
            return {"ok": False, "error": "CONNECTOR_TOOL_CHANGED"}
        except CatalogUnavailable:
            return {"ok": False, "error": "CONNECTOR_UNAVAILABLE"}
        except RecoveryError:
            return {"ok": False, "error": "STORAGE_UNAVAILABLE"}
        except (InvalidName, ValueError, TypeError):
            return {"ok": False, "error": "INVALID_REQUEST"}
        except (Unavailable, OSError, SQLAlchemyError, sqlite3.Error, CommandError):
            return {"ok": False, "error": "STORAGE_UNAVAILABLE"}
    if op == "renew":
        token, ttl = sessions.issue(window, token)
        return {"ok": True, "credential": token, "ttl": ttl}
    if op == "status":
        return {"ok": True, "ttl": sessions.status(window, token)}
    if op == "logout":
        sessions.revoke(window, token)
        return {"ok": True, "ttl": 0}
    raise IdentityRejected()


def main() -> int:
    if len(sys.argv) != 2 or sys.stdin.isatty() or sys.stdout.isatty():
        return 2
    try:
        from novelos_api.workspace_selection import selected, workspace_guard

        profile = Profile(Path(sys.argv[1]))
        with workspace_guard(profile.root) as guard:
            sessions = DesktopSessions(profile)
            try:
                while frame := sys.stdin.buffer.readline(MAX_FRAME + 1):
                    if len(frame) > MAX_FRAME or not frame.endswith(b"\n"):
                        return 2
                    try:
                        reply = _request(
                            sessions,
                            json.loads(frame),
                            selected(guard, profile.author),
                            selection=guard,
                        )
                    except (ValueError, IdentityRejected):
                        reply = {"ok": False}
                    print(json.dumps(reply, default=str, separators=(",", ":")), flush=True)
            finally:
                sessions.close()
    except (OSError, sqlite3.Error, ValueError):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
