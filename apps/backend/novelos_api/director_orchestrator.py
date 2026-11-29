"""Chief Director Orchestrator: discuss freely in chat, then dispatch specialized agents
to auto-populate Lorebook, Swimlane Timeline, Temporal Memory Graph, and Chapter Drafts
with one-click author review & approval (zero manual form filling; never bypasses Canon approval).
"""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import text

from novelos_api.core.database import Database
from novelos_api.creative_ecosystem import SwimlaneTimelineService, _extract_json_block
from novelos_api.lorebook_engine import LorebookService
from novelos_api.model_channels import ChannelProvider
from novelos_api.project_domain.model import Forbidden, Grant, Principal
from novelos_api.temporal_memory import MemoryGraphService

_AGENT_LABELS: dict[str, str] = {
    "world": "世界设定官",
    "character": "人物导演",
    "plot": "剧情策划",
    "memory": "记忆管理员",
    "writer": "执笔写手",
}

_MODULE_LABELS: dict[str, str] = {
    "lorebook": "递归世界书",
    "swimlane": "多线泳道时间轴",
    "memgraph_atom": "分层记忆原子",
    "memgraph_edge": "人物/势力时序图谱",
    "draft": "章节正文草稿",
}


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _heuristic_dispatch(brief: str) -> list[dict[str, Any]]:
    """Deterministic multi-agent structured auto-fill when offline or no model is configured."""
    cleaned = brief.strip()
    sentences = [
        s.strip()
        for s in re.split(r"[。！？!?；;\n]+", cleaned)
        if s.strip() and len(s.strip()) >= 4
    ]
    core = sentences[0] if sentences else cleaned[:80]
    bracketed = re.findall(r"「([^」]{2,10})」|【([^】]{2,10})】", cleaned)
    entities = [a or b for a, b in bracketed if (a or b)]
    protagonist = entities[0] if entities else "主角"
    antagonist = entities[1] if len(entities) > 1 else "幕后势力"

    tasks: list[dict[str, Any]] = [
        {
            "id": f"dir-{uuid4().hex[:8]}",
            "agentRole": "world",
            "agentName": _AGENT_LABELS["world"],
            "targetModule": "lorebook",
            "moduleLabel": _MODULE_LABELS["lorebook"],
            "title": f"世界观核心规则 · {core[:18]}",
            "summary": f"自动提取世界底层规则与代价机制，并配置触发关键词 [{protagonist}, 世界规则]。",
            "payload": {
                "title": f"世界规则：{core[:24]}",
                "keys": [protagonist, core[:8]],
                "secondaryKeys": [],
                "logic": "OR",
                "scanDepth": 4,
                "recursiveEnabled": True,
                "priority": 95,
                "tokenBudget": 600,
                "content": f"核心设定：{cleaned[:400]}\n\n约束：任何超常能力或规则都必须伴随清晰代价。",
                "enabled": True,
            },
        },
        {
            "id": f"dir-{uuid4().hex[:8]}",
            "agentRole": "character",
            "agentName": _AGENT_LABELS["character"],
            "targetModule": "lorebook",
            "moduleLabel": _MODULE_LABELS["lorebook"],
            "title": f"人物档案 · {protagonist}",
            "summary": f"为「{protagonist}」生成人物核心驱动力、弱点与关键词触发卡。",
            "payload": {
                "title": f"人物：{protagonist}",
                "keys": [protagonist],
                "secondaryKeys": [],
                "logic": "OR",
                "scanDepth": 4,
                "recursiveEnabled": True,
                "priority": 100,
                "tokenBudget": 500,
                "content": (
                    f"角色名：{protagonist}\n"
                    f"开篇处境：{core}\n"
                    "核心目标：在代价失控前查明真相并保护珍视之人。\n"
                    "性格底色：克制、敏锐，但在触及底线时极具决断力。"
                ),
                "enabled": True,
            },
        },
        {
            "id": f"dir-{uuid4().hex[:8]}",
            "agentRole": "character",
            "agentName": _AGENT_LABELS["character"],
            "targetModule": "memgraph_edge",
            "moduleLabel": _MODULE_LABELS["memgraph_edge"],
            "title": f"关系图谱 · {protagonist} ⇄ {antagonist}",
            "summary": "建立第 1 章起生效的初始阵营对立/牵制时序关系边。",
            "payload": {
                "sourceEntity": protagonist,
                "relation": "暗中对抗 / 追查线索",
                "targetEntity": antagonist,
                "validFromChapter": 1,
                "evidence": core[:160],
                "status": "provisional",
            },
        },
        {
            "id": f"dir-{uuid4().hex[:8]}",
            "agentRole": "plot",
            "agentName": _AGENT_LABELS["plot"],
            "targetModule": "swimlane",
            "moduleLabel": _MODULE_LABELS["swimlane"],
            "title": f"第 1 章主线节拍 · {core[:20]}",
            "summary": f"在主线泳道第 1 章落位开篇钩子，并绑定 [[{protagonist}]] 双链。",
            "payload": {
                "trackId": "main",
                "trackName": "主线剧情",
                "trackColor": "#6366f1",
                "chapterIndex": 1,
                "actLabel": "第 1 章",
                "title": f"异变启程：[[{protagonist}]]",
                "summary": f"{core}。章末留下指向 [[{antagonist}]] 的首个异常线索。",
                "tension": 4,
                "status": "planned",
            },
        },
        {
            "id": f"dir-{uuid4().hex[:8]}",
            "agentRole": "plot",
            "agentName": _AGENT_LABELS["plot"],
            "targetModule": "swimlane",
            "moduleLabel": _MODULE_LABELS["swimlane"],
            "title": f"第 2 章暗线伏笔 · {antagonist}",
            "summary": f"在暗线泳道第 2 章埋设镜像伏笔，与 [[{protagonist}]] 建立反链。",
            "payload": {
                "trackId": "sub-plot",
                "trackName": "暗线伏笔",
                "trackColor": "#f59e0b",
                "chapterIndex": 2,
                "actLabel": "第 2 章",
                "title": f"暗潮涌动：[[{antagonist}]]",
                "summary": f"[[{antagonist}]] 察觉异常波动，开始对 [[{protagonist}]] 所在区域收网。",
                "tension": 3,
                "status": "planned",
            },
        },
        {
            "id": f"dir-{uuid4().hex[:8]}",
            "agentRole": "memory",
            "agentName": _AGENT_LABELS["memory"],
            "targetModule": "memgraph_atom",
            "moduleLabel": _MODULE_LABELS["memgraph_atom"],
            "title": "核心创作铁律（Core Memory）",
            "summary": "固化本次讨论确定的基调、核心矛盾与不可违背约束。",
            "payload": {
                "tier": "core",
                "title": f"核心设定约束 · {protagonist}",
                "content": cleaned[:600],
                "tags": [protagonist, "核心设定", "总导演派单"],
                "chapterNum": 1,
                "status": "provisional",
            },
        },
        {
            "id": f"dir-{uuid4().hex[:8]}",
            "agentRole": "writer",
            "agentName": _AGENT_LABELS["writer"],
            "targetModule": "draft",
            "moduleLabel": _MODULE_LABELS["draft"],
            "title": f"第一章草稿 · {core[:18]}",
            "summary": "基于本次讨论自动起草第一章开篇正文草稿（不直接改动正史）。",
            "payload": {
                "title": f"第一章 {core[:18]}",
                "content": (
                    f"# 第一章 {core[:18]}\n\n"
                    f"{core}。\n\n"
                    f"{protagonist}停下手里的动作，听见远处传来异样的声响——那不是寻常夜晚该有的动静。"
                    f"关于{antagonist}的传闻，似乎正在这一刻变成触手可及的现实。\n\n"
                    "（以上为总导演派发执笔写手生成的开篇草稿，可在写作台继续扩写或润色。）"
                ),
            },
        },
    ]
    return tasks


