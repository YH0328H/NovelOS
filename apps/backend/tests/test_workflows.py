from contextlib import closing
from dataclasses import replace
from json import dumps, loads
from pathlib import Path
from sqlite3 import connect
from threading import Event
from time import monotonic, sleep
from typing import Any
from uuid import UUID, uuid4

import pytest

from novelos_api import desktop_identity
from novelos_api.command_overview import continuity_route_suggestions
from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.model_gateway import (
    GenerationRequest,
    ModelError,
    ModelGateway,
    ModelRateLimited,
    ProviderOutput,
)
from novelos_api.project_domain.recovery import DATABASE, restore
from novelos_api.research_evidence_tool import ResearchEvidenceTool
from novelos_api.workflow_plan import CHAPTER_PLAN, task_policy
from novelos_api.workflows import WorkflowExecutor, WorkflowStore


def test_local_citation_tool_resolves_repeated_quotes_against_selected_sources_only():
    tool = ResearchEvidenceTool(
        {
            "manifest": {},
            "components": [
                {"authority": "draft", "content": {"excerpt": "Not verified"}},
                {
                    "authority": "verified_research",
                    "source_version": 2,
                    "content": {"excerpt": "The harbor closes."},
                },
            ],
        },
        "\U0001f30a\r\nHarbor. Harbor.",
    )
    claim = {
        "source": 0,
        "draft_quote": "Harbor",
        "evidence_quote": "closes",
        "detail": "Discrepancy",
    }
    issues, receipt = tool.locate([claim, claim])
    assert issues[0]["locations"] == {
        "draft": {"start": 4, "end": 10, "occurrences": 2},
        "evidence": {"start": 11, "end": 17, "occurrences": 1},
    }
    assert issues[0]["source"] == {"authority": "verified_research", "source_version": 2}
    assert (receipt["sourceCount"], receipt["checkedClaims"], receipt["matchedClaims"]) == (1, 2, 1)
    with pytest.raises(ValueError):
        tool.locate([claim | {"evidence_quote": "Not verified"}])


def test_task_policy_requires_the_registered_agent_and_capability():
    context, write, _, review = CHAPTER_PLAN
    assert task_policy(context, CHAPTER_PLAN)[0] == "ALLOW"
    assert task_policy(review, CHAPTER_PLAN)[0] == "REQUIRE_APPROVAL"
    for modified in (replace(write, agent="Author"), replace(write, capability="apply_canon")):
        assert task_policy(modified, (modified,))[0] == "DENY"


def test_scheduler_orders_waiting_work_by_priority_then_arrival():
    executor = WorkflowExecutor()
    busy, finished = Event(), Event()
    busy.set()
    order: list[str] = []

    def launch(label: str) -> None:
        order.append(label)
        if len(order) == 4:
            finished.set()

    for label, priority in (
        ("low", "low"),
        ("first", "high"),
        ("normal", "normal"),
        ("second", "high"),
    ):

        def _run(target: str = label) -> None:
            launch(target)

        assert not executor.schedule(
            ("workspace", label),
            _run,
            lambda: True,
            busy.is_set,
            priority=priority,
        )
    assert order == []
    assert executor.has_pending
    assert executor.dispatch_snapshot("workspace") == (None, {"low", "first", "normal", "second"})
    assert executor.dispatch_snapshot("other") == (None, set())
    busy.clear()
    assert finished.wait(3)
    assert order == ["first", "second", "normal", "low"]
    assert not executor.has_pending
    assert executor.dispatch_snapshot("workspace") == (None, set())


@pytest.mark.parametrize("slots", [1, 3])
def test_parallel_branches_respect_capacity_and_drain_queue(tmp_path: Path, monkeypatch, slots):
    release = Event()

    class Provider:
        name = "fixture"
        model = "parallel-test"

        def generate(self, request):
            assert release.wait(15)
            body = '{"findings":[]}' if "findings" in request.schema["properties"] else '{"text":"Draft"}'
            return ProviderOutput(body, 35, 15)

    monkeypatch.setattr(desktop_identity, "_configured_gateway", lambda: ModelGateway(Provider()))
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    if slots == 1:
        sessions.workflows = WorkflowExecutor(max_concurrent=1)
    token, _ = sessions.issue("main", None)

    def call(op, **fields):
        return _request(sessions, {"op": "workspace", "window": "main", "credential": token,
                                   "request": {"op": op, **fields}})

    try:
        project = call("project.create", name="Parallel", commandId=str(uuid4()))["data"]
        project_id = str(project["project_id"])
        runs = []
        for index in range(slots + 1):
            branch = project if index == 0 else call("branch.create", projectId=project_id,
                expected=1, commandId=str(uuid4()), name=f"Fork {index}")["data"]
            scope = {"projectId": project_id, "branchId": str(branch["branch_id"])}
            chapter = call("story.save", **scope, id=None, expected=0, commandId=str(uuid4()),
                           draft={"kind": "chapter", "title": "Test", "notes": "", "order": 1,
                                  "references": {}})["data"]
            request = {**scope, "id": chapter["id"], "version": 1, "brief": "Draft", "tokens": 32768, "seconds": 30}
            result = call("workflow.start", **request, commandId=str(uuid4()))["data"]
            assert result["state"] == ("Running" if index < slots else "Queued")
            runs.append((scope, result["id"]))
        assert len(sessions.workflows.active_owners) == slots
        assert sessions.workflows.owner in sessions.workflows.active_owners
        assert call("story.writerStart", **scope, id=chapter["id"], version=1, brief="Preview")["error"] == "MODEL_BUSY"
        for scope, run in runs[:-1]:
            assert call("workflow.read", **scope, runId=run)["data"]["state"] == "Running"
        release.set()
        deadline = monotonic() + 10
        while sessions.workflows.has_pending or sessions.workflows.active_owners:
            assert monotonic() < deadline
            sleep(0.02)
        for scope, run in runs:
            assert call("workflow.read", **scope, runId=run)["data"]["state"] == "Reviewing"
    finally:
        release.set()
        sessions.close()


def test_author_can_raise_exhausted_task_budget(tmp_path: Path, monkeypatch):
    calls = []

    class Provider:
        name = "fixture"
        model = "budget-test"

        def generate(self, request):
            fields = request.schema["properties"]
            calls.append(tuple(fields))
            body = '{"findings":[]}' if "findings" in fields else '{"text":"A draft."}'
            return ProviderOutput(body, 9000 if len(calls) == 1 else 35, 15)

    monkeypatch.setattr(desktop_identity, "_configured_gateway", lambda: ModelGateway(Provider()))
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    token, _ = sessions.issue("main", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)

    def call(op, *, readonly=False, **request):
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "viewer" if readonly else "main",
                "credential": viewer if readonly else token,
                "request": {"op": op, **request},
            },
        )

    def wait_for(scope, run, state):
        until = monotonic() + 4
        while monotonic() < until:
            detail = call("workflow.read", **scope, runId=run)["data"]
            if detail["state"] == state and sessions.workflows.owner is None:
                return detail
            sleep(0.02)
        pytest.fail(f"Workflow did not settle in {state}")

    try:
        project = call("project.create", name="Budget", commandId=str(uuid4()))["data"]
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
        chapter = call(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={
                "kind": "chapter",
                "title": "Budget",
                "notes": "",
                "order": 1,
                "references": {},
            },
        )["data"]
        start = {
            **scope,
            "id": chapter["id"],
            "version": 1,
            "commandId": str(uuid4()),
            "brief": "Write a draft",
            "tokens": 8192,
            "seconds": 30,
            "quality": "no_findings",
            "costCapMicros": 50000,
            "rateMicros": 1000000,
        }
        run = call("workflow.start", **start)["data"]["id"]
        failed = wait_for(scope, run, "Failed")
        assert (
            failed["budgetTokensUsed"] == 9015
            and failed["attempts"][-1]["error"] == "WORKFLOW_BUDGET"
        )
        retry = {
            **scope,
            "runId": run,
            "action": "retry",
            "commandId": str(uuid4()),
            "budget": {"tokens": 32768, "seconds": 30},
        }
        assert call("workflow.control", readonly=True, **retry)["error"] == "FORBIDDEN"
        assert (
            call("workflow.control", **(retry | {"budget": {"tokens": 8192, "seconds": 30}}))[
                "error"
            ]
            == "INVALID_REQUEST"
        )
        assert call("workflow.control", **retry)["ok"]
        detail = wait_for(scope, run, "Reviewing")
        assert call("workflow.control", **retry)["data"]["state"] == "Reviewing"
        assert (
            call("workflow.control", **(retry | {"budget": {"tokens": 32768, "seconds": 31}}))[
                "error"
            ]
            == "CONFLICT"
        )
        assert call("workflow.start", **start)["data"]["state"] == "Reviewing"
        assert (
            detail["request"]
            == {
                key: start[key]
                for key in (
                    "brief",
                    "quality",
                    "costCapMicros",
                    "rateMicros",
                )
            }
            | retry["budget"]
        )
        assert detail["budgetTokensUsed"] == 9115
        assert [node["node_id"] for node in detail["attempts"]].count("context") == 1
        assert calls == [("text",), ("text",), ("findings",)]
    finally:
        sessions.close()


