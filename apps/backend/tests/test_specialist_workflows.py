from json import dumps, loads
from pathlib import Path
from time import monotonic, sleep
from typing import Any
from uuid import uuid4

import pytest

from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.model_gateway import ModelGateway, ProviderOutput


def test_impact_workflow_resumes_and_archives_only_scoped_final_result(tmp_path: Path, monkeypatch):
    calls = []

    class Specialist:
        name = "fixture"
        model = "specialist"

        def generate(self, request):
            calls.append(self.model)
            return ProviderOutput(
                dumps(
                    {
                        "summary": "Review the trade route",
                        "analysis": "The route changes.",
                        "source_quote": "Harbor",
                        "caveats": [],
                    }
                ),
                80,
                30,
            )

    class Reviewer:
        name = "fixture"
        model = "reviewer"

        def generate(self, request):
            calls.append(self.model)
            data = loads(request.input_text)
            assert data["candidate"]["analysis"] == "The route changes."
            items = [
                {
                    "dimension": dimension,
                    "judgment": "supported",
                    "rationale": "Grounded in the draft.",
                    "quote": "The route changes.",
                }
                for dimension in data["rubric"]
            ]
            return ProviderOutput(dumps({"items": items}), 85, 35)

    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    monkeypatch.setattr(
        sessions,
        "selected_gateway",
        lambda _, review=False: ModelGateway(Reviewer() if review else Specialist()),
    )
    tokens = {
        name: sessions.issue(name, None, can_write=name == "main")[0] for name in ("main", "viewer")
    }

    def call(op, window="main", **request):
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": window,
                "credential": tokens[window],
                "request": {"op": op, **request},
            },
        )

    def data(op, **request):
        reply = call(op, **request)
        assert reply["ok"], reply
        return reply["data"]

    def wait_for(state):
        until = monotonic() + 8
        while monotonic() < until:
            detail = data("workflow.read", **run_scope)
            if detail["state"] in (state, "Failed") and sessions.workflows.owner is None:
                assert detail["state"] == state, detail["attempts"]
                return detail
            sleep(0.03)
        pytest.fail(f"Workflow did not settle in {state}: {detail}")

    try:
        project = data("project.create", name="Specialist stories", commandId=str(uuid4()))
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
        draft: dict[str, Any] = {
            "kind": "world_entity",
            "title": "Harbor",
            "notes": "A trade route runs through the harbor.",
            "order": None,
            "references": {},
        }
        record = data(
            "story.save", **scope, id=None, expected=0, commandId=str(uuid4()), draft=draft
        )
        graph = {
            "context": [],
            "specialist_generate": ["context"],
            "specialist_assess": ["context", "specialist_generate"],
        }
        pack_input = {
            **scope,
            "id": None,
            "expected": 0,
            "name": "Impact with review",
            "enabled": True,
        }
        invalid = call(
            "workflowPack.save",
            **pack_input,
            commandId=str(uuid4()),
            graph=graph | {"specialist_assess": []},
        )
        assert invalid["error"] == "INVALID_REQUEST"
        pack = data("workflowPack.save", **pack_input, commandId=str(uuid4()), graph=graph)
        definition = f"pack:{pack['id']}:1"
        assert any(item["id"] == definition for item in data("workflow.catalog", **scope))
        start = {
            **scope,
            "id": record["id"],
            "version": 1,
            "commandId": str(uuid4()),
            "brief": "Analyze impact",
            "tokens": 32768,
            "seconds": 30,
            "autonomy": "L1",
            "definition": definition,
            "specialist": {"role": "impact"},
            "initialDeniedCapabilities": ["assess_specialist"],
        }
        task = data("workflow.start", **start)
        run_scope = {**scope, "runId": task["id"]}
        paused = wait_for("Paused")
        assert paused["specialistRole"] == "impact"
        assert paused["attempts"][-1]["policy"]["restrictedBy"] == ["task"]
        assert paused["attempts"][0]["output"]["specialistContext"]["targetTitle"] == "Harbor"
        assert calls == ["specialist"]
        assert call("analysis.saveWorkflow", **run_scope)["error"] == "CONFLICT"

        data("workflow.scopedRestrictionsSave", **run_scope, level="task", expected=1, denied=[])
        data(
            "workflowPack.save",
            **(pack_input | {"id": pack["id"], "expected": 1, "enabled": False}),
            commandId=str(uuid4()),
            graph=graph,
        )
        assert (
            call("workflow.start", **(start | {"commandId": str(uuid4())}))["error"] == "CONFLICT"
        )
        data("workflow.control", **run_scope, action="resume", commandId=str(uuid4()))
        completed = wait_for("Completed")
        report = completed["attempts"][-1]["output"]["specialist"]
        assert report["evaluation"]["trace"]["model"] == "reviewer"
        assert completed["budgetTokensUsed"] == 230
        assert calls == ["specialist", "reviewer"]
        assert data("workflow.analysisList", **scope, after=None) == []

        second = data("project.create", name="Other story", commandId=str(uuid4()))
        other = {
            "projectId": str(second["project_id"]),
            "branchId": str(second["branch_id"]),
            "runId": task["id"],
        }
        fork = data(
            "branch.create",
            projectId=scope["projectId"],
            expected=1,
            name="Alternate",
            commandId=str(uuid4()),
        )
        assert call("analysis.saveWorkflow", "viewer", **run_scope)["error"] == "FORBIDDEN"
        assert call("analysis.saveWorkflow", **other)["error"] == "NOT_FOUND"
        assert (
            call("analysis.saveWorkflow", **(run_scope | {"branchId": str(fork["branch_id"])}))[
                "error"
            ]
            == "NOT_FOUND"
        )
        newer = data(
            "story.save",
            **scope,
            id=record["id"],
            expected=1,
            commandId=str(uuid4()),
            draft=draft | {"title": "New harbor"},
        )
        assert newer["version"] == 2
        saved = data("analysis.saveWorkflow", **run_scope)
        assert saved["report"] == report
        assert saved["report"]["targetVersion"] == 1
        assert data("analysis.saveWorkflow", **run_scope) == saved
        assert data("analysis.read", **scope, id=task["id"]) == saved
        assert [item["id"] for item in data("analysis.list", **scope, after=None)] == [task["id"]]

        local_only = start | {
            "commandId": str(uuid4()),
            "version": 2,
            "definition": "story.specialist_evaluated.v1",
            "specialist": {"role": "impact", "localStoryContext": True},
        }
        restricted = data("workflow.start", **local_only)
        assert restricted["waitReason"] == "MODEL_LOCAL_CONTEXT_REQUIRED"
        assert restricted["state"] == "Queued"
        assert data("workflow.read", **scope, runId=restricted["id"])["attempts"] == []
        assert calls == ["specialist", "reviewer"]
    finally:
        sessions.close()
