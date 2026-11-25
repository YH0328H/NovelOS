"""Short-lived desktop model previews. Workers never receive a database handle."""

from collections.abc import Callable
from concurrent.futures import Future
from dataclasses import dataclass
from datetime import UTC, datetime
from threading import Lock, Thread
from time import monotonic
from uuid import UUID, uuid4

from sqlalchemy.exc import SQLAlchemyError

from novelos_api.model_gateway import ModelError
from novelos_api.preview_history import PreviewHistory, active_preview
from novelos_api.project_domain.model import NotFound


class ModelBusy(RuntimeError):
    pass


type PreviewScope = tuple[UUID, UUID, UUID, UUID, int, str]


@dataclass(slots=True)
class _Job:
    scope: PreviewScope
    deadline: float
    future: Future[object]


@dataclass(slots=True)
class _Run:
    scope: PreviewScope
    kind: str
    started_at: str
    status: str = "running"
    metrics: dict[str, object] | None = None
    definition: str | None = None
    review_metrics: dict[str, object] | None = None


def _metrics(trace: object) -> dict[str, object] | None:
    return (
        {
            key: trace.get(key)
            for key in (
                "provider",
                "model",
                "input_tokens",
                "output_tokens",
                "elapsed_ms",
            )
        }
        if isinstance(trace, dict)
        else None
    )


class PreviewJobs:
    def __init__(self) -> None:
        self._running: Future[object] | None = None
        self._jobs: dict[UUID, _Job] = {}
        self._recent: dict[UUID, _Run] = {}
        self._active: tuple[str, UUID, _Run] | None = None
        self._publication = Lock()

    @property
    def busy(self) -> bool:
        return self._running is not None and not self._running.done()

    def start(
        self,
        scope: PreviewScope,
        generate: Callable[[], object],
        *,
        kind: str = "preview",
        definition: str | None = None,
        follow_up: Callable[[object], object] | None = None,
        history: PreviewHistory | None = None,
    ) -> UUID:
        now = monotonic()
        self._jobs = {key: job for key, job in self._jobs.items() if job.deadline > now}
        if self.busy or len(self._jobs) >= 8:
            raise ModelBusy()
        identifier = uuid4()
        future: Future[object] = Future()
        run = _Run(scope, kind, datetime.now(UTC).isoformat(), definition=definition)
        if history is not None:
            if kind == "advisor":
                raise ValueError("Private previews cannot be recorded")
            history.start(identifier, kind, scope[3], scope[4], run.started_at)

        def worker() -> None:
            error = None
            result = None
            marker = active_preview.set(
                None
                if history is None
                else (
                    history.url,
                    history.author,
                    history.project,
                    history.branch,
                    str(identifier),
                )
            )
            try:
                result = generate()
                if follow_up is not None:
                    with self._publication:
                        proceed = run.status == "running"
                    if proceed:
                        result = follow_up(result)
            except (ModelError, ValueError) as exc:
                error = exc
            except Exception:  # noqa: BLE001 - Isolate unexpected failures at the worker boundary.
                error = ModelError("Model preview worker failed")
            finally:
                active_preview.reset(marker)
            with self._publication:
                if isinstance(result, dict):
                    run.metrics = _metrics(result.get("trace"))
                    evaluation = result.get("evaluation")
                    if isinstance(evaluation, dict):
                        run.review_metrics = _metrics(evaluation.get("trace"))
                run.status = (
                    "cancelled"
                    if run.status == "cancelling"
                    else "failed"
                    if error
                    else "succeeded"
                )
                if history is not None:
                    try:
                        history.finish(identifier, run.status)
                    except SQLAlchemyError:
                        if run.status != "cancelled":
                            run.status = "failed"
                            error = ModelError("Model preview history could not be saved")
                    self._active = None
                if run.status == "cancelled":
                    future.set_exception(ModelError("MODEL_PREVIEW_CANCELLED"))
                elif error is not None:
                    future.set_exception(error)
                else:
                    future.set_result(result)

        if history is not None:
            self._active = (history.url, identifier, run)
        try:
            Thread(target=worker, name="novelos-model-preview", daemon=True).start()
        except RuntimeError:
            self._active = None
            if history is not None:
                history.finish(identifier, "failed")
            raise ModelError("Model preview worker could not start") from None
        self._running = future
        self._jobs[identifier] = _Job(scope, now + 180, future)
        if kind != "advisor":
            self._recent[identifier] = run
        if len(self._recent) > 64:
            del self._recent[next(iter(self._recent))]
        return identifier

    def active_public(self, database_url: str) -> tuple[str, str] | None:
        with self._publication:
            if self._active is None or self._active[0] != database_url:
                return None
            _, identifier, run = self._active
            return str(identifier), run.status

    def cancel(self, lease: UUID, project: UUID, branch: UUID, identifier: UUID) -> dict:
        with self._publication:
            run = self._recent.get(identifier)
            if run is None or run.scope[:3] != (lease, project, branch):
                raise NotFound()
            if run.status == "running":
                run.status = "cancelling"
                self._jobs.pop(identifier, None)
            return {"status": run.status}

    def list_recent(self, lease: UUID, project: UUID, branch: UUID) -> list[dict[str, object]]:
        runs: list[dict[str, object]] = []
        for identifier, run in reversed(self._recent.items()):
            if run.scope[:3] != (lease, project, branch):
                continue
            runs.append(
                {
                    "id": identifier,
                    "targetId": run.scope[3],
                    "targetVersion": run.scope[4],
                    "kind": run.kind,
                    "status": run.status,
                    "startedAt": run.started_at,
                    "metrics": run.metrics,
                    **({"reviewMetrics": run.review_metrics} if run.review_metrics else {}),
                    **({"definition": run.definition} if run.definition is not None else {}),
                }
            )
        return runs

    def poll(
        self, scope: PreviewScope, identifier: UUID, *, retain: bool = False
    ) -> dict[str, object]:
        with self._publication:
            run = self._recent.get(identifier)
            if run is not None and run.scope == scope and run.status in ("cancelling", "cancelled"):
                raise ModelError("MODEL_PREVIEW_CANCELLED")
            job = self._jobs.get(identifier)
            if job is None or job.scope != scope or job.deadline <= monotonic():
                raise NotFound()
        if not job.future.done():
            return {"status": "running"}
        if not retain or job.future.exception() is not None:
            self._jobs.pop(identifier)
        return {"status": "ready", "preview": job.future.result()}

    def discard(self, scope: PreviewScope, identifier: UUID) -> None:
        job = self._jobs.get(identifier)
        if job is not None and job.scope == scope and job.future.done():
            self._jobs.pop(identifier, None)

    def forget(self, lease: UUID) -> None:
        with self._publication:
            for run in self._recent.values():
                if run.scope[0] == lease and run.status == "running":
                    run.status = "cancelling"
            self._jobs = {key: job for key, job in self._jobs.items() if job.scope[0] != lease}
            self._recent = {key: run for key, run in self._recent.items() if run.scope[0] != lease}