@pytest.mark.parametrize(
    ("level", "limits", "delay", "state", "count"),
    [
        ("L2", 1, 0, "Failed", 1),
        ("L3", 1, 0, "Failed", 1),
        ("L4", 1, 0, "Reviewing", 2),
        ("L4", 2, 0, "Failed", 2),
        ("L4", 1, 60, "Failed", 1),
        ("L4", 1, 9, "Cancelled", 1),
        ("L4", 1, 9, "Paused", 1),
    ],
)
def test_chapter_autonomy_and_rate_limit_recovery(
    tmp_path: Path, monkeypatch, level, limits, delay, state, count
):
    calls = []

    class Provider:
        name = "fixture"
        model = "rate-limited"

        def generate(self, request: GenerationRequest) -> ProviderOutput:
            calls.append(request)
            if len(calls) <= limits:
                raise ModelRateLimited(delay)
            props = request.schema["properties"]
            assert isinstance(props, dict)
            output = '{"findings":[]}' if "findings" in props else '{"text":"A draft."}'
            return ProviderOutput(output, 20, 10)

    monkeypatch.setattr(desktop_identity, "_configured_gateway", lambda: ModelGateway(Provider()))
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    token, _ = sessions.issue("main", None)

    def call(op, **fields):
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": token,
                "request": {"op": op, **fields},
            },
        )

    try:
        project = call("project.create", name="Recovery", commandId=str(uuid4()))["data"]
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
        chapter = call(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={
                "kind": "chapter",
                "title": "Recovery",
                "notes": "",
                "order": 1,
                "references": {},
            },
        )["data"]
        target = {**scope, "id": chapter["id"], "version": 1}
        args = {
            **target,
            "commandId": str(uuid4()),
            "brief": "Write a draft",
            "tokens": 32000,
            "seconds": 20,
        }
        assert call("workflow.start", **args, retryRateLimit="true")["error"] == "INVALID_REQUEST"
        assert call("workflow.start", **args, autonomy="L1")["error"] == "INVALID_REQUEST"
        assert (
            call("workflow.start", **args, autonomy=level, autoPlan=level == "L2")["error"]
            == "INVALID_REQUEST"
        )
        assert (
            call("workflow.start", **args, autonomy=level, retryRateLimit=level != "L4")["error"]
            == "INVALID_REQUEST"
        )
        run = call("workflow.start", **args, autonomy=level)["data"]["id"]
        until = monotonic() + 8
        while monotonic() < until:
            detail = call("workflow.read", **scope, runId=run)["data"]
            if state in ("Cancelled", "Paused") and any(
                node["error"] == "MODEL_RATE_LIMIT" for node in detail["attempts"]
            ):
                assert detail["state"] == "Running"
                action = "cancel" if state == "Cancelled" else "pause"
                assert call(
                    "workflow.control", **scope, runId=run, action=action, commandId=str(uuid4())
                )["ok"]
                until_release = monotonic() + 2
                while sessions.workflows.owner is not None and monotonic() < until_release:
                    sleep(0.03)
                assert sessions.workflows.owner is None
                detail = call("workflow.read", **scope, runId=run)["data"]
                break
            if detail["state"] in ("Failed", "Reviewing"):
                break
            sleep(0.03)
        assert detail["state"] == state
        assert detail["request"]["autonomy"] == level
        assert detail["request"].get("autoPlan", False) == (level != "L2")
        assert detail["request"].get("retryRateLimit", False) == (level == "L4")
        replacement = "L2" if level != "L2" else "L3"
        assert call("workflow.start", **args, autonomy=replacement)["error"] == "CONFLICT"
        attempts = [item for item in detail["attempts"] if item["node_id"] == "write"]
        assert len(attempts) == count
        assert len(calls) == (3 if state == "Reviewing" else len(attempts))
        assert attempts[0]["error"] == "MODEL_RATE_LIMIT" and attempts[0]["tokens"] > 0
        assert attempts[-1]["state"] == ("Succeeded" if state == "Reviewing" else "Failed")
        assert call("story.manuscriptRead", **target, revision=None)["data"]["revision"] == 0
    finally:
        sessions.close()


@pytest.mark.parametrize(
    ("interrupt", "full", "custom"),
    [
        (None, False, False),
        ("edit", False, False),
        (None, True, False),
        ("revoke", False, False),
        (None, True, True),
        ("oversized", False, False),
    ],
)
def test_l1_saved_manuscript_analysis_does_not_generate_or_apply(
    tmp_path: Path, monkeypatch, interrupt, full, custom
):
    requests = []
    reviewing, release = Event(), Event()

    class Provider:
        name = "fixture"
        model = "analysis"

        def generate(self, request: GenerationRequest) -> ProviderOutput:
            requests.append(request)
            props = request.schema["properties"]
            assert isinstance(props, dict)
            (field,) = props
            assert field in ("findings", "observations", "evidence_issues")
            if interrupt:
                reviewing.set()
                assert release.wait(5)
            return ProviderOutput(dumps({field: []}), 20, 10)

    monkeypatch.setattr(desktop_identity, "_configured_gateway", lambda: ModelGateway(Provider()))
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    token, _ = sessions.issue("main", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)

    def call(op, *, readonly=False, **fields):
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "viewer" if readonly else "main",
                "credential": viewer if readonly else token,
                "request": {"op": op, **fields},
            },
        )

    try:
        project = call("project.create", name="Analysis", commandId=str(uuid4()))["data"]
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
        chapter = call(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={
                "kind": "chapter",
                "title": "Analysis",
                "notes": "",
                "order": 1,
                "references": {},
            },
        )["data"]
        target = {**scope, "id": chapter["id"], "version": 1}
        body = "The harbor bell echoed through the fog."
        if interrupt == "oversized":
            body = "A" * 65_536
        saved = call("story.manuscriptSave", **target, expected=0, content=body)["data"]
        args = {
            **target,
            "brief": "Check the saved manuscript",
            "tokens": 32000,
            "seconds": 20,
            "autonomy": "L1",
            "manuscriptRevision": saved["revision"],
            "commandId": str(uuid4()),
        }
        plan_args = {}
        if full:
            note = call(
                "research.save",
                **scope,
                id=None,
                expected=0,
                commandId=str(uuid4()),
                note={
                    "title": "Harbor register",
                    "source": "Archive",
                    "creator": "",
                    "url": "",
                    "published": "",
                    "accessed": "",
                    "excerpt": "The harbor bell marks the hour.",
                },
            )["data"]
            checked = call(
                "research.assess",
                **scope,
                id=note["id"],
                expected=1,
                commandId=str(uuid4()),
                assessment={"status": "Verified", "confidence": 90, "rationale": "Checked archive"},
            )["data"]
            pack = call(
                "knowledge.save",
                **scope,
                id=None,
                expected=0,
                commandId=str(uuid4()),
                name="Sources",
                enabled=True,
                members=[{"id": checked["id"], "version": checked["version"]}],
            )["data"]
            plan_args = {
                "definition": "chapter.saved_comprehensive_analysis.v1",
                "taskStyle": "Plain diction",
                "knowledgePack": {"id": pack["id"], "version": pack["version"]},
            }
        assert call("workflow.start", readonly=True, **args)["error"] == "FORBIDDEN"
        assert (
            call("workflow.start", **args, definition="chapter.reviewed_draft.v1")["error"]
            == "INVALID_REQUEST"
        )
        assert (
            call("workflow.start", **(args | {"manuscriptRevision": saved["revision"] + 1}))[
                "error"
            ]
            == "CONFLICT"
        )
        assert call("workflow.start", **(args | {"autonomy": "L2"}))["error"] == "INVALID_REQUEST"
        if custom:
            graph = {
                "context": [],
                "continuity": ["context"],
                "research": ["context", "continuity"],
                "style": ["context", "research"],
            }
            create = {
                **scope,
                "id": None,
                "expected": 0,
                "name": "Evidence before style",
                "enabled": True,
            }
            invalid = graph | {"review": ["continuity"]}
            assert (
                call("workflowPack.save", **create, graph=invalid, commandId=str(uuid4()))["error"]
                == "INVALID_REQUEST"
            )
            pack = call("workflowPack.save", **create, graph=graph, commandId=str(uuid4()))["data"]
            definition = f"pack:{pack['id']}:1"
            plan_args["definition"] = definition
            catalog = call("workflow.catalog", **scope)["data"]
            plan = next(item["plan"] for item in catalog if item["id"] == definition)
            assert [step["id"] for step in plan] == ["context", "continuity", "research", "style"]
            draft_request = {
                key: value for key, value in args.items() if key != "manuscriptRevision"
            }
            assert (
                call(
                    "workflow.start", **(draft_request | {"autonomy": "L2"}), definition=definition
                )["error"]
                == "INVALID_REQUEST"
            )
        run = call("workflow.start", **args, **plan_args)["data"]["id"]
        current = saved
        if interrupt in ("edit", "revoke"):
            assert reviewing.wait(5)
            if interrupt == "edit":
                current = call(
                    "story.manuscriptSave",
                    **target,
                    expected=saved["revision"],
                    content="A newer draft.",
                )["data"]
            else:
                assert call(
                    "workflow.scopedRestrictionsSave",
                    **scope,
                    runId=run,
                    level="task",
                    expected=0,
                    denied=["review_draft"],
                )["ok"]
            release.set()
        until = monotonic() + 8
        while monotonic() < until:
            detail = call("workflow.read", **scope, runId=run)["data"]
            if detail["state"] in ("Completed", "Failed", "Paused"):
                break
            sleep(0.03)
        assert (
            detail["state"]
            == {
                None: "Completed",
                "edit": "Failed",
                "revoke": "Paused",
                "oversized": "Failed",
            }[interrupt]
        ), detail["attempts"]
        assert detail["request"]["manuscriptRevision"] == saved["revision"]
        outcomes = call("workflow.analysisList", readonly=True, **scope, after=None)["data"]
        if interrupt is None:
            assert [item["id"] for item in outcomes] == [run]
            assert outcomes[0]["chapterTitle"] == chapter["title"]
            assert outcomes[0]["chapterVersion"] == chapter["version"]
            assert outcomes[0]["manuscriptRevision"] == saved["revision"]
            assert call("workflow.analysisList", **scope, after=run)["data"] == []
            other = call("project.create", name="Other project", commandId=str(uuid4()))["data"]
            other_scope = {
                "projectId": str(other["project_id"]),
                "branchId": str(other["branch_id"]),
            }
            assert call("workflow.analysisList", **other_scope, after=None)["data"] == []
            assert call("workflow.read", **other_scope, runId=run)["error"] == "NOT_FOUND"
        else:
            assert outcomes == []
        assert [attempt["node_id"] for attempt in detail["attempts"]] == (
            ["context", "continuity", "research", "style"]
            if custom
            else ["context", "continuity", "style", "research"]
            if full
            else ["context", "continuity"]
        )
        last = detail["attempts"][-1]
        if interrupt == "edit":
            assert last["output"] is None and last["error"] == "SOURCE_CHANGED"
        elif interrupt == "revoke":
            assert last["output"] is None and last["error"] == "WORKFLOW_CAPABILITY_RESTRICTED"
            assert last["tokens"] == 30 and last["policy"]["restrictedBy"] == ["task"]
        elif interrupt == "oversized":
            assert last["output"] is None and last["error"] == "CONTINUITY_INPUT_LIMIT"
            assert last["tokens"] == 0
        else:
            assert last["output"]["revision"] == saved["revision"]
        assert len(requests) == (0 if interrupt == "oversized" else 3 if full else 1)
        assert all(body in request.input_text for request in requests)
        if full:
            assert (
                loads(requests[2 if custom else 1].input_text)["task_style"]
                == plan_args["taskStyle"]
            )
            evidence = next(
                attempt["output"]
                for attempt in detail["attempts"]
                if attempt["node_id"] == "research"
            )
            assert evidence["evidenceStatus"] == "reviewed"
            assert evidence["toolCalls"][0]["policy"]["decision"] == "ALLOW"
        assert (
            call("workflow.control", **scope, runId=run, action="accept", commandId=str(uuid4()))[
                "error"
            ]
            == "CONFLICT"
        )
        assert (
            call(
                "story.manuscriptSave",
                **target,
                expected=current["revision"],
                content="Other text",
                workflowId=run,
            )["error"]
            == "NOT_FOUND"
        )
        assert call("story.manuscriptRead", **target, revision=None)["data"] == current
    finally:
        release.set()
        sessions.close()


