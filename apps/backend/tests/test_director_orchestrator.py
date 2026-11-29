"""End-to-end tests for Chief Director Orchestrator (chat -> auto-fill dispatch -> batch apply)."""

from __future__ import annotations

from json import dumps, loads
from pathlib import Path
from typing import Any
from uuid import uuid4

from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.director_orchestrator import evaluate_delivery_gate


def test_director_dispatch_and_batch_apply_populates_all_modules_without_touching_canon(
    tmp_path: Path,
) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)

    def rpc(op: str, **values: object) -> dict[str, Any]:
        res = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": token,
                "request": {"op": op, **values},
            },
            None,
        )
        parsed: dict[str, Any] = loads(dumps(res, default=str))
        return parsed

    project = rpc("project.create", commandId=str(uuid4()), name="DirectorBook")["data"]
    scope = {"projectId": project["project_id"], "branchId": project["branch_id"]}

    dispatched = rpc(
        "director.dispatch",
        **scope,
        brief="「林烬」在赛博长安城修表，发现拨慢怀表可回溯一分钟，幕后组织「司天监」正在收割时间裂缝。",
    )
    assert dispatched["ok"], dispatched
    assert dispatched["data"]["deliveryGate"]["status"] == "GREEN"
    contract = dispatched["data"]["contract"]
    assert "林烬" in contract["goal"]
    assert contract["scope"] and contract["constraints"] and contract["successCriteria"]
    tasks = dispatched["data"]["tasks"]
    assert len(tasks) >= 5
    modules = {t["targetModule"] for t in tasks}
    assert {"lorebook", "swimlane", "memgraph_atom", "memgraph_edge", "draft"} <= modules
    draft = next(task for task in tasks if task["targetModule"] == "draft")
    assert draft["writeFields"]["content"] == draft["payload"]["content"].strip()
    assert all(task["writeFields"]["status"] == "provisional" for task in tasks if task["targetModule"].startswith("memgraph_"))
    assert rpc("lorebook.list", **scope)["data"] == []
    assert rpc("director.apply", **{**scope, "branchId": str(uuid4())}, tasks=[draft]) == {
        "ok": False, "error": "NOT_FOUND",
    }
    assert rpc("director.apply", **scope, tasks=[tasks[0], {
        "title": "非法任务", "targetModule": "canon", "payload": {"title": "正史"},
    }])["ok"] is False
    assert rpc("lorebook.list", **scope)["data"] == []

    applied = rpc("director.apply", **scope, tasks=tasks)
    assert applied["ok"], applied
    assert applied["data"]["totalApplied"] == len(tasks)
    assert applied["data"]["counts"]["lorebook"] >= 1
    assert applied["data"]["counts"]["swimlane"] >= 1
    assert applied["data"]["counts"]["memgraph_atom"] >= 1
    assert applied["data"]["counts"]["memgraph_edge"] >= 1
    assert applied["data"]["counts"]["draft"] >= 1

    # Verify target modules are actually populated
    assert len(rpc("lorebook.list", **scope)["data"]) >= 1
    assert len(rpc("timeline.swimlane", **scope)["data"]["beats"]) >= 1
    assert len(rpc("memgraph.atomsList", **scope)["data"]) >= 1
    assert len(rpc("memgraph.edgesList", **scope)["data"]) >= 1

    # Verify protected Canon was NEVER bypassed
    assert rpc("proposal.list", **scope)["data"] == []


def test_delivery_gate_rejects_empty_tasks_and_unsafe_targets() -> None:
    assert evaluate_delivery_gate([])["status"] == "RED"
    for task, check_id in [
        ({"title": "  ", "targetModule": "draft", "payload": {"content": "正文"}}, "non_empty_tasks"),
        ({"title": "草稿", "targetModule": "draft", "payload": {}}, "non_empty_tasks"),
        ({"title": "正史", "targetModule": "canon", "payload": {"content": "正文"}}, "canon_boundary_safe"),
    ]:
        gate = evaluate_delivery_gate([task])
        assert gate["status"] == "RED"
        assert any(check["id"] == check_id and not check["passed"] for check in gate["checks"])


def test_delivery_gate_warns_when_swimlane_has_no_wikilink() -> None:
    gate = evaluate_delivery_gate([
        {"title": "泳道", "targetModule": "swimlane", "payload": {"summary": "无双链"}},
        {"title": "草稿", "targetModule": "draft", "payload": {"content": "[[仅正文有双链]]"}},
    ])
    assert gate["status"] == "YELLOW"
    assert [check["id"] for check in gate["checks"] if not check["passed"]] == ["wikilink_continuity"]
