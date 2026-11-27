"""Tests for Phase C: Recursive Lorebook, Graphiti temporal edges, HippoRAG recall, DOCX RAG, and stdio MCP."""

import base64
import io
import zipfile
from pathlib import Path
from typing import Any
from uuid import uuid4

from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.lorebook_engine import LorebookEntry, activate_lorebook


def _make_minimal_docx(paragraphs: list[str]) -> bytes:
    buf = io.BytesIO()
    body = "".join(f"<w:p><w:r><w:t>{p}</w:t></w:r></w:p>" for p in paragraphs)
    xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{body}</w:body></w:document>"
    )
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", xml.encode("utf-8"))
    return buf.getvalue()


def test_recursive_lorebook_cascades_and_prevents_cycles() -> None:
    entries = [
        LorebookEntry(
            id="e1",
            title="玄铁匕首",
            keys=("玄铁匕首",),
            secondary_keys=(),
            logic="OR",
            scan_depth=4,
            recursive_enabled=True,
            priority=100,
            token_budget=500,
            content="这把断刃铸有暗鸦结社的徽记。",
            enabled=True,
            updated_at="",
        ),
        LorebookEntry(
            id="e2",
            title="暗鸦结社",
            keys=("暗鸦结社",),
            secondary_keys=(),
            logic="OR",
            scan_depth=4,
            recursive_enabled=True,
            priority=90,
            token_budget=500,
            content="暗鸦结社的信物正是玄铁匕首，受命于北境司。",
            enabled=True,
            updated_at="",
        ),
        LorebookEntry(
            id="e3",
            title="北境司",
            keys=("北境司",),
            secondary_keys=(),
            logic="OR",
            scan_depth=4,
            recursive_enabled=True,
            priority=80,
            token_budget=500,
            content="北境司掌管边关谍报。",
            enabled=True,
            updated_at="",
        ),
    ]
    res = activate_lorebook(entries, "林越从怀中抽出了玄铁匕首。", max_depth=3, total_token_budget=4096)
    ids = [item["id"] for item in res["activated"]]
    assert ids == ["e1", "e2", "e3"]
    assert [item["depth"] for item in res["activated"]] == [0, 1, 2]


def test_phase_c_rpc_lorebook_temporal_graph_rag_and_mcp(tmp_path: Path) -> None:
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
        created = rpc("project.create", name="百万字记忆测试", commandId=str(uuid4()))["data"]
        scope = {"projectId": str(created["project_id"]), "branchId": str(created["branch_id"])}

        # 1. Lorebook CRUD + recursive simulation
        lb1 = rpc(
            "lorebook.save",
            **scope,
            title="青铜怀表",
            keys=["青铜怀表"],
            content="青铜怀表属于雾港钟表师公会。",
        )
        lb2 = rpc(
            "lorebook.save",
            **scope,
            title="雾港钟表师公会",
            keys=["雾港钟表师公会"],
            content="公会地下藏着时间锚点。",
        )
        assert lb1["ok"] and lb2["ok"]
        sim = rpc("lorebook.activate", **scope, sampleText="他在桌上放下一枚青铜怀表。")
        assert sim["ok"] and len(sim["data"]["activated"]) == 2

        # 2. Temporal memory graph: bi-temporal validity + 2-hop HippoRAG recall
        e1 = rpc(
            "memgraph.edgeSave",
            **scope,
            sourceEntity="林越",
            relation="持有",
            targetEntity="青铜怀表",
            validFromChapter=1,
        )
        e2 = rpc(
            "memgraph.edgeSave",
            **scope,
            sourceEntity="青铜怀表",
            relation="属于",
            targetEntity="雾港钟表师公会",
            validFromChapter=1,
        )
        assert e1["ok"] and e2["ok"]
        # Invalidate e1 at chapter 8 without deleting historical truth
        inv = rpc("memgraph.edgeInvalidate", **scope, id=e1["data"]["id"], validToChapter=8)
        assert inv["ok"] and inv["data"]["validToChapter"] == 8

        # At chapter 5: 2-hop recall from 林越 reaches 雾港钟表师公会
        rec5 = rpc("memgraph.recall", **scope, seedEntities=["林越"], chapterNum=5, maxHops=2)
        assert rec5["ok"] and len(rec5["data"]["edges"]) == 2
        # At chapter 12: e1 has expired, so 林越 no longer connects to 青铜怀表
        rec12 = rpc("memgraph.recall", **scope, seedEntities=["林越"], chapterNum=12, maxHops=2)
        assert rec12["ok"] and len(rec12["data"]["edges"]) == 0

        # 3. Drop-in DOCX RAG import & search
        docx_bytes = _make_minimal_docx(["雾港钟表师公会成立于第三纪元，核心秘密是时间锚点。"])
        imp = rpc(
            "rag.docImport",
            **scope,
            filename="world_notes.docx",
            contentBase64=base64.b64encode(docx_bytes).decode("ascii"),
        )
        assert imp["ok"] and imp["data"]["format"] == "docx" and imp["data"]["chunkCount"] == 1
        hits = rpc("rag.search", **scope, query="时间锚点", topK=5)
        assert hits["ok"] and len(hits["data"]) == 1
        assert hits["data"][0]["filename"] == "world_notes.docx"

        # 4. stdio MCP server config persistence
        mcp = rpc(
            "mcp.serverSave",
            **scope,
            name="本地文件 MCP",
            transport="stdio",
            command="python",
            args=["-m", "my_mcp"],
        )
        assert mcp["ok"] and mcp["data"]["transport"] == "stdio"
        listed = rpc("mcp.serverList", **scope)
        assert listed["ok"] and len(listed["data"]) == 1
    finally:
        sessions.close()
