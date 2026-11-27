"""Phase D end-to-end IPC & security negative tests:
Braindump, Swimlane Timeline + [[Backlinks]], Scoped Cowork Sync, and SKILL.md registry.
"""

from __future__ import annotations

from json import dumps, loads
from pathlib import Path
from typing import Any
from uuid import uuid4

from novelos_api.desktop_identity import DesktopSessions, Profile, _request


def _make_rpc(tmp_path: Path):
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

    project = rpc("project.create", commandId=str(uuid4()), name="PhaseD")["data"]
    scope = {"projectId": project["project_id"], "branchId": project["branch_id"]}
    return rpc, scope


def test_braindump_offline_generate_and_adopt(tmp_path: Path) -> None:
    rpc, scope = _make_rpc(tmp_path)
    gen = rpc(
        "braindump.generate",
        **scope,
        rawIdea="「林烬」在赛博长安城发现时间裂缝，每次回溯都会遗忘一名亲友。暗中操控钟楼的组织正在收割记忆。",
        targets=["outline", "characters", "world", "plotlines"],
    )
    assert gen["ok"], gen
    assert gen["data"]["provider"] == "local-heuristic"
    assert len(gen["data"]["items"]) >= 4

    adopted = rpc("braindump.adopt", **scope, items=gen["data"]["items"])
    assert adopted["ok"], adopted
    assert adopted["data"]["adoptedCount"] == len(gen["data"]["items"])
    assert adopted["data"]["createdBeats"] >= 1
    assert adopted["data"]["createdLoreEntries"] >= 1

    # Verify Canon was NOT touched directly
    proposals = rpc("proposal.list", **scope)
    assert proposals["ok"] and proposals["data"] == []


def test_swimlane_timeline_beats_and_wikilink_backlinks(tmp_path: Path) -> None:
    rpc, scope = _make_rpc(tmp_path)
    b1 = rpc(
        "timeline.saveBeat",
        **scope,
        trackId="main",
        trackName="主线剧情",
        chapterIndex=1,
        title="钟楼初遇 [[林烬]]",
        summary="主角在 [[大雁塔时间裂缝]] 拾得青铜怀表。",
        tension=4,
    )
    assert b1["ok"], b1
    b2 = rpc(
        "timeline.saveBeat",
        **scope,
        trackId="sub-plot",
        trackName="暗线伏笔",
        chapterIndex=3,
        title="怀表失窃",
        summary="暗线人物追踪 [[林烬]] 与青铜怀表。",
        tension=5,
    )
    assert b2["ok"], b2

    board = rpc("timeline.swimlane", **scope)["data"]
    assert len(board["beats"]) == 2
    assert "林烬" in board["backlinks"]
    assert len(board["backlinks"]["林烬"]) == 2
    assert "大雁塔时间裂缝" in board["backlinks"]

    deleted = rpc("timeline.deleteBeat", **scope, id=b1["data"]["id"])
    assert deleted["ok"]
    board2 = rpc("timeline.swimlane", **scope)["data"]
    assert len(board2["beats"]) == 1
    assert board2["beats"][0]["id"] == b2["data"]["id"]


def test_cowork_sync_and_path_security(tmp_path: Path) -> None:
    rpc, scope = _make_rpc(tmp_path)
    # Negative security test: reject filesystem root
    bad = rpc("cowork.mount", **scope, label="root", directoryPath=str(Path(tmp_path.anchor)))
    assert not bad["ok"]

    sync_dir = tmp_path / "manuscripts"
    sync_dir.mkdir()
    (sync_dir / "ch01.md").write_text("# 第一章 雾夜\n\n长安落雪。", encoding="utf-8")

    mounted = rpc("cowork.mount", **scope, label="本地书稿", directoryPath=str(sync_dir))
    assert mounted["ok"], mounted
    mid = mounted["data"]["id"]

    scan1 = rpc("cowork.scan", **scope, id=mid)["data"]
    assert len(scan1["files"]) == 1
    assert scan1["files"][0]["status"] == "local_only"

    imp = rpc("cowork.import", **scope, id=mid, filenames=["ch01.md"])
    assert imp["ok"], imp
    assert imp["data"]["importedCount"] == 1

    exp = rpc("cowork.export", **scope, id=mid)
    assert exp["ok"], exp
    assert exp["data"]["exportedCount"] == 1

    unm = rpc("cowork.unmount", **scope, id=mid)
    assert unm["ok"]
    assert rpc("cowork.listMounts", **scope)["data"] == []


def test_skill_markdown_import_export_and_security(tmp_path: Path) -> None:
    rpc, scope = _make_rpc(tmp_path)
    listing = rpc("skills.list", **scope)["data"]
    assert len(listing["templates"]) >= 4

    tpl_exp = rpc("skills.exportMarkdown", **scope, id="tpl:golden-three-chapters")["data"]
    assert tpl_exp["filename"].endswith(".SKILL.md")
    assert "黄金三章开篇检视" in tpl_exp["markdown"]

    # Negative security test: reject exec/shell frontmatter
    bad = rpc(
        "skills.importMarkdown",
        **scope,
        markdown="---\nname: bad\nexec: rm -rf /\n---\nbody",
    )
    assert not bad["ok"]

    saved = rpc(
        "skills.importMarkdown",
        **scope,
        markdown=(
            "---\nslug: wuxia-combat\nname: 武侠打斗镜头\ndescription: 强化招式拆解与节奏\n"
            "agent_role: writer\ntriggers: [打斗, 剑法]\n---\n\n# 招式描写要点\n短句为主。"
        ),
    )
    assert saved["ok"], saved
    assert saved["data"]["slug"] == "wuxia-combat"

    exported = rpc("skills.exportMarkdown", **scope, id=saved["data"]["id"])["data"]
    assert "wuxia-combat" in exported["markdown"]

    deleted = rpc("skills.delete", **scope, id=saved["data"]["id"])
    assert deleted["ok"]
    assert rpc("skills.list", **scope)["data"]["custom"] == []
