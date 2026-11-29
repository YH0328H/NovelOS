"""Tests for Phase B: Prefix-Cache 3-tier dynamic compaction, multi-turn threads, and 4-state HITL."""

from pathlib import Path
from typing import Any
from uuid import uuid4

from novelos_api.context_compactor import (
    TurnRecord,
    build_static_prefix,
    plan_compacted_prompt,
)
from novelos_api.desktop_identity import DesktopSessions, Profile, _request


def test_static_prefix_is_byte_stable_and_three_tier_compaction_triggers() -> None:
    p1, h1 = build_static_prefix(
        agent_system_prompt="You are Writer.",
        canon_summary="Hero is Lin.",
        permissions_summary="readCanon=允许",
    )
    p2, h2 = build_static_prefix(
        agent_system_prompt="You are Writer.",
        canon_summary="Hero is Lin.",
        permissions_summary="readCanon=允许",
    )
    assert p1 == p2
    assert h1 == h2

    turns = [
        TurnRecord(id="t1", seq=1, role="tool", content="X" * 1800, token_count=1200, is_tool_output=True),
        TurnRecord(id="t2", seq=2, role="user", content="A" * 2400, token_count=1600),
        TurnRecord(id="t3", seq=3, role="assistant", content="B" * 2400, token_count=1600),
        TurnRecord(id="t4", seq=4, role="user", content="Recent 1", token_count=20),
        TurnRecord(id="t5", seq=5, role="assistant", content="Recent 2", token_count=20),
    ]
    planned = plan_compacted_prompt(
        static_prefix=p1,
        prefix_hash=h1,
        turns=turns,
        latest_checkpoint_summary=None,
        context_limit=4096,
        keep_recent_turns=2,
    )
    assert planned.tier_applied in ("tier2_auto", "tier3_recommended")
    assert "t1" in planned.micro_compacted_ids
    assert set(planned.cold_tail_ids) == {"t1", "t2", "t3"}
    assert planned.checkpoint_summary is not None
    assert planned.messages[-1]["content"] == "Recent 2"


def test_conversation_rpc_lifecycle_compaction_and_archive_guard(tmp_path: Path) -> None:
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    token, _ = sessions.issue("main", None)

    def rpc(op: str, **fields: object) -> dict[str, Any]:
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
        agents_res = rpc("chat.agents")
        assert agents_res["ok"] is True
        assert len(agents_res["data"]) == 6

        created = rpc("project.create", name="长对话测试作品", commandId=str(uuid4()))
        assert created["ok"] is True
        project_id = str(created["data"]["project_id"])
        branch_id = str(created["data"]["branch_id"])
        scope = {"projectId": project_id, "branchId": branch_id}

        t_res = rpc("chat.threadCreate", **scope, title="主线推演", agentRole="world")
        assert t_res["ok"] is True
        thread_id = t_res["data"]["id"]

        listed = rpc("chat.threadList", **scope)
        assert listed["ok"] is True
        assert len(listed["data"]) == 1

        sent = rpc("chat.send", **scope, threadId=thread_id, content="请帮我检查第一章世界观设定")
        assert sent["ok"] is True
        assert len(sent["data"]["turns"]) == 2
        assert sent["data"]["turns"][1]["role"] == "assistant"

        compacted = rpc("chat.compact", **scope, threadId=thread_id, keepRecent=1)
        assert compacted["ok"] is True
        assert len(compacted["data"]["checkpoints"]) == 1
        cp_id = compacted["data"]["checkpoints"][0]["id"]

        edited = rpc(
            "chat.checkpointEdit",
            **scope,
            threadId=thread_id,
            checkpointId=cp_id,
            summary="作者精简后的阶段检查点摘要",
        )
        assert edited["ok"] is True
        assert edited["data"]["checkpoints"][0]["summary"] == "作者精简后的阶段检查点摘要"

        # Archived project write denial negative test
        archived = rpc(
            "project.archive",
            projectId=project_id,
            expected=1,
            confirmed=True,
            commandId=str(uuid4()),
        )
        assert archived["ok"] is True
        denied = rpc("chat.threadCreate", **scope, title="归档后禁止写入", agentRole="writer")
        assert denied["ok"] is False
        assert denied["error"] == "FORBIDDEN"
    finally:
        sessions.close()


def test_thread_fork_isolates_future_turns_and_rejects_cross_branch(tmp_path: Path) -> None:
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    token, _ = sessions.issue("main", None)

    def rpc(op: str, **fields: object) -> dict[str, Any]:
        return _request(sessions, {"op": "workspace", "window": "main", "credential": token,
                                  "request": {"op": op, **fields}})

    def scoped_project(name: str) -> dict[str, str]:
        project = rpc("project.create", name=name, commandId=str(uuid4()))["data"]
        return {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}

    try:
        scope = scoped_project("分叉测试")
        source = rpc("chat.threadCreate", **scope, title="主线", agentRole="world",
                     permissions={"autoCompact": False}, contextLimit=8192)["data"]
        tid = source["id"]
        assert rpc("chat.send", **scope, threadId=tid, content="共同开篇", citations=["引文"])["ok"]
        assert rpc("chat.send", **scope, threadId=tid, content="仅原线程的后续")["ok"]
        original = rpc("chat.compact", **scope, threadId=tid, keepRecent=1)["data"]
        assert original["turns"][0]["compactedIntoId"] is not None

        fork = rpc("chat.threadFork", **scope, threadId=tid, upToSeq=2)["data"]
        assert fork["id"] != tid and fork["title"] == "主线（分支 #2）"
        for key in ("agentRole", "permissions", "contextLimit"):
            assert fork[key] == source[key]
        copied = rpc("chat.threadRead", **scope, threadId=fork["id"])["data"]
        assert copied["checkpoints"] == []
        assert len(copied["turns"]) == 2
        for before, after in zip(original["turns"][:2], copied["turns"], strict=True):
            assert after["id"] != before["id"]
            assert after == {**before, "id": after["id"], "compactedIntoId": None}

        assert rpc("chat.send", **scope, threadId=fork["id"], content="仅新线程的后续")["ok"]
        assert rpc("chat.send", **scope, threadId=tid, content="原线程继续")["ok"]
        for thread_id, expected in (
            (tid, ["共同开篇", "仅原线程的后续", "原线程继续"]),
            (fork["id"], ["共同开篇", "仅新线程的后续"]),
        ):
            turns = rpc("chat.threadRead", **scope, threadId=thread_id)["data"]["turns"]
            assert [turn["content"] for turn in turns if turn["role"] == "user"] == expected

        branch = rpc("branch.create", projectId=scope["projectId"], name="其他分支",
                     expected=1, commandId=str(uuid4()))["data"]
        other_branch = {**scope, "branchId": str(branch["branch_id"])}
        for foreign in (other_branch, scoped_project("其他作品")):
            assert rpc("chat.threadFork", **foreign, threadId=tid, upToSeq=2) == {
                "ok": False, "error": "NOT_FOUND"}
            assert rpc("chat.threadList", **foreign)["data"] == []

        assert rpc("project.archive", projectId=scope["projectId"], expected=1,
                   confirmed=True, commandId=str(uuid4()))["ok"]
        assert rpc("chat.threadFork", **scope, threadId=tid, upToSeq=2) == {
            "ok": False, "error": "FORBIDDEN"}
    finally:
        sessions.close()