def test_continuity_routing_suggestions_preserve_observed_quality_and_usage():
    row = {
        "floor": "no_canon_conflicts",
        "pairs": 3,
        "measuredPairs": 3,
        "matchingFindingsPairs": 3,
        "differences": 0,
        "passedA": 3,
        "passedB": 3,
        "providerA": "local",
        "modelA": "alpha",
        "providerB": "local",
        "modelB": "beta",
        "meanMsA": 80,
        "meanMsB": 100,
        "meanTokensA": 30,
        "meanTokensB": 30,
    }
    assert continuity_route_suggestions([row]) == [
        {
            "floor": "no_canon_conflicts",
            "pairs": 3,
            "candidateProvider": "local",
            "candidateModel": "alpha",
            "baselineProvider": "local",
            "baselineModel": "beta",
            "candidateMs": 80,
            "baselineMs": 100,
            "candidateTokens": 30,
            "baselineTokens": 30,
        }
    ]
    for changes in (
        {"pairs": 2},
        {"measuredPairs": 2},
        {"matchingFindingsPairs": 2},
        {"passedB": 2},
        {"differences": 1},
        {"meanMsA": 81},
        {"meanTokensA": 31},
    ):
        assert continuity_route_suggestions([row | changes]) == []


def test_continuity_model_comparisons_pair_only_identical_requests(
    tmp_path: Path, monkeypatch
) -> None:
    class Provider:
        name = "fixture"
        model = "alpha"
        prose = "First draft."

        def generate(self, request: GenerationRequest) -> ProviderOutput:
            props = request.schema["properties"]
            if isinstance(props, dict) and "findings" in props:
                return ProviderOutput('{"findings":[]}', 20, 10)
            return ProviderOutput(dumps({"text": self.prose}), 20, 10)

    provider = Provider()
    monkeypatch.setattr(desktop_identity, "_configured_gateway", lambda: ModelGateway(provider))
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    token, _ = sessions.issue("main", None)

    def call(op, **fields):
        response = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": token,
                "request": {"op": op, **fields},
            },
        )
        assert response["ok"], response
        return response["data"]

    try:
        project = call("project.create", name="Model comparison", commandId=str(uuid4()))
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}

        def chapter(where):
            return call(
                "story.save",
                **where,
                id=None,
                expected=0,
                commandId=str(uuid4()),
                draft={
                    "kind": "chapter",
                    "title": "Harbor",
                    "notes": "",
                    "order": 1,
                    "references": {},
                },
            )["id"]

        def run(where, identifier, quality="no_findings"):
            run = call(
                "workflow.start",
                **where,
                id=identifier,
                version=1,
                brief="Write a draft",
                tokens=32000,
                seconds=20,
                commandId=str(uuid4()),
                quality=quality,
            )["id"]
            until = monotonic() + 4
            while monotonic() < until:
                detail = call("workflow.read", **where, runId=run)
                if detail["state"] == "Reviewing" and sessions.workflows.owner is None:
                    return
                sleep(0.03)
            raise AssertionError(detail)

        target = chapter(scope)
        run(scope, target)
        run(scope, target)
        assert call("runtime.performance", **scope, days=7)["continuityComparisons"] == []
        provider.model = "beta"
        run(scope, target, "review_all")
        provider.prose = "Different draft."
        run(scope, target)
        assert call("runtime.performance", **scope, days=7)["continuityComparisons"] == []
        provider.prose = "First draft."
        run(scope, target)
        performance = call("runtime.performance", **scope, days=7)
        [pair] = performance["continuityComparisons"]
        assert (
            pair["matchingFindingsPairs"] == 1 and performance["continuityRouteSuggestions"] == []
        )
        assert (pair["modelA"], pair["modelB"], pair["floor"]) == ("alpha", "beta", "no_findings")
        assert pair["pairs"] == pair["passedA"] == pair["passedB"] == pair["measuredPairs"] == 1
        assert pair["meanTokensA"] == pair["meanTokensB"] == 30 and pair["differences"] == 0
        fork = call(
            "branch.create",
            projectId=scope["projectId"],
            expected=1,
            name="Fork",
            commandId=str(uuid4()),
        )
        fork_scope = {**scope, "branchId": str(fork["branch_id"])}
        assert call("runtime.performance", **fork_scope, days=7)["continuityComparisons"] == []
    finally:
        sessions.close()


