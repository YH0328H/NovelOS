from contextlib import closing
from json import dumps, loads
from pathlib import Path
from sqlite3 import connect
from threading import Event
from time import monotonic, sleep
from typing import Any
from uuid import uuid4

from novelos_api import desktop_workspace
from novelos_api.core.local_paths import native_path
from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.model_gateway import GenerationRequest, ModelGateway, ProviderOutput
from novelos_api.project_domain.recovery import DATABASE, backup, restore
from novelos_api.workspace_selection import generation_path


def test_specialist_evidence_and_preview_boundaries(tmp_path: Path, monkeypatch) -> None:
    quotes = iter(("Tide tables", "Fabricated evidence", "Tide tables", "Tide tables"))
    instructions = []
    inputs = []
    reviews = []
    started, release = Event(), Event()
    custom_started, custom_release = Event(), Event()
    connection_started, connection_release = Event(), Event()
    policy_started, policy_release = Event(), Event()

    class Provider:
        name = "fixture"
        model = "test-only"

        def generate(self, request: GenerationRequest) -> ProviderOutput:
            instructions.append(request.instruction)
            data = loads(request.input_text)
            if "rubric" in data:
                reviews.append(data)
                quote = "The route changes downstream." if len(reviews) == 1 else "Invented quote"
                return ProviderOutput(
                    dumps(
                        {
                            "items": [
                                {
                                    "dimension": dimension,
                                    "judgment": "concern",
                                    "rationale": "Check the trade model.",
                                    "quote": quote,
                                }
                                for dimension in data["rubric"]
                            ]
                        }
                    ),
                    12,
                    34,
                )
            inputs.append(data)
            if data["goal"] == "Revoke before review":
                custom_started.set()
                assert custom_release.wait(5)
            if data["goal"] == "Change connection before review":
                connection_started.set()
                assert connection_release.wait(5)
                return ProviderOutput(
                    dumps(
                        {
                            "summary": "Affected trade routes",
                            "analysis": "The route changes downstream.",
                            "source_quote": "Harbor",
                            "caveats": [],
                        }
                    ),
                    10,
                    20,
                )
            if data["goal"] == "Restrict while generating":
                policy_started.set()
                assert policy_release.wait(5)
                return ProviderOutput(
                    dumps(
                        {
                            "summary": "Affected trade routes",
                            "analysis": "Do not publish",
                            "source_quote": "Harbor",
                            "caveats": [],
                        }
                    ),
                    10,
                    20,
                )
            if data["goal"] == "Cancel this task":
                started.set()
                assert release.wait(5)
                return ProviderOutput(
                    dumps(
                        {
                            "summary": "Cancelled result",
                            "analysis": "Do not publish",
                            "source_quote": "Harbor",
                            "caveats": [],
                        }
                    ),
                    1,
                    1,
                )
            props = request.schema["properties"]
            assert isinstance(props, dict)
            assert "analysis" in props
            assert "proposal" not in props
            return ProviderOutput(
                dumps(
                    {
                        "summary": "Affected trade routes",
                        "analysis": "The route changes downstream.",
                        "source_quote": "Harbor",
                        "caveats": ["Seasonal routes are unknown."],
                        "research_citations": [{"index": 0, "quote": next(quotes)}],
                    }
                ),
                10,
                20,
            )

    monkeypatch.setattr(desktop_workspace, "_configured_gateway", lambda: ModelGateway(Provider()))
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    tokens = {
        name: sessions.issue(name, None, can_write=name != "viewer")[0]
        for name in ("main", "second", "viewer")
    }

    def rpc(op: str, window: Any = "main", **payload: Any) -> Any:
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": window,
                "credential": tokens[window],
                "request": {"op": op, **payload},
            },
        )

    def project(name: str):
        data = rpc("project.create", name=name, commandId=str(uuid4()))["data"]
        return {"projectId": str(data["project_id"]), "branchId": str(data["branch_id"])}

    try:
        scope = project("First")
        other = project("Second")
        fork = rpc(
            "branch.create",
            projectId=scope["projectId"],
            expected=1,
            name="Fork",
            commandId=str(uuid4()),
        )["data"]
        fork_scope = {**scope, "branchId": str(fork["branch_id"])}

        def source(where, excerpt, *, verified=True):
            note = rpc(
                "research.save",
                **where,
                id=None,
                expected=0,
                commandId=str(uuid4()),
                note={
                    "title": "Harbor records",
                    "source": "Archive",
                    "creator": "",
                    "url": "",
                    "published": "",
                    "accessed": "",
                    "excerpt": excerpt,
                },
            )["data"]
            if not verified:
                return note
            return rpc(
                "research.assess",
                **where,
                id=note["id"],
                expected=1,
                commandId=str(uuid4()),
                assessment={"status": "Verified", "confidence": 85, "rationale": "Checked"},
            )["data"]

        reference = source(scope, "Tide tables describe the route.")
        unverified = source(scope, "Unverified material", verified=False)
        source(scope, "Harbor route outside the selected knowledge pack")
        fork_reference = source(fork_scope, "Other branch material")
        source(other, "Other project material")
        pack = rpc(
            "knowledge.save",
            **scope,
            id=None,
            expected=0,
            name="Pilotage",
            enabled=True,
            members=[{"id": reference["id"], "version": 2}],
            commandId=str(uuid4()),
        )["data"]
        empty_pack = rpc(
            "knowledge.save",
            **scope,
            id=None,
            expected=0,
            name="Unverified pack",
            enabled=True,
            members=[{"id": unverified["id"], "version": 1}],
            commandId=str(uuid4()),
        )["data"]
        pack_ref = {key: pack[key] for key in ("id", "version")}
        fork_pack = rpc(
            "knowledge.save",
            **fork_scope,
            id=None,
            expected=0,
            name="Fork pack",
            enabled=True,
            members=[{"id": fork_reference["id"], "version": 2}],
            commandId=str(uuid4()),
        )["data"]
        draft: dict[str, Any] = {
            "kind": "world_entity",
            "title": "Harbor",
            "notes": "Trade",
            "order": None,
            "references": {},
        }
        record = rpc(
            "story.save", **scope, id=None, expected=0, draft=draft, commandId=str(uuid4())
        )["data"]
        target = {**scope, "id": record["id"], "version": 1, "role": "impact"}
        start = {**target, "brief": "Evaluate route changes"}
        assert rpc("agent.previewStart", "viewer", **start)["error"] == "FORBIDDEN"
        assert rpc("agent.previewStart", **(start | other))["error"] == "NOT_FOUND"
        assert (
            rpc("agent.previewStart", **(start | {"role": "character"}))["error"]
            == "INVALID_REQUEST"
        )

        def begin(**options):
            return {
                **target,
                "jobId": str(rpc("agent.previewStart", **start, **options)["data"]["jobId"]),
            }

        def poll(args):
            until = monotonic() + 3
            while monotonic() < until:
                response = rpc("agent.previewPoll", **args)
                if not response["ok"] or response["data"]["status"] == "ready":
                    return response
                sleep(0.01)
            raise AssertionError("Specialist did not finish")

        assert rpc("agent.previewStart", **start, evaluate="true")["error"] == "INVALID_REQUEST"
        assert (
            rpc("agent.previewStart", **start, knowledgePack={**pack_ref, "version": 2})["error"]
            == "CONFLICT"
        )
        assert (
            rpc("agent.previewStart", **start, knowledgePack={"id": fork_pack["id"], "version": 1})[
                "error"
            ]
            == "NOT_FOUND"
        )
        assert (
            rpc(
                "agent.previewStart", **start, knowledgePack={"id": empty_pack["id"], "version": 1}
            )["error"]
            == "KNOWLEDGE_PACK_NO_VERIFIED_SOURCES"
        )
        assert not inputs
        job = begin(evaluate=True, knowledgePack=pack_ref)
        assert rpc("agent.previewPoll", "second", **job)["error"] == "NOT_FOUND"
        result = poll(job)["data"]["preview"]
        assert result["analysis"] == "The route changes downstream."
        assert result["source_quote"] == "Harbor"
        assert result["knowledgePack"] == {**pack_ref, "name": "Pilotage"}
        evaluation = result["evaluation"]
        assert evaluation["status"] == "reviewed"
        assert [item["dimension"] for item in evaluation["items"]] == [
            "intent",
            "evidence",
            "downstream",
            "uncertainty",
        ]
        assert evaluation["trace"]["id"] != result["trace"]["id"]
        assert reviews[0]["candidate"]["analysis"] == result["analysis"]
        assert "trace" not in reviews[0]["candidate"]
        assert len(reviews[0]["research"]) == 1
        monitored = rpc("runtime.previewRuns", **scope)["data"][0]
        assert monitored["metrics"]["input_tokens"] == 10
        assert monitored["reviewMetrics"]["input_tokens"] == 12
        assert rpc("runtime.previewRuns", "second", **scope)["data"] == []
        assert len(inputs[0]["research"]) == 1
        assert inputs[0]["research"][0]["excerpt"] == reference["excerpt"]
        assert result["researchCitations"] == [
            {
                "id": reference["id"],
                "version": 2,
                "title": "Harbor records",
                "source": "Archive",
                "confidence": 85,
                "pack_id": pack["id"],
                "pack_version": 1,
                "quote": "Tide tables",
            }
        ]
        assert result["researchSources"] == [
            {key: value for key, value in result["researchCitations"][0].items() if key != "quote"}
        ]
        assert "proposal" not in result
        save = {key: value for key, value in job.items() if key != "role"}
        assert rpc("analysis.list", **scope, after=None)["data"] == []
        assert rpc("analysis.save", "viewer", **save)["error"] == "FORBIDDEN"
        assert rpc("analysis.save", "second", **save)["error"] == "NOT_FOUND"
        assert rpc("analysis.save", **(save | other))["error"] == "NOT_FOUND"
        saved = rpc("analysis.save", **save)["data"]
        assert saved["report"] == loads(dumps(result, default=str))
        assert rpc("analysis.save", **save)["data"] == saved
        assert rpc("analysis.read", "viewer", **scope, id=saved["id"])["data"] == saved
        assert rpc("analysis.read", **other, id=saved["id"])["error"] == "NOT_FOUND"
        assert rpc("analysis.list", **scope, after=None)["data"][0]["targetVersion"] == 1
        invalid = begin()
        assert not poll(invalid)["ok"]
        tasks = rpc("runtime.previewHistory", "viewer", **scope, before=None)["data"]
        assert [(row["id"], row["status"]) for row in tasks["items"]] == [
            (invalid["jobId"], "failed"),
            (job["jobId"], "succeeded"),
        ]
        assert all(row["finishedAt"] is not None for row in tasks["items"])
        generated = rpc("runtime.modelCalls", **scope, before=None, previewId=job["jobId"])["data"][
            "items"
        ]
        assert sorted(item["inputTokens"] for item in generated) == [10, 12]
        invalid_calls = rpc("runtime.modelCalls", **scope, before=None, previewId=invalid["jobId"])[
            "data"
        ]["items"]
        assert [item["status"] for item in invalid_calls] == ["Succeeded"]
        for outside in (fork_scope, other):
            assert rpc("runtime.previewHistory", **outside, before=None)["data"] == {
                "items": [],
                "next": None,
            }
            assert (
                rpc("runtime.previewHistory", **outside, before=job["jobId"])["error"]
                == "NOT_FOUND"
            )
            assert (
                rpc("runtime.modelCalls", **outside, before=None, previewId=job["jobId"])["error"]
                == "NOT_FOUND"
            )
        assert (
            rpc(
                "runtime.modelCalls", **scope, before=generated[0]["id"], previewId=invalid["jobId"]
            )["error"]
            == "NOT_FOUND"
        )
        assert rpc("story.head", **scope, id=record["id"])["data"] == record
        assert rpc("proposal.list", **scope)["data"] == []

        create = {
            **scope,
            "id": None,
            "expected": 0,
            "commandId": str(uuid4()),
            "name": "Trade lens",
            "role": "impact",
            "enabled": True,
            "instruction": "Focus on seasonal trade.",
        }
        assert rpc("agent.definitionSave", "viewer", **create)["error"] == "FORBIDDEN"
        agent = rpc("agent.definitionSave", **create)["data"]
        assert rpc("agent.definitionSave", **create)["data"] == agent
        assert rpc("agent.definitionList", "viewer", **scope, after=None)["data"] == [agent]
        assert rpc("skill.list", **scope, after=None)["data"] == []
        ref = {"id": agent["id"], "version": 1}
        assert rpc("agent.definitionRead", **other, **ref)["error"] == "NOT_FOUND"
        assert (
            rpc("agent.previewStart", **(start | {"role": "world", "agent": ref}))["error"]
            == "INVALID_REQUEST"
        )
        skill_request = {
            "id": None,
            "expected": 0,
            "name": "Causal chain",
            "enabled": True,
            "instruction": "Separate first-order and downstream effects.",
        }
        foreign_skill = rpc("skill.save", **fork_scope, **skill_request, commandId=str(uuid4()))[
            "data"
        ]
        foreign_ref = {key: foreign_skill[key] for key in ("id", "version")}
        assert rpc("agent.previewStart", **start, skill=foreign_ref)["error"] == "NOT_FOUND"
        skill = rpc("skill.save", **scope, **skill_request, commandId=str(uuid4()))["data"]
        skill_ref = {key: skill[key] for key in ("id", "version")}
        assert (
            rpc("agent.previewStart", **(start | {"role": "memory"}), skill=skill_ref)["error"]
            == "INVALID_REQUEST"
        )
        custom_job = rpc(
            "agent.previewStart",
            **(start | {"brief": "Revoke before review"}),
            agent=ref,
            skill=skill_ref,
            evaluate=True,
        )["data"]["jobId"]
        assert custom_started.wait(3)
        disabled = rpc(
            "skill.save",
            **scope,
            **(skill_request | {"id": skill["id"], "expected": 1, "enabled": False}),
            commandId=str(uuid4()),
        )["data"]
        revised = rpc(
            "agent.definitionSave",
            **(
                create
                | {
                    "id": agent["id"],
                    "expected": 1,
                    "commandId": str(uuid4()),
                    "instruction": "Focus on downstream cargo.",
                    "enabled": False,
                }
            ),
        )["data"]
        assert revised["version"] == 2 and not revised["enabled"]
        custom_release.set()
        assert rpc("agent.previewPoll", **target, jobId=str(custom_job))["error"] == "NOT_FOUND"
        custom = poll({**target, "jobId": str(custom_job), "agent": ref})["data"]["preview"]
        assert custom["definition"] == {**ref, "name": "Trade lens"}
        assert custom["skill"] == {**skill_ref, "name": "Causal chain"}
        assert custom["analysis"] == result["analysis"]
        assert custom["evaluation"] == {
            "status": "unavailable",
            "reason": "AGENT_DEFINITION_CHANGED",
        }
        linked = rpc("runtime.modelCalls", **scope, before=None, previewId=str(custom_job))["data"][
            "items"
        ]
        assert len(linked) == 1 and linked[0]["status"] == "Succeeded"
        assert inputs[-1]["writing_skill"] == custom["skill"] | {
            "instruction": skill_request["instruction"]
        }
        assert "Focus on seasonal trade." in instructions[-1]
        custom_save = {**save, "jobId": str(custom_job), "agent": ref}
        archived = rpc("analysis.save", **custom_save)["data"]
        assert archived["report"]["definition"] == custom["definition"]
        assert archived["report"]["skill"] == custom["skill"]
        assert rpc("analysis.save", **custom_save)["data"] == archived
        assert rpc("agent.previewStart", **start, agent=ref)["error"] == "CONFLICT"
        assert (
            rpc("agent.previewStart", **start, agent={**ref, "version": 2})["error"] == "CONFLICT"
        )
        assert rpc("agent.previewStart", **start, skill=skill_ref)["error"] == "CONFLICT"
        assert (
            rpc("agent.previewStart", **start, skill=skill_ref | {"version": disabled["version"]})[
                "error"
            ]
            == "CONFLICT"
        )

        cancelled_job = str(
            rpc("agent.previewStart", **(start | {"brief": "Cancel this task"}), evaluate=True)[
                "data"
            ]["jobId"]
        )
        assert started.wait(3)
        assert (
            rpc("runtime.previewHistory", **scope, before=None)["data"]["items"][0]["status"]
            == "running"
        )
        cancel = {**scope, "jobId": cancelled_job}
        assert rpc("runtime.cancelPreview", "viewer", **cancel)["error"] == "FORBIDDEN"
        assert rpc("runtime.cancelPreview", "second", **cancel)["error"] == "NOT_FOUND"
        assert rpc("runtime.cancelPreview", **(cancel | fork_scope))["error"] == "NOT_FOUND"
        assert rpc("runtime.cancelPreview", **cancel)["data"]["status"] == "cancelling"
        assert (
            rpc("runtime.previewHistory", **scope, before=None)["data"]["items"][0]["status"]
            == "cancelling"
        )
        assert (
            rpc("agent.previewPoll", **target, jobId=cancelled_job)["error"]
            == "MODEL_PREVIEW_CANCELLED"
        )
        assert (
            rpc("analysis.save", **(save | {"jobId": cancelled_job}))["error"]
            == "MODEL_PREVIEW_CANCELLED"
        )
        assert rpc("agent.previewStart", **start)["error"] == "MODEL_BUSY"
        release.set()
        until = monotonic() + 3
        while monotonic() < until:
            runs = rpc("runtime.previewRuns", **scope)["data"]
            if runs[0]["status"] == "cancelled":
                break
            sleep(0.01)
        assert str(runs[0]["id"]) == cancelled_job and runs[0]["status"] == "cancelled"
        cancelled = rpc("runtime.previewHistory", **scope, before=None)["data"]["items"][0]
        assert (
            cancelled["id"] == cancelled_job
            and cancelled["status"] == "cancelled"
            and cancelled["finishedAt"]
        )
        assert len(reviews) == 1
        assert (
            rpc("agent.previewPoll", **target, jobId=cancelled_job)["error"]
            == "MODEL_PREVIEW_CANCELLED"
        )
        assert rpc("analysis.read", **scope, id=cancelled_job)["error"] == "NOT_FOUND"

        stale = begin()
        assert rpc(
            "research.assess",
            **scope,
            id=reference["id"],
            expected=2,
            commandId=str(uuid4()),
            assessment={"status": "Verified", "confidence": 90, "rationale": "Updated review"},
        )["ok"]
        assert (
            rpc("agent.previewStart", **start, knowledgePack=pack_ref)["error"]
            == "KNOWLEDGE_PACK_NO_VERIFIED_SOURCES"
        )
        assert rpc(
            "story.save",
            **scope,
            id=record["id"],
            expected=1,
            draft=draft | {"notes": "Updated trade"},
            commandId=str(uuid4()),
        )["ok"]
        assert rpc("agent.previewPoll", **stale)["error"] == "CONFLICT"
        assert rpc("analysis.read", **scope, id=saved["id"])["data"] == saved
        direct = rpc("runtime.performance", **scope, days=7)["data"]["directCalls"]
        assert {row["kind"] for row in direct} == {"agent:impact"}
        assert rpc("runtime.performance", **fork_scope, days=7)["data"]["directCalls"] == []
        assert rpc("runtime.performance", **other, days=7)["data"]["directCalls"] == []
        profile = sessions.profile
        source_dir = generation_path(profile.root, profile.author, None)
        current = rpc("runtime.modelCalls", "viewer", **scope, before=None)["data"]
        assert current["items"] and current["next"] is None
        assert all(row["kind"] == "agent:impact" for row in current["items"])
        assert any(
            row["model"] == "test-only" and row["status"] == "Succeeded" for row in current["items"]
        )
        history_ids = sorted(str(uuid4()) for _ in range(52))
        interrupted_id = str(uuid4())
        with closing(connect(native_path(source_dir / DATABASE))) as db, db:
            db.execute(
                """INSERT INTO public_preview_runs
                (id,author_id,project_id,branch_id,kind,target_id,target_version,started_at,status)
                VALUES (?,?,?,?,'agent:impact',?,1,'2024-01-01T00:00:00+00:00','running')""",
                (
                    interrupted_id,
                    str(profile.author),
                    scope["projectId"],
                    scope["branchId"],
                    str(record["id"]),
                ),
            )
            db.executemany(
                """INSERT INTO public_model_calls
                (id, author_id, project_id, branch_id, kind, started_at, status, tokens)
                VALUES (?, ?, ?, ?, 'agent:impact', '2024-01-01T00:00:00+00:00', ?, 0)""",
                [
                    (
                        id_,
                        str(profile.author),
                        scope["projectId"],
                        scope["branchId"],
                        "Pending" if i == 0 else "Failed",
                    )
                    for i, id_ in enumerate(history_ids)
                ],
            )
        first = rpc("runtime.modelCalls", **scope, before=None)["data"]
        assert len(first["items"]) == 50 and first["next"] == first["items"][-1]["id"]
        second = rpc("runtime.modelCalls", **scope, before=first["next"])["data"]
        assert second["next"] is None
        assert [row["id"] for row in first["items"] + second["items"]] == [
            *(row["id"] for row in current["items"]),
            *reversed(history_ids),
        ]
        assert [row["status"] for row in second["items"][-2:]] == ["Failed", "Unconfirmed"]
        assert second["items"][-1]["model"] is None
        for outside in (fork_scope, other):
            assert rpc("runtime.modelCalls", **outside, before=None)["data"] == {
                "items": [],
                "next": None,
            }
            assert (
                rpc("runtime.modelCalls", **outside, before=first["next"])["error"] == "NOT_FOUND"
            )
        repository = tmp_path.resolve() / "backups"
        repository.mkdir()
        policy_target = {**scope, "id": agent["id"]}
        settings = {"expected": 0, "blockGeneration": False, "blockReview": True}
        assert (
            rpc("agent.policySave", "viewer", **policy_target, **settings)["error"] == "FORBIDDEN"
        )
        assert rpc("agent.policyRead", **(policy_target | fork_scope))["error"] == "NOT_FOUND"
        policy = rpc("agent.policySave", **policy_target, **settings)["data"]
        assert policy == {
            "version": 1,
            "blockGeneration": False,
            "blockReview": True,
            "inherited": [],
        }
        snapshot = backup(source_dir, repository)
        candidate_id = uuid4()
        candidate = generation_path(profile.root, profile.author, candidate_id)
        candidate.parent.mkdir(parents=True, exist_ok=True)
        restore(repository, snapshot.id, candidate)
        recovered = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": tokens["main"],
                "request": {"op": "analysis.read", **scope, "id": saved["id"]},
            },
            candidate_id,
        )
        assert recovered["data"] == saved
        recovered_skill_analysis = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": tokens["main"],
                "request": {"op": "analysis.read", **scope, "id": archived["id"]},
            },
            candidate_id,
        )
        assert recovered_skill_analysis["data"] == archived
        recovered_usage = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": tokens["main"],
                "request": {"op": "runtime.performance", **scope, "days": 7},
            },
            candidate_id,
        )
        recovered_usage_data = recovered_usage["data"]
        assert isinstance(recovered_usage_data, dict)
        assert recovered_usage_data["directCalls"] == direct
        recovered_history = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": tokens["main"],
                "request": {"op": "runtime.modelCalls", **scope, "before": first["next"]},
            },
            candidate_id,
        )
        assert recovered_history["data"] == second
        interruption_data: Any = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": tokens["main"],
                "request": {"op": "runtime.previewHistory", **scope, "before": None},
            },
            candidate_id,
        )["data"]
        expected_interruption = interruption_data["items"][-1]
        assert expected_interruption["id"] == interrupted_id
        assert (
            expected_interruption["status"] == "interrupted"
            and expected_interruption["finishedAt"] is None
        )
        recovered_definition = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": tokens["main"],
                "request": {"op": "agent.definitionRead", **scope, **ref},
            },
            candidate_id,
        )
        assert recovered_definition["data"] == agent
        recovered_policy = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": tokens["main"],
                "request": {"op": "agent.policyRead", **policy_target},
            },
            candidate_id,
        )
        assert recovered_policy["data"] == policy
        reopened = DesktopSessions(Profile(profile.root))
        try:
            credential, _ = reopened.issue("main", None, can_write=False)
            request = {"op": "workspace", "window": "main", "credential": credential}
            assert (
                _request(
                    reopened,
                    request
                    | {
                        "request": {"op": "runtime.previewRuns", **scope},
                    },
                )["data"]
                == []
            )
            assert (
                _request(
                    reopened,
                    request
                    | {
                        "request": {"op": "runtime.modelCalls", **scope, "before": None},
                    },
                )["data"]
                == first
            )
            reopened_history: Any = _request(
                reopened,
                request
                | {
                    "request": {"op": "runtime.previewHistory", **scope, "before": None},
                },
            )["data"]
            assert reopened_history["items"][-1] == expected_interruption
        finally:
            reopened.close()
        capability_ids = {
            item["id"] for item in rpc("runtime.capabilities", "viewer", **scope)["data"]
        }
        assert {
            "agent:world",
            "agent:character",
            "agent:story",
            "agent:impact",
            "agent:memory",
        } <= capability_ids
        assert "advisor" not in capability_ids
        tokens_before = rpc("budget.global.read")["data"]["usedToday"]
        calls_before = len(inputs), len(reviews)
        assert rpc(
            "workflow.restrictionsSave",
            **scope,
            level="project",
            expected=0,
            denied=["agent:impact"],
        )["ok"]
        assert rpc("workflow.restrictionsSave", **scope, level="branch", expected=0, denied=[])[
            "ok"
        ]
        assert rpc("agent.policyRead", **policy_target)["data"] == policy | {
            "inherited": ["project"]
        }
        updated_start = start | {"version": 2}
        denied = rpc("agent.previewStart", **updated_start, evaluate=True)
        assert denied["ok"], denied
        assert (
            poll(target | {"version": 2, "jobId": str(denied["data"]["jobId"])})["error"]
            == "WORKFLOW_CAPABILITY_RESTRICTED"
        )
        assert (len(inputs), len(reviews)) == calls_before
        assert rpc("budget.global.read")["data"]["usedToday"] == tokens_before
        assert rpc("runtime.modelCalls", **scope, before=None)["data"] == first
        assert rpc("workflow.restrictionsSave", **scope, level="project", expected=1, denied=[])[
            "ok"
        ]
        switching = rpc(
            "agent.previewStart",
            **(updated_start | {"brief": "Change connection before review"}),
            evaluate=True,
        )
        assert switching["ok"], switching
        assert connection_started.wait(3)
        assert rpc(
            "model.set",
            baseUrl="http://127.0.0.1:12345/v1",
            key="test-only",
            model="changed-model",
            allowWork=True,
        )["ok"]
        connection_release.set()
        job_id = str(switching["data"]["jobId"])
        preview = poll(target | {"version": 2, "jobId": job_id})["data"]["preview"]
        assert preview["analysis"] == "The route changes downstream."
        assert preview["evaluation"] == {
            "status": "unavailable",
            "reason": "MODEL_AUTHORIZATION_CHANGED",
        }
        assert (len(inputs), len(reviews)) == (calls_before[0] + 1, calls_before[1])
        assert rpc("budget.global.read")["data"]["usedToday"] == tokens_before + 30
        linked_after_switch = rpc("runtime.modelCalls", **scope, before=None, previewId=job_id)[
            "data"
        ]["items"]
        assert len(linked_after_switch) == 1 and linked_after_switch[0]["status"] == "Succeeded"

        assert rpc("agent.policySave", **policy_target, **settings)["data"] == policy
        assert (
            rpc("agent.policySave", **policy_target, **(settings | {"blockGeneration": True}))[
                "error"
            ]
            == "CONFLICT"
        )
        reenabled = rpc(
            "agent.definitionSave",
            **(
                create
                | {
                    "id": agent["id"],
                    "expected": 2,
                    "commandId": str(uuid4()),
                }
            ),
        )["data"]
        assert rpc("agent.policyRead", **policy_target)["data"] == policy
        current_ref = {**ref, "version": reenabled["version"]}
        assert rpc("model.clear")["ok"]
        result = rpc(
            "agent.previewStart",
            **(updated_start | {"brief": "Change connection before review"}),
            agent=current_ref,
            evaluate=True,
        )
        job_args = {
            **target,
            "version": 2,
            "jobId": str(result["data"]["jobId"]),
            "agent": current_ref,
        }
        response = poll(job_args)
        assert response["ok"], response
        restricted = response["data"]["preview"]
        assert restricted["analysis"] == preview["analysis"]
        assert restricted["evaluation"] == {
            "status": "unavailable",
            "reason": "WORKFLOW_CAPABILITY_RESTRICTED",
        }
        assert rpc(
            "workflow.restrictionsSave",
            **scope,
            level="project",
            expected=2,
            denied=["agent:impact"],
        )["ok"]
        result = rpc("agent.previewStart", **updated_start, agent=current_ref)
        assert (
            poll(job_args | {"jobId": str(result["data"]["jobId"])})["error"]
            == "WORKFLOW_CAPABILITY_RESTRICTED"
        )
        assert rpc("workflow.restrictionsSave", **scope, level="project", expected=3, denied=[])[
            "ok"
        ]
        usage_before_revoke = rpc("budget.global.read")["data"]["usedToday"]
        in_flight = rpc(
            "agent.previewStart",
            **(updated_start | {"brief": "Restrict while generating"}),
            agent=current_ref,
        )["data"]["jobId"]
        assert policy_started.wait(3)
        assert rpc(
            "agent.policySave", **policy_target, expected=1, blockGeneration=True, blockReview=False
        )["ok"]
        policy_release.set()
        revoked = job_args | {"jobId": str(in_flight)}
        assert poll(revoked)["error"] == "WORKFLOW_CAPABILITY_RESTRICTED"
        assert rpc("budget.global.read")["data"]["usedToday"] == usage_before_revoke + 30
        assert not rpc(
            "analysis.save", **{key: value for key, value in revoked.items() if key != "role"}
        )["ok"]
        result = rpc("agent.previewStart", **updated_start, agent=current_ref)
        assert (
            poll(job_args | {"jobId": str(result["data"]["jobId"])})["error"]
            == "WORKFLOW_CAPABILITY_RESTRICTED"
        )
    finally:
        policy_release.set()
        connection_release.set()
        custom_release.set()
        release.set()
        sessions.close()
