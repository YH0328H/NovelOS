"""End-to-end tests for Chief Director Orchestrator (chat -> auto-fill dispatch -> batch apply)."""

from __future__ import annotations

from json import dumps, loads
from pathlib import Path
from typing import Any
from uuid import uuid4

from novelos_api.desktop_identity import DesktopSessions, Profile, _request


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
    tasks = dispatched["data"]["tasks"]
    assert len(tasks) >= 5
    modules = {t["targetModule"] for t in tasks}
    assert {"lorebook", "swimlane", "memgraph_atom", "memgraph_edge", "draft"} <= modules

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