def test_workflow_checkpoints_author_control_and_resume(tmp_path: Path, monkeypatch) -> None:
    entered, release = Event(), Event()
    second_entered, second_release = Event(), Event()
    research_entered, research_release = Event(), Event()
    hold_research = False
    calls = []
    fabricate_evidence = False
    clean_evidence = False

    class Provider:
        name = "fixture"
        model = "local-test"

        def generate(self, request: GenerationRequest) -> ProviderOutput:
            assert request.deadline is not None
            calls.append(request)
            if len(calls) == 1:
                entered.set()
                assert release.wait(3)
            if len(calls) == 4:
                second_entered.set()
                assert second_release.wait(3)
            props = request.schema["properties"]
            assert isinstance(props, dict)
            output = '{"findings":[]}' if "findings" in props else '{"text":"A fictional harbor."}'
            if len(calls) == 9:
                output = '{"findings":[{"detail":"Check the harbor plan.","source":0,"source_quote":"Harbor","manuscript_quote":"fictional harbor"}]}'
            if "findings" in props and "Hidden tide gate" in request.input_text:
                sources = loads(request.input_text)["sources"]
                index = next(
                    i for i, source in enumerate(sources) if source.get("unknown_to_viewpoint")
                )
                output = dumps(
                    {
                        "findings": [
                            {
                                "detail": "Check the character's knowledge.",
                                "source": index,
                                "source_quote": "Hidden tide gate",
                                "manuscript_quote": "fictional harbor",
                                "category": "viewpoint_knowledge",
                            }
                        ]
                    }
                )
            if "observations" in props:
                output = '{"observations":[{"quote":"fictional harbor","detail":"Use a more concrete image."}]}'
                if loads(request.input_text)["brief"] == "Invalid evidence fixture":
                    output = '{"observations":[{"quote":"imaginary lighthouse","detail":"Fabricated evidence."}]}'
            if "evidence_issues" in props:
                payload = loads(request.input_text)
                assert len(payload["sources"]) == 1
                assert (
                    payload["sources"][0]["content"]["excerpt"] == "The harbor closes at low tide."
                )
                if hold_research:
                    research_entered.set()
                    assert research_release.wait(5)
                output = dumps(
                    {
                        "evidence_issues": []
                        if clean_evidence
                        else [
                            {
                                "source": 0,
                                "draft_quote": "fictional harbor",
                                "detail": "Check the harbor access.",
                                "evidence_quote": "invented tide rule"
                                if fabricate_evidence
                                else "closes at low tide",
                            }
                        ]
                    }
                )
            return ProviderOutput(output, 35, 15)

    monkeypatch.setattr(desktop_identity, "_configured_gateway", lambda: ModelGateway(Provider()))
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)

    def call(op: str, *, readonly: Any = False, **fields: Any) -> Any:
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "viewer" if readonly else "main",
                "credential": viewer if readonly else token,
                "request": {"op": op, **fields},
            },
        )

    try:
        project = call("project.create", name="Workflow fixture", commandId=str(uuid4()))["data"]
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
        chapter = call(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={"kind": "chapter", "title": "Harbor", "notes": "", "order": 1, "references": {}},
        )["data"]
        target = {**scope, "id": chapter["id"], "version": 1}
        args = {
            **target,
            "commandId": str(uuid4()),
            "brief": "Write a scene",
            "tokens": 32000,
            "seconds": 30,
        }
        definition = {
            "id": None,
            "expected": 0,
            "commandId": str(uuid4()),
            "name": "Pacing",
            "instruction": "Alternate terse action and quieter beats.",
            "enabled": True,
        }
        assert call("skill.save", readonly=True, **scope, **definition)["error"] == "FORBIDDEN"
        skill = call("skill.save", **scope, **definition)["data"]
        assert call("skill.save", **scope, **definition)["data"] == skill
        assert call("skill.list", readonly=True, **scope, after=None)["data"] == [skill]
        skill_ref = {"id": skill["id"], "version": skill["version"]}
        scoped_args = {**args, "skill": skill_ref, "taskStyle": "Close third person"}
        assert call("workflow.start", readonly=True, **args)["error"] == "FORBIDDEN"
        run = call("workflow.start", **scoped_args)["data"]["id"]
        assert entered.wait(3)
        assert call("workflow.start", **scoped_args)["data"]["id"] == run
        assert call("runtime.overview", readonly=True)["data"] == [
            {
                **scope,
                "projectName": "Workflow fixture",
                "branchName": "main",
                "archived": False,
                "running": 1,
                "queued": 0,
                "reviewing": 0,
                "attention": 0,
                "approvals": 0,
            }
        ]
        assert call("runtime.overview", **scope)["error"] == "INVALID_REQUEST"

        def control(action, *, readonly=False):
            return call(
                "workflow.control",
                readonly=readonly,
                **scope,
                runId=run,
                action=action,
                commandId=str(uuid4()),
            )

        def read():
            return call("workflow.read", **scope, runId=run)["data"]

        def wait_for(condition):
            until = monotonic() + 4
            while monotonic() < until:
                if condition():
                    return
                sleep(0.03)
            pytest.fail("Workflow did not reach expected state")

        assert control("accept")["error"] == "CONFLICT"
        assert control("pause", readonly=True)["error"] == "FORBIDDEN"
        assert control("pause")["data"]["state"] == "Paused"
        release.set()
        wait_for(lambda: sessions.workflows.owner is None)
        assert [node["state"] for node in read()["attempts"]] == ["Succeeded", "Interrupted"]
        disabled = call(
            "skill.save",
            **scope,
            **(
                definition
                | {
                    "id": skill["id"],
                    "expected": 1,
                    "commandId": str(uuid4()),
                    "instruction": "A different instruction.",
                    "enabled": False,
                }
            ),
        )["data"]
        assert not disabled["enabled"] and disabled["version"] == 2
        assert call("skill.read", **scope, **skill_ref)["data"] == skill
        assert (
            call("workflow.start", **(scoped_args | {"commandId": str(uuid4())}))["error"]
            == "CONFLICT"
        )
        assert control("resume")["data"]["state"] == "Running"
        wait_for(lambda: read()["state"] == "Reviewing")
        result = read()
        assert len(calls) == 3
        assert result["request"]["skill"] == skill_ref
        for outbound in calls[:2]:
            assert loads(outbound.input_text)["task_style"] == "Close third person"
            assert loads(outbound.input_text)["writing_skill"] == {
                **skill_ref,
                "name": skill["name"],
                "instruction": skill["instruction"],
            }
        assert "writing_skill" not in loads(calls[2].input_text)
        assert result["attempts"][-1]["policy"]["decision"] == "REQUIRE_APPROVAL"
        catalog = call("runtime.capabilities", readonly=True, **scope)["data"]
        registered = {item["step"]: item for item in catalog}
        assert registered["review"]["requiresAuthor"] and not registered["review"]["usesModel"]
        assert (
            registered["write"]["usesModel"]
            and registered["write"]["permission"] == "draft_generation"
        )
        for node in result["attempts"]:
            capability = registered[node["node_id"]]
            assert node["policy"]["capability"] == capability["id"]
            assert node["policy"]["capabilityVersion"] == capability["version"]
        assert (
            call("runtime.capabilities", **(scope | {"branchId": str(uuid4())}))["error"]
            == "NOT_FOUND"
        )
        assert result["attempts"][-2]["output"]["findings"] == []
        assert control("accept")["data"]["state"] == "Completed"
        assert call("workflow.analysisList", **scope, after=None)["data"] == []
        assert call("story.manuscriptRead", **target, revision=None)["data"]["revision"] == 0
        adopted = call(
            "story.manuscriptSave",
            **target,
            expected=0,
            content="Edited fictional harbor.",
            workflowId=run,
        )["data"]
        assert adopted["provenance"]["workflowId"] == run and adopted["provenance"]["edited"]
        assert adopted["provenance"]["taskStyle"] == "Close third person"
        fork = call(
            "branch.create",
            projectId=scope["projectId"],
            expected=1,
            name="Other",
            commandId=str(uuid4()),
        )["data"]
        fork_scope = {**scope, "branchId": str(fork["branch_id"])}
        assert call("skill.list", **fork_scope, after=None)["data"] == []
        assert call("skill.read", **fork_scope, **skill_ref)["error"] == "NOT_FOUND"
        fork_chapter = call(
            "story.save",
            **fork_scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={"kind": "chapter", "title": "Fork", "notes": "", "order": 1, "references": {}},
        )["data"]
        assert (
            call(
                "workflow.start",
                **(
                    scoped_args
                    | fork_scope
                    | {
                        "id": fork_chapter["id"],
                        "commandId": str(uuid4()),
                    }
                ),
            )["error"]
            == "NOT_FOUND"
        )
        assert (
            call("workflow.read", **{**scope, "branchId": str(fork["branch_id"])}, runId=run)[
                "error"
            ]
            == "NOT_FOUND"
        )
        wait_for(lambda: sessions.workflows.owner is None)
        snapshot = call("backup.create")["data"]["id"]
        target_dir = tmp_path / "restored-workflow"
        restore(
            profile.root / "backups" / str(profile.author),
            UUID(str(snapshot)),
            target_dir.resolve(),
        )

        with closing(connect(target_dir / DATABASE)) as recovered:
            assert recovered.execute(
                "SELECT version,instruction,enabled FROM capability_revisions WHERE id=? ORDER BY version",
                (skill["id"],),
            ).fetchall() == [(1, skill["instruction"], 1), (2, disabled["instruction"], 0)]
            assert (
                loads(
                    recovered.execute(
                        "SELECT request FROM workflow_runs WHERE id=?", (run,)
                    ).fetchone()[0]
                )["skill"]
                == skill_ref
            )
        sessions.close()
        sessions = DesktopSessions(profile)
        token, _ = sessions.issue("main", None)
        viewer, _ = sessions.issue("viewer", None, can_write=False)
        assert read()["state"] == "Completed"
        leader = call("workflow.start", **{**args, "commandId": str(uuid4())})["data"]["id"]
        assert second_entered.wait(3)
        queued = call("workflow.start", **{**args, "commandId": str(uuid4())}, priority="high")[
            "data"
        ]
        assert queued["state"] == "Queued"
        queued_detail = call("workflow.read", **scope, runId=queued["id"])["data"]
        assert (
            queued_detail["request"]["priority"] == "high"
            and queued_detail["dispatch"] == "Scheduled"
        )
        assert (
            next(
                item
                for item in call("workflow.list", **scope)["data"]
                if item["id"] == queued["id"]
            )["dispatch"]
            == "Scheduled"
        )
        second_release.set()
        wait_for(
            lambda: all(
                call("workflow.read", **scope, runId=key)["data"]["state"] == "Reviewing"
                for key in (leader, queued["id"])
            )
        )
        limited = call(
            "workflow.start",
            **{**args, "commandId": str(uuid4())},
            costCapMicros=0,
            rateMicros=1_000_000,
        )["data"]["id"]
        wait_for(lambda: call("workflow.read", **scope, runId=limited)["data"]["state"] == "Failed")
        assert len(calls) == 7
        quality = call(
            "workflow.start", **{**args, "commandId": str(uuid4())}, quality="no_findings"
        )["data"]["id"]
        wait_for(
            lambda: call("workflow.read", **scope, runId=quality)["data"]["state"] == "Reviewing"
        )
        assert (
            call(
                "workflow.control", **scope, runId=quality, action="accept", commandId=str(uuid4())
            )["error"]
            == "WORKFLOW_QUALITY"
        )
        definitions = call("workflow.catalog", **scope)["data"]
        research_plan = next(
            item for item in definitions if item["id"] == "chapter.research_review.v1"
        )
        assert [step["id"] for step in research_plan["plan"]] == [
            "context",
            "write",
            "continuity",
            "research",
            "review",
        ]
        styled_plan = next(item for item in definitions if item["id"] == "chapter.style_review.v1")
        assert styled_plan["plan"][-1]["dependencies"] == ("write", "continuity", "style")

        def create_skill(name, instruction):
            item = call(
                "skill.save",
                **scope,
                id=None,
                expected=0,
                commandId=str(uuid4()),
                name=name,
                enabled=True,
                instruction=instruction,
            )["data"]
            return {key: item[key] for key in ("id", "version")}

        writer_skill = create_skill("Draft guide", "Use concrete motion in the prose.")
        style_skill = create_skill("Review guide", "Check imagery for tonal fit.")
        styled_args = {
            **args,
            "commandId": str(uuid4()),
            "definition": styled_plan["id"],
            "tokens": 65536,
            "contextBytes": 8192,
            "taskStyle": "Spare imagery",
            "skill": writer_skill,
            "styleSkill": style_skill,
        }
        assert (
            call("workflow.start", **(styled_args | {"definition": "unknown"}))["error"]
            == "INVALID_REQUEST"
        )
        for invalid_context in (8191, 24577, True):
            assert (
                call("workflow.start", **(styled_args | {"contextBytes": invalid_context}))["error"]
                == "INVALID_REQUEST"
            )
        assert (
            call("workflow.start", **(styled_args | {"definition": "chapter.reviewed_draft.v1"}))[
                "error"
            ]
            == "INVALID_REQUEST"
        )
        large = call(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={
                "kind": "chapter",
                "title": "Large chapter",
                "notes": "x" * 8192,
                "order": 99,
                "references": {},
            },
        )["data"]
        assert (
            call("workflow.start", **(styled_args | {"id": large["id"]}))["error"]
            == "WORKFLOW_CONTEXT_LIMIT"
        )
        styled = call("workflow.start", **styled_args)["data"]["id"]

        def styled_run():
            return call("workflow.read", **scope, runId=styled)["data"]

        wait_for(lambda: styled_run()["state"] == "Reviewing")
        assert styled_run()["definition"] == styled_plan["id"]
        assert styled_run()["request"]["contextBytes"] == 8192
        assert styled_run()["qualityGates"] == {"continuity": True}
        compiled = next(item for item in styled_run()["attempts"] if item["node_id"] == "context")
        assert compiled["output"]["manifest"]["byte_budget"] == 8192
        node = next(item for item in styled_run()["attempts"] if item["node_id"] == "style")
        assert node["output"]["observations"][0]["quote"] == "fictional harbor"
        assert loads(calls[-1].input_text)["manuscript"] == "A fictional harbor."
        assert loads(calls[-1].input_text)["task_style"] == "Spare imagery"
        assert loads(calls[-3].input_text)["writing_skill"]["id"] == writer_skill["id"]
        assert loads(calls[-1].input_text)["writing_skill"]["id"] == style_skill["id"]
        assert styled_run()["request"]["styleSkill"] == style_skill
        assert node["output"]["sources"] == [
            {key: value for key, value in source.items() if key != "content"}
            for source in loads(calls[-1].input_text)["style_profiles"]
        ]
        assert (
            call("story.manuscriptRead", **target, revision=None)["data"]["content"]
            == adopted["content"]
        )
        assert (
            call(
                "workflow.control", **scope, runId=styled, action="accept", commandId=str(uuid4())
            )["data"]["state"]
            == "Completed"
        )
        styled_revision = call(
            "story.manuscriptSave",
            **target,
            expected=adopted["revision"],
            content="A styled revision.",
            workflowId=styled,
        )["data"]
        assert styled_revision["provenance"]["manifest"] == compiled["output"]["manifest"]
        invalid = call(
            "workflow.start",
            **(styled_args | {"commandId": str(uuid4()), "brief": "Invalid evidence fixture"}),
        )["data"]["id"]
        wait_for(lambda: call("workflow.read", **scope, runId=invalid)["data"]["state"] == "Failed")
        assert (
            call(
                "workflow.control", **scope, runId=invalid, action="accept", commandId=str(uuid4())
            )["error"]
            == "CONFLICT"
        )
        wait_for(lambda: sessions.workflows.owner is None)

        def create(kind, title, notes, *, order=None, references=None):
            return call(
                "story.save",
                **scope,
                id=None,
                expected=0,
                commandId=str(uuid4()),
                draft={
                    "kind": kind,
                    "title": title,
                    "notes": notes,
                    "order": order,
                    "references": references or {},
                },
            )["data"]["id"]

        pilot = create("character", "Pilot", "Secret in character notes")
        secret = create("story_fact", "Hidden tide gate", "Secret in fact")
        known = create(
            "story_fact",
            "Falling tide",
            "Visible tide drops at noon",
            references={"known_by": [pilot]},
        )
        arc = create(
            "story_arc", "Crossing", "Secret in arc notes", references={"characters": [pilot]}
        )
        prior = create("chapter", "Before", "", order=1, references={"arc": [arc]})
        assert call(
            "story.manuscriptSave",
            **scope,
            id=prior,
            version=1,
            expected=0,
            content="Secret in previous prose",
        )["ok"]
        pov = create(
            "chapter",
            "Secret in chapter title",
            "Secret in chapter notes",
            order=2,
            references={"viewpoint": [pilot], "facts": [secret, known], "arc": [arc]},
        )
        start_calls = len(calls)
        pov_run = call(
            "workflow.start",
            **(args | {"id": pov, "commandId": str(uuid4())}),
            costCapMicros=100_000,
            rateMicros=1_000_000,
        )["data"]["id"]
        wait_for(
            lambda: call("workflow.read", **scope, runId=pov_run)["data"]["state"] == "Reviewing"
        )
        writer, reviewer = calls[start_calls:]
        assert loads(writer.input_text)["viewpoint_only"] is True
        assert "Visible tide drops at noon" in writer.input_text
        assert "Secret in" not in writer.input_text
        assert "Hidden tide gate" not in writer.input_text and secret not in writer.input_text
        for secret_text in (
            "fact",
            "character notes",
            "arc notes",
            "previous prose",
            "chapter title",
            "chapter notes",
        ):
            assert f"Secret in {secret_text}" in reviewer.input_text
        inspected = call("workflow.read", **scope, runId=pov_run)["data"]
        outputs = {node["node_id"]: node["output"] for node in inspected["attempts"]}
        for step, outbound in (("write", writer), ("continuity", reviewer)):
            assert outputs[step]["sources"] == [
                {key: value for key, value in source.items() if key != "content"}
                for source in loads(outbound.input_text)["sources"]
            ]
        assert outputs["write"]["manifest"] == outputs["context"]["manifest"]
        assert all(source["source_id"] != secret for source in outputs["write"]["sources"])
        finding = outputs["continuity"]["findings"][0]
        assert finding["category"] == "viewpoint_knowledge"
        assert (
            finding["source"]["source_id"] == secret and finding["source"]["unknown_to_viewpoint"]
        )
        monitor = call("runtime.contexts", readonly=True, **scope, before=None)["data"]
        entry = monitor["items"][0]
        manifest = outputs["context"]["manifest"]
        assert entry == {
            "runId": pov_run,
            "chapterId": pov,
            "chapterVersion": 1,
            "chapterTitle": "Secret in chapter title",
            "compiledAt": entry["compiledAt"],
            "byteBudget": manifest["byte_budget"],
            "bytesUsed": manifest["bytes_used"],
            "included": len(outputs["context"]["sources"]),
            "omitted": len(manifest["omitted"]),
            "conflicts": len(manifest.get("conflicts", [])),
            "withheldFacts": 1,
        }
        older = call("runtime.contexts", **scope, before=pov_run)["data"]
        assert older["items"] and older["items"] == monitor["items"][1:]
        assert call("runtime.contexts", **fork_scope, before=None)["data"]["items"] == []
        assert call("runtime.contexts", **fork_scope, before=pov_run)["error"] == "NOT_FOUND"
        assert (
            call("runtime.contexts", **(scope | {"branchId": str(uuid4())}), before=None)["error"]
            == "NOT_FOUND"
        )
        metrics = call("runtime.performance", readonly=True, **scope, days=7)["data"]
        assert metrics["authorReview"]["confirmed"] == 2
        assert metrics["authorReview"]["awaiting"] >= 1
        usage = metrics["rows"]
        assert metrics["contextCache"]["misses"] + metrics["contextCache"]["bypasses"] > 0
        assert sum(row["pricedTokens"] for row in usage) == 100
        assert sum(row["estimatedCostMicros"] or 0 for row in usage) == 100
        assert sum(row["inputTokens"] or 0 for row in usage) > 100
        assert any(row["retried"] for row in usage)
        assert any(row["failed"] and row["estimatedCostMicros"] is None for row in usage)
        assert sum(row["evaluated"] for row in usage) > sum(row["passed"] or 0 for row in usage)
        assert sum(row["styleReviews"] for row in usage) == 1
        assert sum(row["styleGateEvaluated"] for row in usage) == 0
        assert sum(row["styleObservations"] or 0 for row in usage) == 1
        assert all(row["evaluated"] == 0 for row in usage if row["step"] == "style")
        assert any(row["compiledContexts"] > 0 and row["omittedSources"] >= 0 for row in usage)
        assert any(
            row["timedCalls"] > 0 and row["meanModelMs"] >= 0
            for row in usage
            if row["step"] == "write"
        )
        fork_metrics = call("runtime.performance", **fork_scope, days=7)["data"]
        assert fork_metrics["rows"] == []
        assert fork_metrics["authorReview"] == {"confirmed": 0, "awaiting": 0}
        assert all(
            fork_metrics["contextCache"][key] == 0
            for key in ("entries", "hits", "misses", "bypasses")
        )
        assert (
            call("runtime.performance", **(scope | {"branchId": str(uuid4())}), days=7)["error"]
            == "NOT_FOUND"
        )
        assert call("runtime.performance", **scope, days=10)["error"] == "INVALID_REQUEST"
        wait_for(lambda: sessions.workflows.owner is None)

        # Changing only a fact hidden from the writer invalidates the independent review.
        assert call(
            "story.save",
            **scope,
            id=secret,
            expected=1,
            commandId=str(uuid4()),
            draft={
                "kind": "story_fact",
                "title": "Hidden tide gate",
                "notes": "Revised secret",
                "order": None,
                "references": {},
            },
        )["ok"]
        assert (
            call(
                "workflow.control", **scope, runId=pov_run, action="accept", commandId=str(uuid4())
            )["error"]
            == "WORKFLOW_SOURCE_CHANGED"
        )
        assert call("workflow.read", **scope, runId=pov_run)["data"]["state"] == "Reviewing"

        refreshed = call("workflow.start", **(args | {"id": pov, "commandId": str(uuid4())}))[
            "data"
        ]["id"]
        wait_for(
            lambda: call("workflow.read", **scope, runId=refreshed)["data"]["state"] == "Reviewing"
        )
        assert (
            call(
                "workflow.control",
                **scope,
                runId=refreshed,
                action="accept",
                commandId=str(uuid4()),
            )["data"]["state"]
            == "Completed"
        )
        assert call(
            "story.save",
            **scope,
            id=secret,
            expected=2,
            commandId=str(uuid4()),
            draft={
                "kind": "story_fact",
                "title": "Hidden tide gate",
                "notes": "Changed after acceptance",
                "order": None,
                "references": {},
            },
        )["ok"]
        pov_target = {**scope, "id": pov, "version": 1}
        assert (
            call(
                "story.manuscriptSave",
                **pov_target,
                expected=0,
                content="A fictional harbor.",
                workflowId=refreshed,
            )["error"]
            == "WORKFLOW_SOURCE_CHANGED"
        )
        assert call("story.manuscriptRead", **pov_target, revision=None)["data"]["revision"] == 0
        assert call("story.manuscriptSave", **pov_target, expected=0, content="Manual draft")["ok"]
        wait_for(lambda: sessions.workflows.owner is None)

        graph = {
            "context": [],
            "write": ["context"],
            "style": ["context", "write"],
            "continuity": ["context", "write", "style"],
            "research": ["context", "write"],
            "review": ["write", "continuity", "style", "research"],
        }
        pack_args = {
            "id": None,
            "expected": 0,
            "name": "Style before continuity",
            "enabled": True,
            "graph": graph,
            "commandId": str(uuid4()),
        }
        assert (
            call("workflowPack.save", readonly=True, **scope, **pack_args)["error"] == "FORBIDDEN"
        )
        cyclic = graph | {"style": ["context", "write", "continuity"]}
        assert (
            call("workflowPack.save", **scope, **(pack_args | {"graph": cyclic}))["error"]
            == "INVALID_REQUEST"
        )
        assert (
            call(
                "workflowPack.save",
                **scope,
                **(pack_args | {"graph": graph | {"review": ["write"]}}),
            )["error"]
            == "INVALID_REQUEST"
        )
        pack = call("workflowPack.save", **scope, **pack_args)["data"]
        assert call("workflowPack.save", **scope, **pack_args)["data"] == pack
        assert (
            call("workflowPack.read", **fork_scope, id=pack["id"], version=1)["error"]
            == "NOT_FOUND"
        )
        custom = next(
            plan
            for plan in call("workflow.catalog", **scope)["data"]
            if plan.get("packId") == pack["id"]
        )
        assert [item["id"] for item in custom["plan"]] == [
            "context",
            "write",
            "style",
            "continuity",
            "research",
            "review",
        ]
        policy_scope = {**scope, "definition": custom["id"]}
        policy_change = {**policy_scope, "expected": 0, "denied": ["review_style"]}
        assert (
            call("workflow.definitionRestrictionsRead", **(policy_scope | fork_scope))["error"]
            == "NOT_FOUND"
        )
        assert (
            call("workflow.definitionRestrictionsSave", **(policy_change | fork_scope))["error"]
            == "NOT_FOUND"
        )
        assert (
            call("workflow.definitionRestrictionsSave", **policy_change, readonly=True)["error"]
            == "FORBIDDEN"
        )
        assert (
            call("workflow.definitionRestrictionsRead", **policy_scope, readonly=True)["data"][
                "workflow"
            ]["version"]
            == 0
        )
        written = call("workflow.definitionRestrictionsSave", **policy_change)["data"]["workflow"]
        assert written == {"version": 1, "denied": ["review_style"]}
        assert (
            call("workflow.definitionRestrictionsSave", **policy_change)["data"]["workflow"]
            == written
        )
        assert (
            call("workflow.definitionRestrictionsSave", **(policy_change | {"denied": []}))["error"]
            == "CONFLICT"
        )
        assert next(
            item for item in call("workflow.catalog", **scope)["data"] if item["id"] == custom["id"]
        )["restrictedCapabilities"] == {"review_style": ["workflow"]}
        assert call(
            "workflow.definitionRestrictionsSave", **(policy_change | {"expected": 1, "denied": []})
        )["ok"]

        def unavailable():
            raise ModelError("MODEL_UNAVAILABLE")

        monkeypatch.setattr(desktop_identity, "_configured_gateway", unavailable)
        custom_args = styled_args | {"definition": custom["id"], "commandId": str(uuid4())}
        assert (
            call(
                "workflow.start",
                **(styled_args | {"commandId": str(uuid4())}),
                requireVerifiedEvidence=True,
            )["error"]
            == "INVALID_REQUEST"
        )
        combined = next(
            plan
            for plan in call("workflow.catalog", **scope)["data"]
            if plan["id"] == "chapter.comprehensive_review.v1"
        )
        assert combined["plan"][-1]["dependencies"] == ("write", "continuity", "style", "research")
        automatic = styled_args | {
            "commandId": str(uuid4()),
            "autoPlan": True,
            "requireVerifiedEvidence": True,
        }
        assert call("workflow.start", **automatic)["error"] == "INVALID_REQUEST"
        automatic["definition"] = combined["id"]
        strict = call("workflow.start", **automatic)["data"]["id"]
        assert call("workflow.start", **automatic)["data"]["id"] == strict
        planned = call("workflow.read", **scope, runId=strict)["data"]
        assert planned["definition"] == combined["id"] and planned["request"]["autoPlan"] is True
        pending = call("workflow.start", **custom_args)["data"]
        assert pending["state"] == "Queued"
        assert (
            call("workflow.read", **scope, runId=pending["id"])["data"]["dispatch"] == "NeedsResume"
        )
        disabled = pack_args | {
            "id": pack["id"],
            "expected": 1,
            "enabled": False,
            "commandId": str(uuid4()),
        }
        assert call("workflowPack.save", **scope, **disabled)["data"]["version"] == 2
        assert call("workflow.definitionRestrictionsSave", **policy_change)["error"] == "CONFLICT"
        assert not any(
            plan.get("packId") == pack["id"] for plan in call("workflow.catalog", **scope)["data"]
        )
        assert (
            call("workflow.start", **(custom_args | {"commandId": str(uuid4())}))["error"]
            == "CONFLICT"
        )
        monkeypatch.setattr(
            desktop_identity, "_configured_gateway", lambda: ModelGateway(Provider())
        )
        cursor = len(calls)
        resume = {**scope, "runId": pending["id"], "commandId": str(uuid4()), "action": "resume"}
        assert call("workflow.control", **resume)["ok"]
        wait_for(
            lambda: (
                call("workflow.read", **scope, runId=pending["id"])["data"]["state"] == "Reviewing"
            )
        )
        assert [
            list(item.schema["properties"])
            for item in calls[cursor:]
            if isinstance(item.schema["properties"], dict)
        ] == [
            ["text"],
            ["observations"],
            ["findings"],
        ]
        no_evidence = call("workflow.read", **scope, runId=pending["id"])["data"]["attempts"]
        assert (
            next(node["output"] for node in no_evidence if node["node_id"] == "research")[
                "evidenceStatus"
            ]
            == "no_sources"
        )
        assert (
            call("workflow.read", **scope, runId=pending["id"])["data"]["definitionName"]
            == pack["name"]
        )
        assert (
            call("workflow.control", **(resume | {"action": "accept", "commandId": str(uuid4())}))[
                "data"
            ]["state"]
            == "Completed"
        )
        wait_for(lambda: sessions.workflows.owner is None)

        def control_evidence(run_id, action):
            return call(
                "workflow.control", **scope, runId=run_id, action=action, commandId=str(uuid4())
            )

        def inspect_evidence(run_id):
            return call("workflow.read", **scope, runId=run_id)["data"]

        combined_scope = {**scope, "definition": combined["id"]}
        assert call(
            "workflow.definitionRestrictionsSave",
            **combined_scope,
            expected=0,
            denied=["review_style"],
        )["ok"]
        assert control_evidence(strict, "resume")["ok"]
        wait_for(lambda: inspect_evidence(strict)["state"] == "Paused")
        blocked = inspect_evidence(strict)["attempts"][-1]
        assert blocked["node_id"] == "style" and blocked["policy"]["restrictedBy"] == ["workflow"]
        wait_for(lambda: sessions.workflows.owner is None)
        assert call("workflow.definitionRestrictionsSave", **combined_scope, expected=1, denied=[])[
            "ok"
        ]
        assert control_evidence(strict, "resume")["ok"]
        wait_for(lambda: inspect_evidence(strict)["state"] == "Reviewing")
        assert [
            node["node_id"]
            for node in inspect_evidence(strict)["attempts"]
            if node["state"] == "Succeeded"
        ] == [
            "context",
            "write",
            "continuity",
            "style",
            "research",
            "review",
        ]
        assert control_evidence(strict, "accept")["error"] == "WORKFLOW_QUALITY"
        wait_for(lambda: sessions.workflows.owner is None)
        note = {
            "title": "Harbor register",
            "source": "Archive",
            "creator": "",
            "url": "",
            "published": "",
            "accessed": "",
            "excerpt": "The harbor closes at low tide.",
        }
        for location in (scope, fork_scope):
            item = call(
                "research.save", **location, id=None, expected=0, commandId=str(uuid4()), note=note
            )["data"]
            checked = call(
                "research.assess",
                **location,
                id=item["id"],
                expected=1,
                commandId=str(uuid4()),
                assessment={
                    "status": "Verified",
                    "confidence": 90,
                    "rationale": "Checked the register",
                },
            )["data"]
            if location == scope:
                source = checked
        evidence_pack = call(
            "workflowPack.save",
            **scope,
            **(
                pack_args
                | {
                    "name": "Evidence review",
                    "commandId": str(uuid4()),
                }
            ),
        )["data"]
        other_note = call(
            "research.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            note=note | {"excerpt": "Harbor material outside the selected pack."},
        )["data"]
        assert call(
            "research.assess",
            **scope,
            id=other_note["id"],
            expected=1,
            commandId=str(uuid4()),
            assessment={
                "status": "Verified",
                "confidence": 95,
                "rationale": "Independent register",
            },
        )["ok"]
        pack_fields = {
            "name": "Harbor sources",
            "enabled": True,
            "members": [{"id": source["id"], "version": source["version"]}],
        }
        knowledge = call(
            "knowledge.save", **scope, id=None, expected=0, commandId=str(uuid4()), **pack_fields
        )["data"]
        evidence_args = custom_args | {
            "definition": f"pack:{evidence_pack['id']}:1",
            "commandId": str(uuid4()),
            "requireVerifiedEvidence": True,
            "knowledgePack": {"id": knowledge["id"], "version": 1},
        }
        evidence_run = call("workflow.start", **evidence_args)["data"]["id"]

        wait_for(lambda: inspect_evidence(evidence_run)["state"] == "Reviewing")
        output = next(
            node["output"]
            for node in inspect_evidence(evidence_run)["attempts"]
            if node["node_id"] == "research"
        )
        assert (
            output["evidenceStatus"] == "reviewed"
            and output["evidenceIssues"][0]["evidence_quote"] == "closes at low tide"
        )
        assert output["toolCalls"][0]["tool"] == "research.locate_citations"
        assert output["toolCalls"][0]["matchedClaims"] == 1
        assert output["toolCalls"][0]["policy"] == {
            "decision": "ALLOW",
            "reason": "REGISTERED_LOCAL_TOOL",
            "source": "author_session",
            **scope,
        }
        assert output["evidenceIssues"][0]["locations"]["evidence"] == {
            "start": 11,
            "end": 29,
            "occurrences": 1,
        }
        assert output["sources"][0]["source_id"] == source["id"]
        assert output["sources"][0]["source_version"] == source["version"]
        assert output["sources"][0]["pack_id"] == knowledge["id"]
        metrics = call("runtime.performance", **scope, days=7)["data"]["rows"]
        assert sum(row["researchReviews"] for row in metrics) == 1
        assert sum(row["researchWithoutSources"] for row in metrics) == 2
        assert sum(row["researchGateEvaluated"] for row in metrics) == 2
        assert sum(row["researchGatePassed"] for row in metrics) == 0
        assert control_evidence(evidence_run, "accept")["error"] == "WORKFLOW_QUALITY"
        wait_for(lambda: sessions.workflows.owner is None)
        tool = "research.locate_citations"
        denied_args = evidence_args | {
            "commandId": str(uuid4()),
            "initialDeniedCapabilities": [tool],
        }
        denied_run = call("workflow.start", **denied_args)["data"]["id"]
        wait_for(lambda: inspect_evidence(denied_run)["state"] == "Paused")
        blocked = inspect_evidence(denied_run)["attempts"][-1]
        assert (
            blocked["node_id"] == "research"
            and blocked["tokens"] == 0
            and blocked["output"] is None
        )
        assert blocked["error"] == "WORKFLOW_CAPABILITY_RESTRICTED"
        assert blocked["policy"]["restrictedCapability"] == tool
        assert blocked["policy"]["restrictedBy"] == ["task"]
        assert control_evidence(denied_run, "accept")["error"] == "CONFLICT"
        assert control_evidence(denied_run, "cancel")["ok"]
        wait_for(lambda: sessions.workflows.owner is None)
        hold_research = True
        revoked_run = call("workflow.start", **(evidence_args | {"commandId": str(uuid4())}))[
            "data"
        ]["id"]
        assert research_entered.wait(5)
        assert call(
            "workflow.scopedRestrictionsSave",
            **scope,
            runId=revoked_run,
            level="task",
            expected=0,
            denied=[tool],
        )["ok"]
        hold_research = False
        research_release.set()
        wait_for(lambda: inspect_evidence(revoked_run)["state"] == "Paused")
        revoked = inspect_evidence(revoked_run)["attempts"][-1]
        assert (
            revoked["node_id"] == "research"
            and revoked["tokens"] == 50
            and revoked["output"] is None
        )
        assert revoked["policy"]["restrictedCapability"] == tool
        assert revoked["policy"]["restrictedBy"] == ["task"]
        assert control_evidence(revoked_run, "cancel")["ok"]
        wait_for(lambda: sessions.workflows.owner is None)
        manuscript_before = call("story.manuscriptRead", **target, revision=None)["data"]
        fabricate_evidence = True
        invalid_run = call("workflow.start", **(evidence_args | {"commandId": str(uuid4())}))[
            "data"
        ]["id"]
        wait_for(lambda: inspect_evidence(invalid_run)["state"] == "Failed")
        failed = inspect_evidence(invalid_run)["attempts"]
        assert (
            failed[-1]["node_id"] == "research" and failed[-1]["error"] == "MODEL_EVIDENCE_MISMATCH"
        )
        assert failed[-1]["output"] is None and all(node["node_id"] != "review" for node in failed)
        assert call("story.manuscriptRead", **target, revision=None)["data"] == manuscript_before
        wait_for(lambda: sessions.workflows.owner is None)
        clean_evidence = True
        clean_run = call(
            "workflow.start",
            **(
                evidence_args
                | {
                    "commandId": str(uuid4()),
                    "definition": research_plan["id"],
                    "styleSkill": None,
                }
            ),
        )["data"]["id"]
        wait_for(lambda: inspect_evidence(clean_run)["state"] == "Reviewing")
        assert control_evidence(clean_run, "accept")["data"]["state"] == "Completed"
        gate_rows = call("runtime.performance", **scope, days=7)["data"]["rows"]
        assert sum(row["researchGateEvaluated"] for row in gate_rows) == 3
        assert sum(row["researchGatePassed"] for row in gate_rows) == 1
        assert call("story.manuscriptRead", **target, revision=None)["data"] == manuscript_before
        applied = call(
            "story.manuscriptSave",
            **target,
            expected=manuscript_before["revision"],
            content="Draft using the harbor register.",
            workflowId=clean_run,
        )["data"]
        assert applied["provenance"]["manifest"]["knowledge_pack"] == {
            "id": knowledge["id"],
            "version": 1,
            "name": "Harbor sources",
        }
        assert call(
            "knowledge.save",
            **scope,
            id=knowledge["id"],
            expected=1,
            commandId=str(uuid4()),
            **(pack_fields | {"enabled": False}),
        )["ok"]
        assert (
            call(
                "story.manuscriptSave",
                **target,
                expected=applied["revision"],
                content="Stale suggested draft.",
                workflowId=clean_run,
            )["error"]
            == "WORKFLOW_SOURCE_CHANGED"
        )
        wait_for(lambda: sessions.workflows.owner is None)
        budget_scope = {"projectId": scope["projectId"]}
        budget = call("budget.project.read", readonly=True, **budget_scope)["data"]
        limit = {"expected": budget["version"], "dailyTokens": budget["usedToday"]}
        assert (
            call("budget.project.save", readonly=True, **budget_scope, **limit)["error"]
            == "FORBIDDEN"
        )
        assert call("budget.project.save", **budget_scope, **limit)["ok"]
        count = len(calls)
        limited_run = call(
            "workflow.start",
            **(
                args
                | fork_scope
                | {
                    "id": fork_chapter["id"],
                    "commandId": str(uuid4()),
                }
            ),
        )["data"]["id"]

        def inspect_limited():
            return call("workflow.read", **fork_scope, runId=limited_run)["data"]

        wait_for(lambda: inspect_limited()["state"] == "Paused")
        assert inspect_limited()["attempts"][-1]["error"] == "WORKFLOW_SHARED_BUDGET"
        assert len(calls) == count
        assert call("budget.project.save", **budget_scope, expected=1, dailyTokens=None)["ok"]
        global_budget = call("budget.global.read", readonly=True)["data"]
        assert call("budget.global.save", expected=0, dailyTokens=global_budget["usedToday"])["ok"]
        controls = {**fork_scope, "runId": limited_run, "action": "resume"}
        wait_for(lambda: sessions.workflows.owner is None)
        assert call("workflow.control", **controls, commandId=str(uuid4()))["ok"]
        wait_for(lambda: inspect_limited()["state"] == "Paused")
        assert len(calls) == count
        assert call("budget.global.save", expected=1, dailyTokens=None)["ok"]
        wait_for(lambda: sessions.workflows.owner is None)

        def restrictions(where, level, expected, denied, *, readonly=False):
            return call(
                "workflow.restrictionsSave",
                **where,
                level=level,
                expected=expected,
                denied=denied,
                readonly=readonly,
            )

        assert (
            restrictions(scope, "author", 0, ["generate_draft"], readonly=True)["error"]
            == "FORBIDDEN"
        )
        assert restrictions(scope, "author", 0, ["apply_canon"])["error"] == "INVALID_REQUEST"
        assert restrictions(fork_scope, "branch", 0, [])["ok"]
        assert (
            call("workflow.restrictionsRead", **(scope | {"branchId": str(uuid4())}))["error"]
            == "NOT_FOUND"
        )
        at_reservation, resume_reservation = Event(), Event()
        reserve = WorkflowStore.reserve

        def wait_before_reservation(self, run, owner, step, attempt, tokens, settled):
            if run == str(limited_run) and step == "write" and not settled:
                at_reservation.set()
                assert resume_reservation.wait(5)
            return reserve(self, run, owner, step, attempt, tokens, settled)

        with monkeypatch.context() as patch:
            patch.setattr(WorkflowStore, "reserve", wait_before_reservation)
            try:
                assert call("workflow.control", **controls, commandId=str(uuid4()))["ok"]
                assert at_reservation.wait(3)
                assert restrictions(scope, "project", 0, ["generate_draft"])["ok"]
                assert restrictions(scope, "author", 0, ["generate_draft"])["ok"]
            finally:
                resume_reservation.set()
        wait_for(
            lambda: inspect_limited()["attempts"][-1]["error"] == "WORKFLOW_CAPABILITY_RESTRICTED"
        )
        assert inspect_limited()["state"] == "Paused"
        assert inspect_limited()["attempts"][-1]["policy"]["decision"] == "DENY"
        assert inspect_limited()["attempts"][-1]["policy"]["restrictedBy"] == ["author", "project"]
        assert len(calls) == count
        attempts = len(inspect_limited()["attempts"])
        wait_for(lambda: sessions.workflows.owner is None)
        assert call("workflow.control", **controls, commandId=str(uuid4()))["ok"]
        wait_for(lambda: inspect_limited()["state"] == "Paused")
        assert len(inspect_limited()["attempts"]) == attempts
        assert restrictions(scope, "author", 1, [])["ok"]
        assert restrictions(scope, "project", 1, [])["ok"]
        scoped = {**fork_scope, "runId": limited_run}
        for level in ("workflow", "task"):
            change = {**scoped, "level": level, "expected": 0, "denied": ["generate_draft"]}
            assert (
                call("workflow.scopedRestrictionsSave", **change, readonly=True)["error"]
                == "FORBIDDEN"
            )
            assert (
                call("workflow.scopedRestrictionsSave", **(change | scope))["error"] == "NOT_FOUND"
            )
            assert call("workflow.scopedRestrictionsSave", **change)["data"][level]["version"] == 1
        assert call("workflow.scopedRestrictionsRead", **(scoped | scope))["error"] == "NOT_FOUND"
        assert restrictions(fork_scope, "branch", 1, ["generate_draft"])["ok"]
        for where, expected in (
            (fork_scope, {"generate_draft": ["branch", "workflow"]}),
            (scope, {}),
        ):
            catalog = call("workflow.catalog", **where, readonly=True)["data"]
            selected_plan = next(
                item for item in catalog if item["id"] == inspect_limited()["definition"]
            )
            assert selected_plan["restrictedCapabilities"] == expected
        assert restrictions(fork_scope, "branch", 2, [])["ok"]
        wait_for(lambda: sessions.workflows.owner is None)
        assert call("workflow.control", **controls, commandId=str(uuid4()))["ok"]
        wait_for(
            lambda: (
                inspect_limited()["attempts"][-1]["policy"].get("restrictedBy")
                == ["workflow", "task"]
            )
        )
        assert inspect_limited()["state"] == "Paused"
        assert len(calls) == count
        for level in ("workflow", "task"):
            assert call(
                "workflow.scopedRestrictionsSave", **scoped, level=level, expected=1, denied=[]
            )["ok"]
        wait_for(lambda: sessions.workflows.owner is None)
        assert call("workflow.control", **controls, commandId=str(uuid4()))["ok"]
        wait_for(lambda: inspect_limited()["state"] == "Reviewing")
        assert len(calls) == count + 2
        assert call("budget.global.read")["data"]["usedToday"] == global_budget["usedToday"] + 100
        wait_for(lambda: sessions.workflows.owner is None)
        assert call(
            "story.save",
            **fork_scope,
            id=fork_chapter["id"],
            expected=1,
            commandId=str(uuid4()),
            draft={
                "kind": "chapter",
                "title": "Revised fork chapter",
                "notes": "",
                "order": 1,
                "references": {},
            },
        )["ok"]
        assert (
            call("workflow.control", **(controls | {"action": "accept"}), commandId=str(uuid4()))[
                "error"
            ]
            == "CONFLICT"
        )
        initial = args | {
            "commandId": str(uuid4()),
            "initialDeniedCapabilities": ["review_draft", "generate_draft"],
        }
        assert (
            call("workflow.start", **(initial | {"initialDeniedCapabilities": ["apply_canon"]}))[
                "error"
            ]
            == "INVALID_REQUEST"
        )
        assert (
            call("workflow.start", **(initial | {"initialDeniedCapabilities": ["review_style"]}))[
                "error"
            ]
            == "INVALID_REQUEST"
        )
        submitted = call("workflow.start", **initial)
        assert submitted["ok"], submitted
        initial_run = submitted["data"]["id"]
        started_scope = {**scope, "runId": initial_run}
        wait_for(lambda: call("workflow.read", **started_scope)["data"]["state"] == "Paused")
        initial_policy = call("workflow.read", **started_scope)["data"]["attempts"][-1]["policy"]
        assert (initial_policy["decision"], initial_policy["restrictedBy"]) == ("DENY", ["task"])
        assert len(calls) == count + 2
        assert call(
            "workflow.scopedRestrictionsSave", **started_scope, level="task", expected=1, denied=[]
        )["ok"]
        assert (
            call(
                "workflow.start",
                **(initial | {"initialDeniedCapabilities": ["generate_draft", "review_draft"]}),
            )["data"]["id"]
            == initial_run
        )
        assert call("workflow.scopedRestrictionsRead", **started_scope)["data"]["task"] == {
            "version": 2,
            "denied": [],
        }
        strict_style = args | {"requireNoStyleFindings": True, "commandId": str(uuid4())}
        assert call("workflow.start", **strict_style)["error"] == "INVALID_REQUEST"
        strict_style_run = call("workflow.start", **strict_style, autoPlan=True)["data"]["id"]
        wait_for(lambda: inspect_evidence(strict_style_run)["state"] == "Reviewing")
        strict_detail = inspect_evidence(strict_style_run)
        assert strict_detail["definition"] == styled_plan["id"]
        assert strict_detail["qualityGates"] == {"continuity": True, "style": False}
        style_rows = call("runtime.performance", **scope, days=7)["data"]["rows"]
        assert sum(row["styleGateEvaluated"] for row in style_rows) == 1
        assert sum(row["styleGatePassed"] for row in style_rows) == 0
        assert control_evidence(strict_style_run, "accept")["error"] == "WORKFLOW_QUALITY"
        assert inspect_evidence(strict_style_run)["state"] == "Reviewing"
        wait_for(lambda: sessions.workflows.owner is None)
        snapshot = call("backup.create")["data"]["id"]
        candidate = (tmp_path / "restored-pack").resolve()
        restore(profile.root / "backups" / str(profile.author), UUID(str(snapshot)), candidate)
        with closing(connect(candidate / DATABASE)) as recovered:
            assert recovered.execute(
                "SELECT definition FROM workflow_runs WHERE id=?", (pending["id"],)
            ).fetchone() == (custom["id"],)
            assert recovered.execute(
                "SELECT version,enabled FROM workflow_packs WHERE id=? ORDER BY version",
                (pack["id"],),
            ).fetchall() == [(1, 1), (2, 0)]
            assert recovered.execute(
                "SELECT project_key,version,daily_tokens FROM workflow_budgets ORDER BY project_key"
            ).fetchall() == [
                ("", 2, None),
                (scope["projectId"], 2, None),
            ]
            assert recovered.execute(
                "SELECT version,denied FROM workflow_restrictions WHERE branch_id=?",
                (fork_scope["branchId"],),
            ).fetchone() == (3, "[]")
            assert recovered.execute(
                "SELECT level,version,denied FROM scoped_workflow_policy WHERE branch_id=? ORDER BY level",
                (fork_scope["branchId"],),
            ).fetchall() == [
                ("task", 2, "[]"),
                ("workflow", 2, "[]"),
            ]
    finally:
        release.set()
        second_release.set()
        research_release.set()
        sessions.close()
