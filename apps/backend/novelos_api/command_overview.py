"""Author-scoped operational projection; no prompts or preview payloads."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.chapter_context import context_cache
from novelos_api.core.database import Database
from novelos_api.project_domain.model import Command, Forbidden, Grant, NotFound, Principal


def overview(db: Database, principal: Principal, running: str | None) -> list[dict[str, object]]:
    principal.require(Grant(Command.READ_COMMAND_OVERVIEW))
    with db.session() as session:
        rows = session.execute(
            text("""
            WITH workflow AS (
                SELECT project_id, branch_id,
                    SUM(CASE WHEN state='Running' AND :running IS NOT NULL AND owner IS :running THEN 1 ELSE 0 END) AS running,
                    SUM(CASE WHEN state='Queued' THEN 1 ELSE 0 END) AS queued,
                    SUM(CASE WHEN state='Reviewing' THEN 1 ELSE 0 END) AS reviewing,
                    SUM(CASE WHEN state IN ('Failed','Paused') OR
                        (state='Running' AND (:running IS NULL OR owner IS NOT :running)) THEN 1 ELSE 0 END) AS attention
                FROM workflow_runs WHERE author_id=:author GROUP BY project_id,branch_id
            ), approvals AS (
                SELECT p.project_id,p.branch_id,count(*) AS awaiting
                FROM protected_proposals p JOIN proposal_decisions d
                ON d.proposal_id=p.id AND d.author_id=p.author_id
                WHERE p.author_id=:author AND d.sequence=(SELECT max(last.sequence)
                    FROM proposal_decisions last WHERE last.proposal_id=p.id)
                    AND d.state IN ('Submitted','Reviewing','Approved')
                GROUP BY p.project_id,p.branch_id
            )
            SELECT p.id AS projectId,p.name AS projectName,p.archived,
                   b.id AS branchId,b.name AS branchName,
                   coalesce(w.running,0) AS running,coalesce(w.queued,0) AS queued,
                   coalesce(w.reviewing,0) AS reviewing,coalesce(w.attention,0) AS attention,
                   coalesce(a.awaiting,0) AS approvals
            FROM projects p JOIN branches b ON b.project_id=p.id
            LEFT JOIN workflow w ON w.project_id=p.id AND w.branch_id=b.id
            LEFT JOIN approvals a ON a.project_id=p.id AND a.branch_id=b.id
            WHERE p.author_id=:author ORDER BY p.archived,p.name,p.id,b.name,b.id
        """),
            {"author": str(principal.author_id), "running": running},
        ).mappings()
        return [{**dict(row), "archived": bool(row.archived)} for row in rows]


def model_calls(
    db: Database,
    principal: Principal,
    grant: Grant,
    before: UUID | None,
    preview_id: UUID | None = None,
) -> dict:
    principal.require(grant)
    if (
        grant.command is not Command.READ_RUNTIME_PERFORMANCE
        or grant.project_id is None
        or grant.branch_id is None
    ):
        raise Forbidden()
    scope = {
        "author": str(principal.author_id),
        "project": str(grant.project_id),
        "branch": str(grant.branch_id),
    }
    match_scope = "author_id=:author AND project_id=:project AND branch_id=:branch"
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
        if not session.scalar(text("SELECT 1 FROM sqlite_master WHERE name='public_model_calls'")):
            if before is not None or preview_id is not None:
                raise NotFound()
            return {"items": [], "next": None}
        if preview_id is not None:
            scope["preview"] = str(preview_id)
            if not session.scalar(
                text("SELECT 1 FROM sqlite_master WHERE name='public_preview_runs'")
            ) or not (
                session.scalar(
                    text(f"SELECT 1 FROM public_preview_runs WHERE {match_scope} AND id=:preview"),
                    scope,
                )
            ):
                raise NotFound()
            match_scope += " AND preview_id=:preview"
        boundary = ""
        if before is not None:
            at = session.scalar(
                text(f"SELECT started_at FROM public_model_calls WHERE {match_scope} AND id=:id"),
                {**scope, "id": str(before)},
            )
            if at is None:
                raise NotFound()
            scope.update(at=at, id=str(before))
            boundary = "AND (started_at,id)<(:at,:id)"
        rows = (
            session.execute(
                text(f"""
            SELECT id, kind, started_at AS startedAt,
                   CASE status WHEN 'Pending' THEN 'Unconfirmed' ELSE status END AS status,
                   provider, model, input_tokens AS inputTokens, output_tokens AS outputTokens,
                   elapsed_ms AS elapsedMs
            FROM public_model_calls WHERE {match_scope} {boundary}
            ORDER BY started_at DESC,id DESC LIMIT 51
        """),
                scope,
            )
            .mappings()
            .all()
        )
        return {
            "items": [dict(row) for row in rows[:50]],
            "next": rows[49].id if len(rows) > 50 else None,
        }


def _continuity_comparisons(session: Session, scope: dict) -> list[dict]:
    return [
        dict(row)
        for row in session.execute(
            text("""
        WITH samples AS (
            SELECT json_extract(n.output,'$.comparisonKey') AS input_key,
                json_extract(n.output,'$.quality.floor') AS floor,
                json_extract(n.output,'$.trace.provider') AS provider,
                json_extract(n.output,'$.trace.model') AS model,
                json_extract(n.output,'$.trace.elapsed_ms') AS elapsed,
                json_extract(n.output,'$.trace.input_tokens') + json_extract(n.output,'$.trace.output_tokens') AS tokens,
                json_extract(n.output,'$.quality.passed') AS passed,
                json_extract(n.output,'$.quality.canonFindings') AS canon,
                json_extract(n.output,'$.quality.findings') AS findings,
                json_extract(n.output,'$.findings') AS finding_payload,
                n.started_at,n.run_id,n.attempt
            FROM workflow_runs w JOIN workflow_nodes n ON n.run_id=w.id
            WHERE w.author_id=:author AND w.project_id=:project AND w.branch_id=:branch
                AND n.started_at>=:since AND n.node_id='continuity' AND n.state='Succeeded'
                AND json_type(n.output,'$.comparisonKey')='text'
        ), ranked AS (
            SELECT *,row_number() OVER (PARTITION BY input_key,floor,provider,model
                ORDER BY started_at DESC,run_id DESC,attempt DESC) AS newest
            FROM samples WHERE floor IS NOT NULL AND provider IS NOT NULL AND model IS NOT NULL
                AND elapsed IS NOT NULL AND passed IS NOT NULL AND canon IS NOT NULL AND findings IS NOT NULL
        )
        SELECT a.floor,a.provider AS providerA,a.model AS modelA,b.provider AS providerB,b.model AS modelB,
            count(*) AS pairs,sum(a.passed) AS passedA,sum(b.passed) AS passedB,
            sum(a.passed<>b.passed OR a.canon<>b.canon OR a.findings<>b.findings) AS differences,
            sum(CASE WHEN a.finding_payload=b.finding_payload THEN 1 ELSE 0 END) AS matchingFindingsPairs,
            round(avg(a.elapsed)) AS meanMsA,round(avg(b.elapsed)) AS meanMsB,
            count(a.tokens+b.tokens) AS measuredPairs,
            round(avg(CASE WHEN b.tokens IS NOT NULL THEN a.tokens END)) AS meanTokensA,
            round(avg(CASE WHEN a.tokens IS NOT NULL THEN b.tokens END)) AS meanTokensB
        FROM ranked a JOIN ranked b ON a.input_key=b.input_key AND a.floor=b.floor
            AND (a.provider,a.model)<(b.provider,b.model)
        WHERE a.newest=1 AND b.newest=1
        GROUP BY a.floor,a.provider,a.model,b.provider,b.model
        ORDER BY pairs DESC,a.floor,a.provider,a.model,b.provider,b.model LIMIT 12
    """),
            scope,
        ).mappings()
    ]


def continuity_route_suggestions(comparisons: list[dict]) -> list[dict]:
    suggestions = []
    for row in comparisons:
        pairs = row["pairs"]
        if (
            pairs < 3
            or row["measuredPairs"] != pairs
            or row["matchingFindingsPairs"] != pairs
            or row["differences"]
            or row["passedA"] != pairs
            or row["passedB"] != pairs
        ):
            continue
        candidate, baseline = ("A", "B") if row["meanMsA"] < row["meanMsB"] else ("B", "A")
        faster, slower = row[f"meanMs{candidate}"], row[f"meanMs{baseline}"]
        candidate_tokens, baseline_tokens = (
            row[f"meanTokens{candidate}"],
            row[f"meanTokens{baseline}"],
        )
        if (
            slower <= 0
            or faster * 5 > slower * 4
            or candidate_tokens is None
            or baseline_tokens is None
            or candidate_tokens > baseline_tokens
        ):
            continue
        suggestions.append(
            {
                "floor": row["floor"],
                "pairs": pairs,
                "candidateProvider": row[f"provider{candidate}"],
                "candidateModel": row[f"model{candidate}"],
                "baselineProvider": row[f"provider{baseline}"],
                "baselineModel": row[f"model{baseline}"],
                "candidateMs": faster,
                "baselineMs": slower,
                "candidateTokens": candidate_tokens,
                "baselineTokens": baseline_tokens,
            }
        )
    return suggestions


def performance(db: Database, principal: Principal, grant: Grant, days: int) -> dict:
    principal.require(grant)
    if grant.command is not Command.READ_RUNTIME_PERFORMANCE:
        raise Forbidden()
    if days not in (7, 30, 90):
        raise ValueError("Unsupported performance window")
    project, branch = grant.project_id, grant.branch_id
    if project is None or branch is None:
        raise Forbidden()
    scope = {
        "author": str(principal.author_id),
        "project": str(grant.project_id),
        "branch": str(grant.branch_id),
        "since": (datetime.now(UTC) - timedelta(days=days)).isoformat(),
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
        rows = session.execute(
            text("""
            WITH attempts AS (
                SELECT n.run_id,n.node_id,n.attempt,n.state,n.tokens,
                    json_extract(n.policy,'$.decision') AS decision,
                    json_extract(n.output,'$.trace.input_tokens') AS input,
                    json_extract(n.output,'$.trace.output_tokens') AS output,
                    json_extract(n.output,'$.trace.provider') AS provider,
                    json_extract(n.output,'$.trace.model') AS model,
                    json_extract(n.output,'$.trace.elapsed_ms') AS elapsed,
                    json_extract(n.output,'$.quality.passed') AS passed,
                    json_extract(n.output,'$.quality.canonFindings') AS canon,
                    json_extract(n.output,'$.quality.findings') AS findings,
                    CASE WHEN n.node_id='style' AND n.state='Succeeded'
                         THEN json_array_length(n.output,'$.observations') END AS style,
                    CASE WHEN n.node_id='research' AND n.state='Succeeded'
                         THEN json_extract(n.output,'$.evidenceStatus') END AS evidence,
                    CASE WHEN n.node_id='research' AND n.state='Succeeded'
                         THEN json_array_length(n.output,'$.evidenceIssues') END AS evidenceIssues,
                    CASE WHEN n.node_id='style' AND n.state='Succeeded'
                         AND json_type(w.request,'$.requireNoStyleFindings')='true'
                         THEN CASE WHEN json_type(n.output,'$.observations')='array'
                             AND json_array_length(n.output,'$.observations')=0 THEN 1 ELSE 0 END END AS styleGate,
                    CASE WHEN n.node_id='research' AND n.state='Succeeded'
                         AND json_type(w.request,'$.requireVerifiedEvidence')='true'
                         THEN CASE WHEN json_extract(n.output,'$.evidenceStatus')='reviewed'
                             AND json_type(n.output,'$.evidenceIssues')='array'
                             AND json_array_length(n.output,'$.evidenceIssues')=0 THEN 1 ELSE 0 END END AS researchGate,
                    CASE WHEN n.node_id='context' AND n.state='Succeeded'
                         THEN json_array_length(n.output,'$.manifest.omitted') END AS omitted,
                    json_extract(w.request,'$.rateMicros') AS rate
                FROM workflow_runs w JOIN workflow_nodes n ON n.run_id=w.id
                WHERE w.author_id=:author AND w.project_id=:project AND w.branch_id=:branch
                    AND n.started_at>=:since
            )
            SELECT node_id AS step,provider,model,COUNT(*) AS attempts,
                SUM(state='Succeeded') AS succeeded,SUM(state='Failed') AS failed,
                SUM(state='Interrupted') AS interrupted,SUM(attempt>1) AS retried,
                SUM(decision='DENY') AS denied,SUM(decision='REQUIRE_APPROVAL') AS needsApproval,
                SUM(tokens) AS budgetTokens,SUM(input) AS inputTokens,SUM(output) AS outputTokens,
                SUM(CASE WHEN tokens>0 AND (input IS NULL OR output IS NULL) THEN 1 ELSE 0 END) AS unmeasured,
                SUM(CASE WHEN tokens>0 AND rate>0 THEN tokens ELSE 0 END) AS pricedTokens,
                SUM(CASE WHEN tokens>0 AND rate>0 THEN tokens*(rate/1000000.0) END) AS estimatedCostMicros,
                COUNT(passed) AS evaluated,SUM(passed=1) AS passed,
                SUM(canon) AS canonFindings,SUM(findings) AS findings,
                COUNT(elapsed) AS timedCalls,ROUND(AVG(elapsed)) AS meanModelMs,
                COUNT(style) AS styleReviews,SUM(style) AS styleObservations,
                COUNT(CASE WHEN evidence='reviewed' THEN 1 END) AS researchReviews,
                COUNT(CASE WHEN evidence='no_sources' THEN 1 END) AS researchWithoutSources,
                SUM(evidenceIssues) AS researchIssues,
                COUNT(styleGate) AS styleGateEvaluated,COALESCE(SUM(styleGate),0) AS styleGatePassed,
                COUNT(researchGate) AS researchGateEvaluated,COALESCE(SUM(researchGate),0) AS researchGatePassed,
                COUNT(omitted) AS compiledContexts,SUM(omitted) AS omittedSources
            FROM attempts GROUP BY node_id,provider,model ORDER BY node_id,attempts DESC,provider,model
        """),
            scope,
        ).mappings()
        direct = []
        if session.scalar(text("SELECT 1 FROM sqlite_master WHERE name='public_model_calls'")):
            direct = [
                dict(row)
                for row in session.execute(
                    text("""SELECT kind,provider,model,count(*) AS calls,
                sum(status='Succeeded') AS responses,sum(status='Failed') AS failures,
                sum(status='Pending') AS unsettled,sum(tokens) AS budgetTokens,
                sum(input_tokens) AS inputTokens,sum(output_tokens) AS outputTokens,
                sum(input_tokens IS NULL OR output_tokens IS NULL) AS unmeasured,
                round(avg(elapsed_ms)) AS meanModelMs
                FROM public_model_calls WHERE author_id=:author AND project_id=:project
                AND branch_id=:branch AND started_at>=:since
                GROUP BY kind,provider,model ORDER BY kind,provider,model"""),
                    scope,
                ).mappings()
            ]
        author_review = (
            session.execute(
                text("""
            SELECT
                (SELECT count(*) FROM workflow_actions a JOIN workflow_runs w ON w.id=a.run_id
                 WHERE w.author_id=:author AND w.project_id=:project AND w.branch_id=:branch
                   AND a.author_id=w.author_id AND a.action='accept' AND a.at>=:since) AS confirmed,
                (SELECT count(*) FROM workflow_runs w
                 WHERE w.author_id=:author AND w.project_id=:project AND w.branch_id=:branch
                   AND w.state='Reviewing') AS awaiting
        """),
                scope,
            )
            .mappings()
            .one()
        )
        comparisons = _continuity_comparisons(session, scope)
        return {
            "since": scope["since"],
            "rows": [dict(row) for row in rows],
            "directCalls": direct,
            "continuityComparisons": comparisons,
            "continuityRouteSuggestions": continuity_route_suggestions(comparisons),
            "authorReview": dict(author_review),
            "contextCache": context_cache.stats(principal.author_id, project, branch),
        }


def contexts(db: Database, principal: Principal, grant: Grant, before: UUID | None) -> dict:
    principal.require(grant)
    project, branch = grant.project_id, grant.branch_id
    if grant.command is not Command.READ_RUNTIME_PERFORMANCE or project is None or branch is None:
        raise Forbidden()
    scope = {"author": str(principal.author_id), "project": str(project), "branch": str(branch)}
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
        base = """FROM workflow_runs w JOIN workflow_nodes n ON n.run_id=w.id
            WHERE w.author_id=:author AND w.project_id=:project AND w.branch_id=:branch
            AND n.node_id='context' AND n.state='Succeeded'
            AND json_type(n.output,'$.manifest.byte_budget')='integer'"""
        cursor = None
        if before is not None:
            cursor = session.scalar(
                text(f"SELECT n.finished_at {base} AND w.id=:run"), {**scope, "run": str(before)}
            )
            if cursor is None:
                raise NotFound()
        rows = (
            session.execute(
                text(f"""SELECT w.id AS runId,w.chapter_id AS chapterId,
            w.chapter_version AS chapterVersion,n.finished_at AS compiledAt,
            (SELECT json_extract(d.payload,'$.title') FROM story_draft_revisions d
             WHERE (d.author_id,d.project_id,d.branch_id,d.id,d.version)=
                   (w.author_id,w.project_id,w.branch_id,w.chapter_id,w.chapter_version)) AS chapterTitle,
            json_extract(n.output,'$.manifest.byte_budget') AS byteBudget,
            json_extract(n.output,'$.manifest.bytes_used') AS bytesUsed,
            json_array_length(n.output,'$.components') AS included,
            json_array_length(n.output,'$.manifest.omitted') AS omitted,
            coalesce(json_array_length(n.output,'$.manifest.conflicts'),0) AS conflicts,
            json_extract(n.output,'$.manifest.viewpoint.withheld_facts') AS withheldFacts
            {base} AND (:at IS NULL OR (n.finished_at,w.id)<(:at,:run))
            ORDER BY n.finished_at DESC,w.id DESC LIMIT 21"""),
                {**scope, "at": cursor, "run": str(before) if before else None},
            )
            .mappings()
            .all()
        )
        return {
            "items": [dict(row) for row in rows[:20]],
            "next": rows[19].runId if len(rows) > 20 else None,
            "cache": context_cache.stats(principal.author_id, project, branch),
        }