class DirectorOrchestrator:
    """Chief Director that turns a freeform conversation into ready-to-apply multi-agent artifacts."""

    def __init__(self, db: Database, principal: Principal, grant: Grant) -> None:
        if grant.project_id is None or grant.branch_id is None:
            raise Forbidden()
        self._db = db
        self._principal = principal
        self._grant = grant
        self._author_id = str(principal.author_id)
        self._project_id = str(grant.project_id)
        self._branch_id = str(grant.branch_id)

    def _collect_brief(self, brief: str, thread_id: str | None) -> str:
        parts: list[str] = []
        if thread_id:
            with self._db.session() as session:
                rows = session.execute(
                    text(
                        "SELECT role, content FROM conversation_turns "
                        "WHERE author_id=:a AND thread_id=:tid "
                        "ORDER BY seq ASC LIMIT 24"
                    ),
                    {"a": self._author_id, "tid": thread_id},
                ).fetchall()
            for r in rows:
                role_name = "作者" if str(r[0]) == "user" else "助手"
                parts.append(f"{role_name}：{str(r[1])[:800]}")
        if brief.strip():
            parts.append(f"作者最新指令：{brief.strip()}")
        combined = "\n\n".join(parts).strip()
        if not combined:
            raise ValueError("请先在对话框里聊几句你的故事想法，或直接输入创作指令")
        return combined

    def dispatch(
        self,
        *,
        brief: str = "",
        thread_id: str | None = None,
        provider: ChannelProvider | None = None,
    ) -> dict[str, Any]:
        combined = self._collect_brief(brief, thread_id)
        provider_used = "local-orchestrator"
        model_used = "offline-director-planner"
        tasks: list[dict[str, Any]] | None = None

        if provider is not None:
            try:
                prompt = (
                    "你是长篇小说「总导演主控 Agent」。请根据与作者的讨论记录，一次性将工作分配给 5 位专家"
                    "（world 世界设定官、character 人物导演、plot 剧情策划、memory 记忆管理员、writer 执笔写手），"
                    "并直接替他们填好各模块的完整结构化字段，让作者无需手填任何表单。\n\n"
                    "仅输出严格 JSON 对象：\n"
                    '{"directorNote":"一句话总结分工方案","tasks":['
                    '{"agentRole":"world|character|plot|memory|writer",'
                    '"targetModule":"lorebook|swimlane|memgraph_atom|memgraph_edge|draft",'
                    '"title":"卡片标题","summary":"一句话说明填了什么",'
                    '"payload":{...}}]}\n\n'
                    "各 targetModule 的 payload 必填字段：\n"
                    "- lorebook: {title, keys:[...], content, priority:90, logic:'OR', recursiveEnabled:true}\n"
                    "- swimlane: {trackId:'main'|'sub-plot'|'character'|'world', trackName, chapterIndex:1, title, summary, tension:1..5}\n"
                    "- memgraph_atom: {tier:'core'|'recall', title, content, tags:[...], chapterNum:1}\n"
                    "- memgraph_edge: {sourceEntity, relation, targetEntity, validFromChapter:1, evidence}\n"
                    "- draft: {title, content}\n\n"
                    "要求：产出 5-8 张高质量任务卡片，覆盖世界书、人物、泳道节拍（可用 [[实体名]] 双链）、记忆与开篇草稿。\n\n"
                    f"讨论记录：\n{combined[:8000]}"
                )
                resp = provider.chat(
                    system_text="你是 NovelOS 总导演主控，只输出合法 JSON，不输出任何多余说明。",
                    messages=[{"role": "user", "content": prompt}],
                    max_output_tokens=2800,
                )
                parsed = _extract_json_block(resp.text)
                raw_tasks = parsed.get("tasks") if parsed else None
                if isinstance(raw_tasks, list) and raw_tasks:
                    normalized: list[dict[str, Any]] = []
                    for entry in raw_tasks[:12]:
                        if not isinstance(entry, dict):
                            continue
                        role = str(entry.get("agentRole", "writer"))
                        if role not in _AGENT_LABELS:
                            role = "writer"
                        mod = str(entry.get("targetModule", "lorebook"))
                        if mod not in _MODULE_LABELS:
                            continue
                        payload = entry.get("payload")
                        if not isinstance(payload, dict):
                            continue
                        title = str(entry.get("title") or payload.get("title") or "自动生成项").strip()[:100]
                        summary = str(entry.get("summary") or "").strip()[:300]
                        normalized.append(
                            {
                                "id": f"dir-{uuid4().hex[:8]}",
                                "agentRole": role,
                                "agentName": _AGENT_LABELS[role],
                                "targetModule": mod,
                                "moduleLabel": _MODULE_LABELS[mod],
                                "title": title,
                                "summary": summary or f"由{_AGENT_LABELS[role]}自动填写至{_MODULE_LABELS[mod]}",
                                "payload": payload,
                            }
                        )
                    if normalized:
                        tasks = normalized
                        provider_used = provider.config.name
                        model_used = provider.model
                        director_note = str(parsed.get("directorNote") or "") if parsed else ""
                    else:
                        director_note = ""
                else:
                    director_note = ""
            except Exception:  # noqa: BLE001
                tasks = None
                director_note = ""
        else:
            director_note = ""

        if tasks is None:
            tasks = _heuristic_dispatch(combined)
            director_note = "已根据你的讨论自动分工给 5 位专家 Agent 并预填好全部字段，勾选后即可一键入库。"

        return {
            "directorNote": director_note
            or "总导演已协调各专家填写完毕，请勾选需要入库的成果（零手填，且不直接修改正史）。",
            "provider": provider_used,
            "model": model_used,
            "tasks": tasks,
        }

    def apply(self, tasks: list[dict[str, Any]]) -> dict[str, Any]:
        """Auto-fill all approved agent outputs into their target modules (never writes Canon)."""
        if not tasks:
            raise ValueError("请至少勾选一项专家成果再入库")

        lorebook = LorebookService(self._db, self._principal, self._grant)
        swimlane = SwimlaneTimelineService(self._db, self._principal, self._grant)
        memgraph = MemoryGraphService(self._db, self._principal, self._grant)

        counts = {
            "lorebook": 0,
            "swimlane": 0,
            "memgraph_atom": 0,
            "memgraph_edge": 0,
            "draft": 0,
        }
        applied_items: list[dict[str, str]] = []
        now = _now_iso()

        for task in tasks[:30]:
            mod = str(task.get("targetModule", ""))
            payload = task.get("payload")
            if not isinstance(payload, dict):
                continue

            if mod == "lorebook":
                title = str(payload.get("title") or task.get("title") or "未命名词条").strip()[:120]
                raw_keys = payload.get("keys")
                keys = (
                    [str(k).strip() for k in raw_keys if str(k).strip()]
                    if isinstance(raw_keys, list)
                    else []
                )
                if not keys:
                    keys = [title[:12]]
                lorebook.save_entry(
                    {
                        "title": title,
                        "keys": keys,
                        "secondaryKeys": [],
                        "logic": str(payload.get("logic") or "OR"),
                        "scanDepth": int(payload.get("scanDepth") or 4),
                        "recursiveEnabled": bool(payload.get("recursiveEnabled", True)),
                        "priority": int(payload.get("priority") or 90),
                        "tokenBudget": int(payload.get("tokenBudget") or 500),
                        "content": str(payload.get("content") or title),
                        "enabled": True,
                    }
                )
                counts["lorebook"] += 1
                applied_items.append({"module": _MODULE_LABELS[mod], "title": title})

            elif mod == "swimlane":
                title = str(payload.get("title") or task.get("title") or "新节拍").strip()[:120]
                swimlane.save_beat(
                    {
                        "trackId": str(payload.get("trackId") or "main"),
                        "trackName": str(payload.get("trackName") or "主线剧情"),
                        "trackColor": str(payload.get("trackColor") or "#6366f1"),
                        "chapterIndex": max(1, int(payload.get("chapterIndex") or 1)),
                        "actLabel": str(
                            payload.get("actLabel") or f"第 {max(1, int(payload.get('chapterIndex') or 1))} 章"
                        ),
                        "title": title,
                        "summary": str(payload.get("summary") or ""),
                        "tension": max(1, min(5, int(payload.get("tension") or 3))),
                        "status": "planned",
                    }
                )
                counts["swimlane"] += 1
                applied_items.append({"module": _MODULE_LABELS[mod], "title": title})

            elif mod == "memgraph_atom":
                title = str(payload.get("title") or task.get("title") or "核心记忆").strip()[:120]
                raw_tags = payload.get("tags")
                tags = (
                    [str(t).strip() for t in raw_tags if str(t).strip()]
                    if isinstance(raw_tags, list)
                    else []
                )
                memgraph.save_atom(
                    {
                        "tier": str(payload.get("tier") or "core"),
                        "title": title,
                        "content": str(payload.get("content") or title),
                        "tags": tags,
                        "chapterNum": max(1, int(payload.get("chapterNum") or 1)),
                        "status": "provisional",
                    }
                )
                counts["memgraph_atom"] += 1
                applied_items.append({"module": _MODULE_LABELS[mod], "title": title})

            elif mod == "memgraph_edge":
                src = str(payload.get("sourceEntity") or "").strip()
                rel = str(payload.get("relation") or "").strip()
                dst = str(payload.get("targetEntity") or "").strip()
                if src and rel and dst:
                    memgraph.save_edge(
                        {
                            "sourceEntity": src,
                            "relation": rel,
                            "targetEntity": dst,
                            "validFromChapter": max(1, int(payload.get("validFromChapter") or 1)),
                            "evidence": str(payload.get("evidence") or ""),
                            "status": "provisional",
                        }
                    )
                    counts["memgraph_edge"] += 1
                    applied_items.append({"module": _MODULE_LABELS[mod], "title": f"{src} → {dst}"})

            elif mod == "draft":
                title = str(payload.get("title") or task.get("title") or "新章节草稿").strip()[:120]
                body = str(payload.get("content") or "").strip() or f"# {title}\n"
                raw_bytes = body.encode("utf-8")
                digest = hashlib.sha256(raw_bytes).hexdigest()
                draft_id = str(uuid4())
                with self._db.session() as session:
                    session.execute(
                        text(
                            "INSERT INTO ordinary_revisions "
                            "(author_id, project_id, branch_id, object_id, version, kind, sha256, data, created_at) "
                            "VALUES (:a, :p, :b, :oid, 1, 'draft_text', :sha, :data, :ts)"
                        ),
                        {
                            "a": self._author_id,
                            "p": self._project_id,
                            "b": self._branch_id,
                            "oid": draft_id,
                            "sha": digest,
                            "data": raw_bytes,
                            "ts": now,
                        },
                    )
                    session.execute(
                        text(
                            "INSERT INTO storage_audit (event_id, author_id, event, subject, created_at) "
                            "VALUES (:eid, :a, 'director_draft', :sub, :ts)"
                        ),
                        {"eid": str(uuid4()), "a": self._author_id, "sub": draft_id, "ts": now},
                    )
                    session.commit()
                counts["draft"] += 1
                applied_items.append({"module": _MODULE_LABELS[mod], "title": title})

        total = sum(counts.values())
        return {
            "totalApplied": total,
            "counts": counts,
            "appliedItems": applied_items,
        }
