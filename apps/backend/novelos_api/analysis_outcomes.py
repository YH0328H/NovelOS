"""Branch-scoped publication of selected specialist results as ordinary outcomes."""

from datetime import UTC, datetime
from json import dumps, loads
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.preview_jobs import PreviewJobs
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
)
from novelos_api.workflow_packs import resolve_plan
from novelos_api.workflow_plan import is_specialist_plan

ANALYSIS_REVISION = "0016_analysis_outcomes"
_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"


class AnalysisOutcomes:
    def __init__(self, database: Database, actor: Principal, grant: Grant) -> None:
        actor.require(grant)
        self.database, self.grant = database, grant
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
            ON p.id=b.project_id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
            self.scope,
        )
        if archived is None:
            raise NotFound()
        if archived and command is Command.SAVE_ANALYSIS:
            raise Forbidden()

    @staticmethod
    def _read(db: Session, args: dict):
        return (
            db.execute(
                text(f"""SELECT id,target_id,target_version,payload,saved_at
            FROM analysis_outcomes WHERE {_SCOPE} AND id=:id"""),
                args,
            )
            .mappings()
            .first()
        )

    @staticmethod
    def _view(row) -> dict:
        return {"id": row["id"], "savedAt": row["saved_at"], "report": loads(row["payload"])}

    def _insert(self, db: Session, args: dict, report: dict) -> dict:
        payload = dumps(report, default=str, ensure_ascii=False)
        saved = datetime.now(UTC).isoformat()
        db.execute(
            text("""INSERT INTO analysis_outcomes
            (author_id,project_id,branch_id,id,target_id,target_version,payload,saved_at)
            VALUES (:author,:project,:branch,:id,:target,:version,:payload,:saved)"""),
            {**args, "payload": payload, "saved": saved},
        )
        return {"id": args["id"], "savedAt": saved, "report": loads(payload)}

    def read(self, report: UUID) -> dict:
        with self.database.session() as db:
            self._guard(db, Command.READ_ANALYSIS)
            row = self._read(db, {**self.scope, "id": str(report)})
            if row is None:
                raise NotFound()
            return self._view(row)

    def list(self, after: UUID | None) -> list[dict]:
        with self.database.session() as db:
            self._guard(db, Command.READ_ANALYSIS)
            rows = db.execute(
                text(f"""SELECT id,target_id,target_version,saved_at,
                json_extract(payload,'$.summary') AS summary FROM analysis_outcomes
                WHERE {_SCOPE} AND id>:after ORDER BY id LIMIT 20"""),
                {**self.scope, "after": str(after) if after else ""},
            ).mappings()
            return [
                {
                    "id": row["id"],
                    "targetId": row["target_id"],
                    "targetVersion": row["target_version"],
                    "savedAt": row["saved_at"],
                    "summary": row["summary"],
                }
                for row in rows
            ]

    def save(
        self,
        jobs: PreviewJobs,
        lease: UUID,
        job: UUID,
        target: UUID,
        version: int,
        *,
        definition: tuple[UUID, int] | None = None,
    ) -> dict:
        project, branch = self.grant.project_id, self.grant.branch_id
        assert project is not None and branch is not None
        suffix = f":{definition[0]}:{definition[1]}" if definition is not None else ""
        preview_scope = (lease, project, branch, target, version, f"agent:impact{suffix}")
        args = {**self.scope, "id": str(job), "target": str(target), "version": version}
        with self.database.session() as db, db.begin():
            self._guard(db, Command.SAVE_ANALYSIS)
            prior = self._read(db, args)
            if prior is not None:
                if (prior["target_id"], prior["target_version"]) != (str(target), version):
                    raise Conflict()
                saved_report = self._view(prior)
                ref = saved_report["report"].get("definition")
                saved_definition = (UUID(ref["id"]), ref["version"]) if ref else None
                if saved_definition != definition:
                    raise Conflict()
                return saved_report
            ready = jobs.poll(preview_scope, job, retain=True)
            report = ready.get("preview")
            if not isinstance(report, dict) or report.get("role") != "impact":
                raise Conflict()
            result = self._insert(db, args, report)
        jobs.discard(preview_scope, job)
        return result

    def save_workflow(self, run: UUID) -> dict:
        args = {**self.scope, "id": str(run)}
        with self.database.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            self._guard(db, Command.SAVE_ANALYSIS)
            task = (
                db.execute(
                    text(f"""SELECT definition,state,chapter_id,chapter_version,request
                FROM workflow_runs WHERE {_SCOPE} AND id=:id"""),
                    args,
                )
                .mappings()
                .first()
            )
            if task is None:
                raise NotFound()
            if (
                task.state != "Completed"
                or loads(task.request).get("specialist", {}).get("role") != "impact"
            ):
                raise Conflict()
            plan, _ = resolve_plan(db, self.scope, task.definition)
            if not is_specialist_plan(plan):
                raise Conflict()
            output = db.scalar(
                text("""SELECT output FROM workflow_nodes
                WHERE run_id=:id AND node_id=:node AND state='Succeeded'
                ORDER BY attempt DESC LIMIT 1"""),
                {**args, "node": plan[-1].id},
            )
            report = loads(output).get("specialist") if output else None
            if (
                not isinstance(report, dict)
                or report.get("role") != "impact"
                or (report.get("targetId"), report.get("targetVersion"))
                != (task.chapter_id, task.chapter_version)
            ):
                raise Conflict()
            prior = self._read(db, args)
            if prior is not None:
                existing = self._view(prior)
                if existing["report"] != report:
                    raise Conflict()
                return existing
            return self._insert(
                db, {**args, "target": task.chapter_id, "version": task.chapter_version}, report
            )
