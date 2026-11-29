"""Chief Director Orchestrator: discuss freely in chat, then dispatch specialized agents
to auto-populate Lorebook, Swimlane Timeline, Temporal Memory Graph, and Chapter Drafts
with one-click author review & approval (zero manual form filling; never bypasses Canon approval).
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Literal, TypedDict
from uuid import uuid4

from sqlalchemy import text

from novelos_api.conversations import require_conversation_branch
from novelos_api.core.database import Database
from novelos_api.creative_ecosystem import SwimlaneTimelineService, _extract_json_block
from novelos_api.lorebook_engine import LorebookService
from novelos_api.model_channels import ChannelProvider
from novelos_api.project_domain.model import Command, Forbidden, Grant, NotFound, Principal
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

class TaskContract(TypedDict):
    goal: str
    scope: list[str]
    constraints: list[str]
    successCriteria: list[str]


class DeliveryCheck(TypedDict):
    id: str
    label: str
    passed: bool
    severity: Literal["info", "warn", "error"]
    detail: str


class DeliveryGate(TypedDict):
    status: Literal["GREEN", "YELLOW", "RED"]
    checks: list[DeliveryCheck]


class DispatchResult(TypedDict):
    directorNote: str
    provider: str
    model: str
    tasks: list[dict[str, Any]]
    contract: TaskContract
    deliveryGate: DeliveryGate


def evaluate_delivery_gate(tasks: list[Any]) -> DeliveryGate:
    modules: set[str] = set()
    invalid_cards = 0
    unsafe_targets = 0
    has_wikilink = False
    for task in tasks:
        card = task if isinstance(task, dict) else {}
        module, title, payload = card.get("targetModule"), card.get("title"), card.get("payload")
        complete = isinstance(title, str) and bool(title.strip()) and isinstance(payload, dict) and bool(payload)
        if not complete:
            invalid_cards += 1
        if not isinstance(module, str) or module not in _MODULE_LABELS:
            unsafe_targets += 1
            continue
        if complete and isinstance(payload, dict):
            try:
                fields = _write_fields(card)
            except (ValueError, TypeError, OverflowError):
                invalid_cards += 1
                continue
            modules.add("memory" if module.startswith("memgraph_") else module)
            if module == "swimlane":
                has_wikilink |= any(
                    any(link.strip() for link in re.findall(r"\[\[([^\[\]\r\n]+)\]\]", fields[key]))
                    for key in ("title", "summary")
                )
    checks: list[DeliveryCheck] = [
        {"id": "non_empty_tasks", "label": "任务完整性", "passed": bool(modules) and invalid_cards == 0,
         "severity": "error", "detail": f"共 {len(tasks)} 张任务卡，{invalid_cards} 张标题或写入字段无效，至少需要一张有效卡片。"},
        {"id": "multi_module_coverage", "label": "多模块覆盖", "passed": len(modules) >= 2,
         "severity": "warn", "detail": f"覆盖 {len(modules)} 类目标模块，要求至少 2 类。"},
        {"id": "wikilink_continuity", "label": "泳道双链", "passed": has_wikilink, "severity": "warn",
         "detail": "泳道节拍已包含双链。" if has_wikilink else "泳道节拍缺少 [[实体名]] 双链。"},
        {"id": "canon_boundary_safe", "label": "正史边界", "passed": unsafe_targets == 0,
         "severity": "error",
         "detail": f"有 {unsafe_targets} 张卡的目标不在非 Canon 白名单内。"},
    ]
    status: Literal["GREEN", "YELLOW", "RED"] = "GREEN"
    if any(not check["passed"] and check["severity"] == "error" for check in checks):
        status = "RED"
    elif any(not check["passed"] and check["severity"] == "warn" for check in checks):
        status = "YELLOW"
    return {"status": status, "checks": checks}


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


def _write_fields(task: dict[str, Any]) -> dict[str, Any]:
    module, payload = task["targetModule"], task["payload"]

    def title(default: str) -> str:
        return str(payload.get("title") or task["title"] or default).strip()[:120]

    def strings(field: str) -> list[str]:
        items = payload.get(field)
        return [str(item).strip() for item in items if str(item).strip()] if isinstance(items, list) else []

    if module == "lorebook":
        name = title("未命名词条")
        return {
            "title": name, "keys": strings("keys") or [name[:12]], "secondaryKeys": [],
            "logic": str(payload.get("logic") or "OR"), "scanDepth": int(payload.get("scanDepth") or 4),
            "recursiveEnabled": bool(payload.get("recursiveEnabled", True)),
            "priority": int(payload.get("priority") or 90), "tokenBudget": int(payload.get("tokenBudget") or 500),
            "content": str(payload.get("content") or name), "enabled": True,
        }
    if module == "swimlane":
        chapter = max(1, int(payload.get("chapterIndex") or 1))
        return {
            "title": title("新节拍"), "trackId": str(payload.get("trackId") or "main"),
            "trackName": str(payload.get("trackName") or "主线剧情"),
            "trackColor": str(payload.get("trackColor") or "#6366f1"), "chapterIndex": chapter,
            "actLabel": str(payload.get("actLabel") or f"第 {chapter} 章"),
            "summary": str(payload.get("summary") or ""), "tension": max(1, min(5, int(payload.get("tension") or 3))),
            "status": "planned",
        }
    if module == "memgraph_atom":
        name = title("核心记忆")
        return {
            "title": name, "tier": str(payload.get("tier") or "core"),
            "content": str(payload.get("content") or name), "tags": strings("tags"),
            "chapterNum": max(1, int(payload.get("chapterNum") or 1)), "status": "provisional",
        }
    if module == "memgraph_edge":
        return {
            "sourceEntity": str(payload.get("sourceEntity") or "").strip(),
            "relation": str(payload.get("relation") or "").strip(),
            "targetEntity": str(payload.get("targetEntity") or "").strip(),
            "validFromChapter": max(1, int(payload.get("validFromChapter") or 1)),
            "evidence": str(payload.get("evidence") or ""), "status": "provisional",
        }
    name = title("新章节草稿")
    return {"title": name, "content": str(payload.get("content") or "").strip() or f"# {name}\n"}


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
        self._principal.require(self._grant)
        if self._grant.command is not Command.CONSULT_SPECIALIST:
            raise Forbidden()
        parts: list[str] = []
        scope = {"author": self._author_id, "project": self._project_id, "branch": self._branch_id}
        with self._db.session() as session:
            require_conversation_branch(session, scope, writable=True)
            if thread_id:
                rows = session.execute(
                    text(
                        """SELECT turns.role, turns.content FROM conversation_threads AS thread
                        LEFT JOIN conversation_turns AS turns
                            ON turns.author_id=thread.author_id AND turns.thread_id=thread.id
                        WHERE thread.author_id=:author AND thread.project_id=:project
                            AND thread.branch_id=:branch AND thread.id=:tid
                        ORDER BY turns.seq ASC LIMIT 24"""
                    ),
                    {**scope, "tid": thread_id},
                ).fetchall()
                if not rows:
                    raise NotFound()
                for role, content in rows:
                    if role is not None:
                        role_name = "作者" if role == "user" else "助手"
                        parts.append(f"{role_name}：{str(content)[:800]}")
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
        on_stream: Callable[[dict[str, Any]], None] | None = None,
    ) -> DispatchResult:
        combined = self._collect_brief(brief, thread_id)
        provider_used = "local-orchestrator"
        model_used = "offline-director-planner"
        tasks: list[dict[str, Any]] | None = None
        gate_inputs: list[Any] = []
        roles_seen: set[str] = set()
        stream_buffer = ""
        next_card: int | None = None
        cards_seen = 0
        decoder = json.JSONDecoder()

        def report(card: dict[str, Any]) -> None:
            if on_stream is None:
                return
            role = str(card.get("agentRole", "writer"))
            if role not in _AGENT_LABELS:
                role = "writer"
            if role not in roles_seen:
                roles_seen.add(role)
                on_stream({
                    "event": "agent_progress", "agentRole": role, "agentName": _AGENT_LABELS[role],
                    "step": len(roles_seen), "total": len(_AGENT_LABELS),
                })
            title = str(card.get("title") or card["payload"].get("title") or "自动生成项").strip()[:100]
            summary = str(card.get("summary") or "").strip()[:300]
            on_stream({"event": "delta", "text": f"{_AGENT_LABELS[role]} · {title}\n{summary}\n\n"})

        def receive(event: dict[str, Any]) -> None:
            nonlocal stream_buffer, next_card, cards_seen
            if event["event"] == "thinking":
                if on_stream is not None:
                    on_stream(event)
                return
            stream_buffer += event["text"]
            if next_card is None:
                match = re.search(r'"tasks"\s*:\s*\[', stream_buffer)
                if match is None:
                    return
                next_card = match.end()
            while cards_seen < 12:
                while next_card < len(stream_buffer) and stream_buffer[next_card] in " \t\r\n,":
                    next_card += 1
                if next_card == len(stream_buffer) or stream_buffer[next_card] == "]":
                    return
                try:
                    card, next_card = decoder.raw_decode(stream_buffer, next_card)
                except json.JSONDecodeError:
                    return
                cards_seen += 1
                if (
                    isinstance(card, dict)
                    and str(card.get("targetModule", "lorebook")) in _MODULE_LABELS
                    and isinstance(card.get("payload"), dict)
                ):
                    report(card)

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
                system_text = "你是 NovelOS 总导演主控，只输出合法 JSON，不输出任何多余说明。"
                messages = [{"role": "user", "content": prompt}]
                if on_stream is None:
                    resp = provider.chat(system_text=system_text, messages=messages, max_output_tokens=2800)
                else:
                    resp = provider.chat_stream(
                        system_text=system_text, messages=messages, max_output_tokens=2800, on_event=receive,
                    )
                parsed = _extract_json_block(resp.text)
                raw_tasks = parsed.get("tasks") if parsed else None
                if isinstance(raw_tasks, list):
                    gate_inputs = raw_tasks
                    normalized: list[dict[str, Any]] = []
                    for entry in raw_tasks[:12]:
                        if not isinstance(entry, dict):
                            continue
                        role = str(entry.get("agentRole", "writer"))
                        if role not in _AGENT_LABELS:
                            role = "writer"
                        mod = str(entry.get("targetModule", ""))
                        if mod not in _MODULE_LABELS:
                            continue
                        payload = entry.get("payload")
                        if not isinstance(payload, dict):
                            continue
                        raw_title = entry.get("title")
                        if not payload or not isinstance(raw_title, str) or not raw_title.strip():
                            continue
                        title = raw_title.strip()[:100]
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
                    tasks = normalized
                    provider_used = provider.config.name
                    model_used = provider.model
                    director_note = str(parsed.get("directorNote") or "") if parsed else ""
                else:
                    director_note = ""
            except Exception:  # noqa: BLE001
                tasks = None
                director_note = ""
        else:
            director_note = ""

        if tasks is None:
            tasks = _heuristic_dispatch(combined)
            gate_inputs = tasks
            director_note = "已根据你的讨论自动分工给 5 位专家 Agent 并预填好全部字段，勾选后即可一键入库。"

        if not roles_seen:
            for task in tasks:
                report(task)

        gate = evaluate_delivery_gate(gate_inputs)
        for task in tasks:
            try:
                task["writeFields"] = _write_fields(task)
            except (ValueError, TypeError, OverflowError):
                task["writeFields"] = {}
        return {
            "directorNote": director_note
            or "请查看专家卡片及交付门检查结果。",
            "provider": provider_used,
            "model": model_used,
            "tasks": tasks,
            "contract": {
                "goal": brief.strip()[:300] or "根据当前对话生成可审阅的专家填表方案",
                "scope": list(dict.fromkeys(task["moduleLabel"] for task in tasks)),
                "constraints": ["限定当前作品与分支", "受保护 Canon 与 Memory 按既有审批流程处理"],
                "successCriteria": ["任务具备标题与写入字段", "覆盖至少两类模块", "泳道包含实体双链"],
            },
            "deliveryGate": gate,
        }

    def apply(self, tasks: list[dict[str, Any]]) -> dict[str, Any]:
        """Auto-fill all approved agent outputs into their target modules (never writes Canon)."""
        if evaluate_delivery_gate(tasks)["status"] == "RED":
            raise ValueError("交付门阻断：目标模块或任务字段不符合要求")

        self._principal.require(self._grant)
        if self._grant.command is not Command.WRITE_CAPABILITY:
            raise Forbidden()
        scope = {"author": self._author_id, "project": self._project_id, "branch": self._branch_id}
        with self._db.session() as session:
            require_conversation_branch(session, scope, writable=True)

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

        writes = [(task["targetModule"], _write_fields(task)) for task in tasks[:30]]
        for mod, fields in writes:
            if mod == "lorebook":
                lorebook.save_entry(fields)
                title = fields["title"]
            elif mod == "swimlane":
                swimlane.save_beat(fields)
                title = fields["title"]
            elif mod == "memgraph_atom":
                memgraph.save_atom(fields)
                title = fields["title"]
            elif mod == "memgraph_edge":
                src, rel, dst = (fields[key] for key in ("sourceEntity", "relation", "targetEntity"))
                if not (src and rel and dst):
                    continue
                memgraph.save_edge(fields)
                title = f"{src} → {dst}"
            else:
                title, body = fields["title"], fields["content"]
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
            counts[mod] += 1
            applied_items.append({"module": _MODULE_LABELS[mod], "title": title})

        total = sum(counts.values())
        return {
            "totalApplied": total,
            "counts": counts,
            "appliedItems": applied_items,
        }
