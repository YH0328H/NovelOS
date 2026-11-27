"""Phase D Creative Ecosystem: Braindump, Plottr-style Swimlane Timeline with [[Backlinks]],
Scoped Local Folder Cowork Sync, and Standardized SKILL.md Import/Export.

Zero new external dependencies; strict project/branch scope isolation;
never bypasses ProjectStateManager for protected Canon or Memory writes.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import text

from novelos_api.core.database import Database
from novelos_api.lorebook_engine import LorebookService
from novelos_api.model_channels import ChannelProvider
from novelos_api.model_gateway import ModelError
from novelos_api.project_domain.model import Forbidden, Grant, Principal

PHASE_D_REVISION = "0030_phase_d_ecosystem"

_WIKILINK_RE = re.compile(r"\[\[([^\[\]\r\n]{1,80})\]\]")
_FRONTMATTER_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n?", re.DOTALL)
_MAX_COWORK_FILE_BYTES = 2 * 1024 * 1024
_FORBIDDEN_DIRS = {
    "windows",
    "program files",
    "program files (x86)",
    "programdata",
    "system32",
    "etc",
    "usr",
    "bin",
    "sbin",
    "var",
}

BUILTIN_SKILL_TEMPLATES: tuple[dict[str, Any], ...] = (
    {
        "slug": "golden-three-chapters",
        "name": "黄金三章开篇检视",
        "description": "审计前三章的钩子强度、主角目标清晰度、世界观信息密度与情绪推进节奏。",
        "agentRole": "reviewer",
        "triggers": ["开篇", "前三章", "黄金三章", "钩子"],
        "markdownBody": (
            "# 黄金三章开篇检视规范\n\n"
            "## 检查维度\n"
            "1. **500 字内钩子**：是否存在具体的冲突、悬念或反常事件，而非空泛背景设定堆砌。\n"
            "2. **主角主动性**：主角是否在第一章就做出关键选择，而非被动旁观。\n"
            "3. **信息节制**：世界观术语是否随剧情自然浮现，避免连续三段以上说明文。\n"
            "4. **章末留钩**：每章结尾是否留下未解决的问题或情绪转折。\n\n"
            "## 输出格式\n"
            "以「优点 / 风险点 / 可直接替换的改写建议」三栏输出，所有修改仅作为草案供作者裁决。"
        ),
    },
    {
        "slug": "pacing-and-payoff-audit",
        "name": "节奏与爽点释放诊断",
        "description": "分析连续章节的压抑-蓄力-释放曲线，定位拖沓段与情绪兑现不足点。",
        "agentRole": "plot",
        "triggers": ["节奏", "爽点", "拖沓", "高潮"],
        "markdownBody": (
            "# 节奏与爽点释放诊断\n\n"
            "## 分析步骤\n"
            "1. 为每一节标注情绪张力值（1-5）与核心冲突推进度。\n"
            "2. 识别连续超过 1500 字无新信息/无冲突推进的平缓段。\n"
            "3. 核对前文埋下的期待是否在合适节点获得明确兑现。\n"
            "4. 给出压缩/合并/提前冲突的具体删改方案。"
        ),
    },
    {
        "slug": "dialogue-subtext-polish",
        "name": "对白潜台词与去 AI 味润色",
        "description": "消除说教式直白对白与高频 AI 套话，强化人物口吻差异与动作微表情。",
        "agentRole": "writer",
        "triggers": ["对白", "去AI味", "润色", "潜台词"],
        "markdownBody": (
            "# 对白潜台词与去 AI 味润色\n\n"
            "## 禁词与反模式\n"
            "- 避免滥用「不禁」「仿佛」「一抹」「嘴角勾起」「空气仿佛凝固」等陈词。\n"
            "- 不让角色直接说出内心独白式结论，改用停顿、避而不答与具体动作表达潜台词。\n"
            "- 保持不同角色句长、用词习惯与立场差异。\n\n"
            "## 约束\n"
            "不改动既有正史事实、时间顺序与关键道具归属。"
        ),
    },
    {
        "slug": "foreshadowing-payoff-tracker",
        "name": "长线伏笔回收审计",
        "description": "对照时间线与记忆图谱，清点未回收伏笔并建议自然回收窗口。",
        "agentRole": "continuity",
        "triggers": ["伏笔", "回收", "暗线", "一致"],
        "markdownBody": (
            "# 长线伏笔回收审计\n\n"
            "## 审计流程\n"
            "1. 提取所有已埋设但未闭合的悬念、信物、人物承诺与异常事件。\n"
            "2. 按紧迫度分为「近期可收 / 中期呼应 / 终局暗线」。\n"
            "3. 对超过 20 章未提及的伏笔，提出自然插入提醒或回收场景的建议。"
        ),
    },
)


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _extract_wikilinks(text_value: str) -> list[str]:
    seen: list[str] = []
    for match in _WIKILINK_RE.finditer(text_value or ""):
        token = match.group(1).strip()
        if token and token not in seen:
            seen.append(token)
    return seen


def _extract_json_block(raw: str) -> dict[str, Any] | None:
    stripped = raw.strip()
    if stripped.startswith("```"):
        stripped = re.sub(r"^```(?:json)?\s*", "", stripped)
        stripped = re.sub(r"\s*```$", "", stripped)
    start = stripped.find("{")
    end = stripped.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        parsed = json.loads(stripped[start : end + 1])
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def _heuristic_braindump(raw_idea: str, targets: list[str]) -> list[dict[str, Any]]:
    """Deterministic offline decomposition when no external model is configured."""
    lines = [ln.strip(" -*•\t") for ln in raw_idea.splitlines() if ln.strip()]
    sentences = [
        s.strip()
        for s in re.split(r"[。！？!?；;\n]+", raw_idea)
        if s.strip() and len(s.strip()) >= 4
    ]
    core_premise = sentences[0] if sentences else raw_idea.strip()[:80]
    items: list[dict[str, Any]] = []

    if "outline" in targets:
        act_titles = ["第一幕 · 异常启程", "第二幕 · 升级试炼", "第三幕 · 反转与抉择"]
        for idx, act in enumerate(act_titles):
            excerpt = sentences[idx] if idx < len(sentences) else core_premise
            items.append(
                {
                    "id": f"bd-outline-{idx + 1}",
                    "kind": "outline",
                    "title": f"{act}：{excerpt[:24]}",
                    "summary": f"围绕「{excerpt}」推进核心冲突，在章末抛出下一阶段悬念。",
                    "trackName": "主线剧情",
                    "chapterIndex": idx + 1,
                    "keys": [],
                }
            )

    if "characters" in targets:
        names = re.findall(r"「([^」]{2,8})」|【([^】]{2,8})】", raw_idea)
        flat_names = [a or b for a, b in names if (a or b)]
        if not flat_names:
            flat_names = ["主角（待定名）", "关键对手 / 镜像人物"]
        for idx, name in enumerate(flat_names[:3]):
            items.append(
                {
                    "id": f"bd-char-{idx + 1}",
                    "kind": "character",
                    "title": name,
                    "summary": (
                        f"源自灵感核心「{core_premise[:40]}」。"
                        "建议补充：表面目标、隐藏弱点、与主线冲突的不可妥协利益。"
                    ),
                    "trackName": "人物成长线",
                    "chapterIndex": 1,
                    "keys": [name],
                }
            )

    if "world" in targets:
        world_seed = lines[1] if len(lines) > 1 else core_premise
        items.append(
            {
                "id": "bd-world-1",
                "kind": "world",
                "title": f"世界规则 · {world_seed[:18]}",
                "summary": f"核心设定约束：{world_seed}。需明确代价机制与普通人的日常影响。",
                "trackName": "世界局势",
                "chapterIndex": 1,
                "keys": [world_seed[:8]] if world_seed else ["世界规则"],
            }
        )

    if "plotlines" in targets:
        sub_seed = sentences[-1] if len(sentences) > 1 else core_premise
        items.append(
            {
                "id": "bd-plot-1",
                "kind": "plotline",
                "title": f"暗线伏笔 · {sub_seed[:20]}",
                "summary": f"作为主线的镜像暗线推进：{sub_seed}，建议在第 2 章埋下首处线索。",
                "trackName": "暗线伏笔",
                "chapterIndex": 2,
                "keys": [],
            }
        )

    return items


class _ScopedService:
    def __init__(self, db: Database, principal: Principal, grant: Grant) -> None:
        if grant.project_id is None or grant.branch_id is None:
            raise Forbidden()
        self._db = db
        self._principal = principal
        self._grant = grant
        self._author_id = str(principal.author_id)
        self._project_id = str(grant.project_id)
        self._branch_id = str(grant.branch_id)

    def _scope(self) -> dict[str, str]:
        return {
            "author_id": self._author_id,
            "project_id": self._project_id,
            "branch_id": self._branch_id,
        }


class BraindumpService(_ScopedService):
    """Turn unstructured author ideas into selectable draft cards (never writes Canon directly)."""

    def generate(
        self,
        raw_idea: str,
        *,
        targets: list[str] | None = None,
        provider: ChannelProvider | None = None,
    ) -> dict[str, Any]:
        cleaned = raw_idea.strip()
        if not cleaned:
            raise ValueError("灵感内容不能为空")
        if len(cleaned) > 12000:
            raise ValueError("灵感内容过长（最多 12000 字）")
        valid_targets = [
            t
            for t in (targets or ["outline", "characters", "world", "plotlines"])
            if t in ("outline", "characters", "world", "plotlines")
        ]
        if not valid_targets:
            valid_targets = ["outline", "characters", "world", "plotlines"]

        provider_used = "local-heuristic"
        model_used = "offline-structured-extractor"
        items: list[dict[str, Any]] | None = None

        if provider is not None:
            try:
                prompt = (
                    "你是长篇小说创意架构师。请将作者的原始灵感拆解为可逐项勾选采纳的草案 JSON。\n"
                    f"需要拆解的维度：{', '.join(valid_targets)}。\n"
                    "仅输出严格 JSON 对象，格式为：\n"
                    '{"items":[{"kind":"outline|character|world|plotline",'
                    '"title":"简短标题","summary":"80-180字结构化设定或节拍说明",'
                    '"trackName":"主线剧情|人物成长线|暗线伏笔|世界局势",'
                    '"chapterIndex":1,"keys":["关键词1"]}]}\n'
                    f"作者原始灵感：\n{cleaned}"
                )
                resp = provider.chat(
                    system_text="你只输出合法 JSON，不输出多余解释。",
                    messages=[{"role": "user", "content": prompt}],
                    max_output_tokens=1400,
                )
                parsed = _extract_json_block(resp.text)
                raw_items = parsed.get("items") if parsed else None
                if isinstance(raw_items, list) and raw_items:
                    normalized: list[dict[str, Any]] = []
                    for idx, entry in enumerate(raw_items[:16]):
                        if not isinstance(entry, dict):
                            continue
                        kind = str(entry.get("kind", "outline"))
                        if kind not in ("outline", "character", "world", "plotline"):
                            kind = "outline"
                        title = str(entry.get("title", "")).strip()
                        summary = str(entry.get("summary", "")).strip()
                        if not title or not summary:
                            continue
                        raw_keys = entry.get("keys")
                        keys = (
                            [str(k).strip() for k in raw_keys if str(k).strip()][:6]
                            if isinstance(raw_keys, list)
                            else []
                        )
                        normalized.append(
                            {
                                "id": f"bd-ai-{idx + 1}",
                                "kind": kind,
                                "title": title[:80],
                                "summary": summary[:1200],
                                "trackName": str(entry.get("trackName") or "主线剧情")[:32],
                                "chapterIndex": max(1, int(entry.get("chapterIndex") or 1)),
                                "keys": keys,
                            }
                        )
                    if normalized:
                        items = normalized
                        provider_used = provider.config.name
                        model_used = provider.model
            except (ModelError, OSError, ValueError, RuntimeError):
                items = None

        if items is None:
            items = _heuristic_braindump(cleaned, valid_targets)

        return {
            "provider": provider_used,
            "model": model_used,
            "items": items,
        }

    def adopt(self, items: list[dict[str, Any]]) -> dict[str, Any]:
        """Adopt selected braindump cards into timeline beats or Lorebook (never Canon)."""
        if not items:
            raise ValueError("请至少勾选一项草案再入库")
        swimlane = SwimlaneTimelineService(self._db, self._principal, self._grant)
        lorebook = LorebookService(self._db, self._principal, self._grant)
        created_beats = 0
        created_lore = 0

        for item in items[:30]:
            kind = str(item.get("kind", "outline"))
            title = str(item.get("title", "")).strip()[:120]
            summary = str(item.get("summary", "")).strip()[:4000]
            if not title:
                continue
            if kind in ("outline", "plotline"):
                track_name = str(
                    item.get("trackName") or ("暗线伏笔" if kind == "plotline" else "主线剧情")
                )
                track_id = "sub-plot" if kind == "plotline" else "main"
                color = "#f59e0b" if kind == "plotline" else "#6366f1"
                ch_idx = max(1, int(item.get("chapterIndex") or 1))
                swimlane.save_beat(
                    {
                        "trackId": track_id,
                        "trackName": track_name,
                        "trackColor": color,
                        "chapterIndex": ch_idx,
                        "actLabel": f"第 {ch_idx} 章",
                        "title": title,
                        "summary": summary,
                        "tension": 3,
                        "status": "planned",
                    }
                )
                created_beats += 1
            else:
                raw_keys = item.get("keys")
                keys = (
                    [str(k).strip() for k in raw_keys if str(k).strip()]
                    if isinstance(raw_keys, list)
                    else []
                )
                if not keys:
                    keys = [title[:12]]
                lorebook.save_entry(
                    {
                        "title": f"[{'人物' if kind == 'character' else '世界观'}] {title}",
                        "keys": keys,
                        "secondaryKeys": [],
                        "logic": "OR",
                        "scanDepth": 4,
                        "recursiveEnabled": True,
                        "priority": 90 if kind == "character" else 80,
                        "tokenBudget": 500,
                        "content": summary or title,
                        "enabled": True,
                    }
                )
                created_lore += 1

        return {
            "adoptedCount": created_beats + created_lore,
            "createdBeats": created_beats,
            "createdLoreEntries": created_lore,
        }


class SwimlaneTimelineService(_ScopedService):
    """Plottr-style horizontal multi-track swimlane timeline with [[wikilink]] backlink index."""

    def list_swimlane(self) -> dict[str, Any]:
        with self._db.session() as session:
            beat_rows = session.execute(
                text(
                    "SELECT id, track_id, track_name, track_color, chapter_index, act_label, "
                    "title, summary, tension, status, updated_at "
                    "FROM timeline_beats "
                    "WHERE author_id=:author_id AND project_id=:project_id AND branch_id=:branch_id "
                    "ORDER BY chapter_index ASC, updated_at ASC"
                ),
                self._scope(),
            ).fetchall()

            lore_rows = session.execute(
                text(
                    "SELECT id, title, content FROM lorebook_entries "
                    "WHERE author_id=:author_id AND project_id=:project_id AND branch_id=:branch_id"
                ),
                self._scope(),
            ).fetchall()

        beats: list[dict[str, Any]] = []
        tracks_map: dict[str, dict[str, str]] = {
            "main": {"id": "main", "name": "主线剧情", "color": "#6366f1"},
            "character": {"id": "character", "name": "人物成长线", "color": "#10b981"},
            "sub-plot": {"id": "sub-plot", "name": "暗线伏笔", "color": "#f59e0b"},
            "world": {"id": "world", "name": "世界局势", "color": "#ec4899"},
        }
        chapters_set: set[int] = {1, 2, 3, 4}
        backlinks: dict[str, list[dict[str, Any]]] = {}

        for row in beat_rows:
            tid = str(row[1])
            tname = str(row[2])
            tcolor = str(row[3])
            ch_idx = int(row[4])
            title = str(row[6])
            summary = str(row[7])
            links = _extract_wikilinks(f"{title}\n{summary}")
            tracks_map[tid] = {"id": tid, "name": tname, "color": tcolor}
            chapters_set.add(ch_idx)
            beat_obj = {
                "id": str(row[0]),
                "trackId": tid,
                "trackName": tname,
                "trackColor": tcolor,
                "chapterIndex": ch_idx,
                "actLabel": str(row[5]),
                "title": title,
                "summary": summary,
                "tension": int(row[8]),
                "status": str(row[9]),
                "links": links,
                "updatedAt": str(row[10]),
            }
            beats.append(beat_obj)
            for target in links:
                backlinks.setdefault(target, []).append(
                    {
                        "sourceType": "beat",
                        "sourceId": beat_obj["id"],
                        "sourceTitle": f"第{ch_idx}章 · {title}",
                        "snippet": summary[:120],
                    }
                )

        for lrow in lore_rows:
            ltitle = str(lrow[1])
            lcontent = str(lrow[2])
            for target in _extract_wikilinks(f"{ltitle}\n{lcontent}"):
                backlinks.setdefault(target, []).append(
                    {
                        "sourceType": "lorebook",
                        "sourceId": str(lrow[0]),
                        "sourceTitle": ltitle,
                        "snippet": lcontent[:120],
                    }
                )

        return {
            "tracks": list(tracks_map.values()),
            "chapters": sorted(chapters_set),
            "beats": beats,
            "backlinks": backlinks,
        }

    def save_beat(self, data: dict[str, Any]) -> dict[str, Any]:
        beat_id = str(data.get("id") or "").strip() or str(uuid4())
        track_id = str(data.get("trackId") or "main").strip()[:40] or "main"
        track_name = str(data.get("trackName") or "主线剧情").strip()[:48] or "主线剧情"
        track_color = str(data.get("trackColor") or "#6366f1").strip()[:20] or "#6366f1"
        chapter_index = max(1, min(9999, int(data.get("chapterIndex") or 1)))
        act_label = str(data.get("actLabel") or f"第 {chapter_index} 章").strip()[:40]
        title = str(data.get("title") or "").strip()[:120]
        if not title:
            raise ValueError("节拍标题不能为空")
        summary = str(data.get("summary") or "").strip()[:4000]
        tension = max(1, min(5, int(data.get("tension") or 3)))
        status = str(data.get("status") or "planned")
        if status not in ("planned", "drafted", "revised"):
            status = "planned"
        now = _now_iso()

        with self._db.session() as session:
            session.execute(
                text(
                    "INSERT OR REPLACE INTO timeline_beats "
                    "(author_id, project_id, branch_id, id, track_id, track_name, track_color, "
                    "chapter_index, act_label, title, summary, tension, status, updated_at) "
                    "VALUES (:author_id, :project_id, :branch_id, :id, :track_id, :track_name, "
                    ":track_color, :chapter_index, :act_label, :title, :summary, :tension, :status, :updated_at)"
                ),
                {
                    **self._scope(),
                    "id": beat_id,
                    "track_id": track_id,
                    "track_name": track_name,
                    "track_color": track_color,
                    "chapter_index": chapter_index,
                    "act_label": act_label,
                    "title": title,
                    "summary": summary,
                    "tension": tension,
                    "status": status,
                    "updated_at": now,
                },
            )
            session.commit()

        return {
            "id": beat_id,
            "trackId": track_id,
            "trackName": track_name,
            "trackColor": track_color,
            "chapterIndex": chapter_index,
            "actLabel": act_label,
            "title": title,
            "summary": summary,
            "tension": tension,
            "status": status,
            "links": _extract_wikilinks(f"{title}\n{summary}"),
            "updatedAt": now,
        }

    def delete_beat(self, beat_id: str) -> None:
        with self._db.session() as session:
            session.execute(
                text(
                    "DELETE FROM timeline_beats "
                    "WHERE author_id=:author_id AND project_id=:project_id AND branch_id=:branch_id AND id=:id"
                ),
                {**self._scope(), "id": beat_id},
            )
            session.commit()


def _validate_cowork_dir(raw_path: str) -> Path:
    cleaned = raw_path.strip()
    if not cleaned:
        raise ValueError("请填写本机目录路径")
    p = Path(cleaned).expanduser().resolve()
    if not p.exists():
        raise ValueError(f"目录不存在：{p}")
    if not p.is_dir():
        raise ValueError("所选路径不是有效文件夹")
    if p == p.parent:
        raise ValueError("出于安全保护，禁止挂载磁盘根目录")
    parts_lower = {part.lower() for part in p.parts}
    if parts_lower & _FORBIDDEN_DIRS:
        raise ValueError("出于安全保护，禁止挂载系统目录")
    return p


def _sha256_hex(content: str) -> str:
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def _safe_filename(stem: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", stem.strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    return (cleaned[:64] or "draft") + ".md"


class CoworkSyncService(_ScopedService):
    """Scoped local Markdown folder Cowork sync with SHA-256 diff audit (ordinary drafts only)."""

    def list_mounts(self) -> list[dict[str, Any]]:
        with self._db.session() as session:
            rows = session.execute(
                text(
                    "SELECT id, label, directory_path, last_sync_at, last_summary, created_at "
                    "FROM cowork_mounts "
                    "WHERE author_id=:author_id AND project_id=:project_id AND branch_id=:branch_id "
                    "ORDER BY created_at DESC"
                ),
                self._scope(),
            ).fetchall()
        return [
            {
                "id": str(r[0]),
                "label": str(r[1]),
                "directoryPath": str(r[2]),
                "lastSyncAt": str(r[3]) if r[3] is not None else None,
                "lastSummary": str(r[4]),
                "createdAt": str(r[5]),
            }
            for r in rows
        ]

    def mount(self, label: str, directory_path: str) -> dict[str, Any]:
        resolved = _validate_cowork_dir(directory_path)
        clean_label = label.strip()[:80] or resolved.name
        mount_id = str(uuid4())
        now = _now_iso()
        with self._db.session() as session:
            session.execute(
                text(
                    "INSERT INTO cowork_mounts "
                    "(author_id, project_id, branch_id, id, label, directory_path, last_sync_at, last_summary, created_at) "
                    "VALUES (:author_id, :project_id, :branch_id, :id, :label, :directory_path, NULL, '', :created_at)"
                ),
                {
                    **self._scope(),
                    "id": mount_id,
                    "label": clean_label,
                    "directory_path": str(resolved),
                    "created_at": now,
                },
            )
            session.commit()
        return {
            "id": mount_id,
            "label": clean_label,
            "directoryPath": str(resolved),
            "lastSyncAt": None,
            "lastSummary": "",
            "createdAt": now,
        }

    def unmount(self, mount_id: str) -> None:
        with self._db.session() as session:
            session.execute(
                text(
                    "DELETE FROM cowork_mounts "
                    "WHERE author_id=:author_id AND project_id=:project_id AND branch_id=:branch_id AND id=:id"
                ),
                {**self._scope(), "id": mount_id},
            )
            session.commit()

    def _get_mount_dir(self, mount_id: str) -> Path:
        with self._db.session() as session:
            row = session.execute(
                text(
                    "SELECT directory_path FROM cowork_mounts "
                    "WHERE author_id=:author_id AND project_id=:project_id AND branch_id=:branch_id AND id=:id"
                ),
                {**self._scope(), "id": mount_id},
            ).fetchone()
        if row is None:
            raise ValueError("未找到对应的挂载目录")
        return _validate_cowork_dir(str(row[0]))

    def _load_latest_ordinary_drafts(self) -> list[dict[str, Any]]:
        with self._db.session() as session:
            rows = session.execute(
                text(
                    "SELECT object_id, version, data, created_at FROM ordinary_revisions "
                    "WHERE author_id=:author_id AND project_id=:project_id "
                    "AND branch_id=:branch_id AND kind='draft_text' "
                    "ORDER BY object_id ASC, version DESC"
                ),
                self._scope(),
            ).fetchall()
        seen: set[str] = set()
        drafts: list[dict[str, Any]] = []
        for r in rows:
            oid = str(r[0])
            if oid in seen:
                continue
            seen.add(oid)
            raw_bytes = r[2]
            text_body = (
                raw_bytes.decode("utf-8", errors="replace")
                if isinstance(raw_bytes, (bytes, bytearray))
                else str(raw_bytes)
            )
            first_line = next((ln.strip().lstrip("# ") for ln in text_body.splitlines() if ln.strip()), oid[:8])
            drafts.append(
                {
                    "id": oid,
                    "version": int(r[1]),
                    "title": first_line[:60],
                    "content": text_body,
                    "updatedAt": str(r[3]),
                }
            )
        return drafts

    def scan(self, mount_id: str) -> dict[str, Any]:
        root = self._get_mount_dir(mount_id)
        drafts = self._load_latest_ordinary_drafts()
        draft_by_name = {_safe_filename(f"{d['title']}_{d['id'][:8]}"): d for d in drafts}
        files: list[dict[str, Any]] = []
        seen_names: set[str] = set()

        for entry in sorted(root.iterdir(), key=lambda item: item.name.lower()):
            if not entry.is_file() or entry.is_symlink():
                continue
            if entry.suffix.lower() not in (".md", ".txt"):
                continue
            if entry.stat().st_size > _MAX_COWORK_FILE_BYTES:
                continue
            raw_text = entry.read_text(encoding="utf-8", errors="replace")
            body = _FRONTMATTER_RE.sub("", raw_text).strip()
            local_hash = _sha256_hex(body)[:16]
            seen_names.add(entry.name)
            matched = draft_by_name.get(entry.name)
            if matched is None:
                status = "local_only"
            elif _sha256_hex(matched["content"].strip())[:16] == local_hash:
                status = "synced"
            else:
                status = "modified"
            files.append(
                {
                    "filename": entry.name,
                    "status": status,
                    "localChars": len(body),
                    "localHash": local_hash,
                    "draftId": matched["id"] if matched else None,
                    "draftTitle": matched["title"] if matched else entry.stem,
                }
            )

        for fname, draft in draft_by_name.items():
            if fname not in seen_names:
                files.append(
                    {
                        "filename": fname,
                        "status": "workspace_only",
                        "localChars": len(draft["content"]),
                        "localHash": _sha256_hex(draft["content"].strip())[:16],
                        "draftId": draft["id"],
                        "draftTitle": draft["title"],
                    }
                )

        return {"mountId": mount_id, "directoryPath": str(root), "files": files}

    def export_to_dir(self, mount_id: str) -> dict[str, Any]:
        root = self._get_mount_dir(mount_id)
        drafts = self._load_latest_ordinary_drafts()
        exported: list[str] = []
        for draft in drafts:
            fname = _safe_filename(f"{draft['title']}_{draft['id'][:8]}")
            target = (root / fname).resolve()
            if target.parent != root:
                continue
            frontmatter = (
                "---\n"
                f"novelos_draft_id: {draft['id']}\n"
                f"title: {json.dumps(draft['title'], ensure_ascii=False)}\n"
                f"branch_id: {self._branch_id}\n"
                "---\n\n"
            )
            target.write_text(frontmatter + draft["content"], encoding="utf-8")
            exported.append(fname)

        now = _now_iso()
        summary = f"已导出 {len(exported)} 份草稿至本机目录"
        with self._db.session() as session:
            session.execute(
                text(
                    "UPDATE cowork_mounts SET last_sync_at=:ts, last_summary=:summary "
                    "WHERE author_id=:author_id AND id=:id"
                ),
                {"ts": now, "summary": summary, "author_id": self._author_id, "id": mount_id},
            )
            session.commit()
        return {"exportedCount": len(exported), "files": exported, "syncedAt": now}

    def import_from_dir(self, mount_id: str, filenames: list[str]) -> dict[str, Any]:
        root = self._get_mount_dir(mount_id)
        if not filenames:
            raise ValueError("请先勾选需要导入为草稿的本机文件")
        imported: list[dict[str, str]] = []
        now = _now_iso()
        with self._db.session() as session:
            for raw_name in filenames[:50]:
                base = os.path.basename(raw_name.strip())
                if not base or base != raw_name.strip():
                    continue
                target = (root / base).resolve()
                if target.parent != root or not target.is_file() or target.is_symlink():
                    continue
                if target.suffix.lower() not in (".md", ".txt"):
                    continue
                if target.stat().st_size > _MAX_COWORK_FILE_BYTES:
                    continue
                raw_text = target.read_text(encoding="utf-8", errors="replace")
                body = _FRONTMATTER_RE.sub("", raw_text).strip()
                title = target.stem[:120]
                payload_bytes = (f"# {title}\n\n{body}" if not body.startswith("#") else body).encode("utf-8")
                digest = hashlib.sha256(payload_bytes).hexdigest()
                draft_id = str(uuid4())
                session.execute(
                    text(
                        "INSERT INTO ordinary_revisions "
                        "(author_id, project_id, branch_id, object_id, version, kind, sha256, data, created_at) "
                        "VALUES (:author_id, :project_id, :branch_id, :oid, 1, 'draft_text', :sha256, :data, :ts)"
                    ),
                    {
                        **self._scope(),
                        "oid": draft_id,
                        "sha256": digest,
                        "data": payload_bytes,
                        "ts": now,
                    },
                )
                session.execute(
                    text(
                        "INSERT INTO storage_audit (event_id, author_id, event, subject, created_at) "
                        "VALUES (:eid, :author_id, 'cowork_import', :subject, :ts)"
                    ),
                    {
                        "eid": str(uuid4()),
                        "author_id": self._author_id,
                        "subject": draft_id,
                        "ts": now,
                    },
                )
                imported.append({"filename": base, "draftId": draft_id, "title": title})
            summary = f"已导入 {len(imported)} 份本机 Markdown 为草稿"
            session.execute(
                text(
                    "UPDATE cowork_mounts SET last_sync_at=:ts, last_summary=:summary "
                    "WHERE author_id=:author_id AND id=:id"
                ),
                {"ts": now, "summary": summary, "author_id": self._author_id, "id": mount_id},
            )
            session.commit()
        return {"importedCount": len(imported), "imported": imported, "syncedAt": now}


class SkillMarkdownService(_ScopedService):
    """Standardized SKILL.md registry with YAML frontmatter validation, import, and export."""

    def list_skills(self) -> dict[str, Any]:
        with self._db.session() as session:
            rows = session.execute(
                text(
                    "SELECT id, slug, name, description, agent_role, triggers_json, markdown_body, enabled, updated_at "
                    "FROM custom_skills "
                    "WHERE author_id=:author_id AND project_id=:project_id AND branch_id=:branch_id "
                    "ORDER BY updated_at DESC"
                ),
                self._scope(),
            ).fetchall()
        custom = [
            {
                "id": str(r[0]),
                "slug": str(r[1]),
                "name": str(r[2]),
                "description": str(r[3]),
                "agentRole": str(r[4]),
                "triggers": json.loads(str(r[5])),
                "markdownBody": str(r[6]),
                "enabled": bool(r[7]),
                "updatedAt": str(r[8]),
                "builtin": False,
            }
            for r in rows
        ]
        templates = [
            {**tpl, "id": f"tpl:{tpl['slug']}", "enabled": True, "builtin": True}
            for tpl in BUILTIN_SKILL_TEMPLATES
        ]
        return {"custom": custom, "templates": templates}

    @staticmethod
    def render_skill_markdown(skill: dict[str, Any]) -> str:
        slug = (
            re.sub(r"[^a-z0-9-]+", "-", str(skill.get("slug") or "custom-skill").lower()).strip("-")
            or "custom-skill"
        )
        name = str(skill.get("name") or slug).replace("\n", " ").strip()
        desc = str(skill.get("description") or "").replace("\n", " ").strip()
        role = str(skill.get("agentRole") or "writer").strip()
        raw_triggers = skill.get("triggers")
        triggers = (
            [str(t).strip() for t in raw_triggers if str(t).strip()]
            if isinstance(raw_triggers, list)
            else []
        )
        body = str(skill.get("markdownBody") or "").strip()
        trig_str = ", ".join(triggers)
        return (
            "---\n"
            f"slug: {slug}\n"
            f"name: {name}\n"
            f"description: {desc}\n"
            f"agent_role: {role}\n"
            f"triggers: [{trig_str}]\n"
            "---\n\n"
            f"{body}\n"
        )

    @staticmethod
    def parse_skill_markdown(raw_markdown: str) -> dict[str, Any]:
        text_val = raw_markdown.strip()
        if not text_val:
            raise ValueError("SKILL.md 内容不能为空")
        if len(text_val) > 64000:
            raise ValueError("SKILL.md 超过 64 KB 限制")
        meta: dict[str, str] = {}
        body = text_val
        match = _FRONTMATTER_RE.match(text_val)
        if match:
            fm_block = match.group(1)
            body = text_val[match.end() :].strip()
            for line in fm_block.splitlines():
                if ":" not in line:
                    continue
                key, val = line.split(":", 1)
                k = key.strip().lower()
                if k in ("exec", "shell", "command", "script", "sudo"):
                    raise ValueError(f"出于安全策略，SKILL.md 不允许声明执行字段：{k}")
                meta[k] = val.strip().strip("\"'")

        name = meta.get("name") or "未命名技能"
        slug = re.sub(r"[^a-z0-9-]+", "-", (meta.get("slug") or name).lower()).strip("-")
        if not slug:
            slug = f"skill-{str(uuid4())[:8]}"
        role = meta.get("agent_role") or meta.get("role") or "writer"
        if role not in ("writer", "world", "character", "plot", "continuity", "memory", "reviewer"):
            role = "writer"
        raw_trig = meta.get("triggers", "").strip("[]")
        triggers = [
            t.strip().strip("\"'") for t in raw_trig.split(",") if t.strip().strip("\"'")
        ][:12]
        return {
            "slug": slug[:64],
            "name": name[:80],
            "description": meta.get("description", "")[:300],
            "agentRole": role,
            "triggers": triggers,
            "markdownBody": body or f"# {name}\n",
        }

    def import_markdown(self, raw_markdown: str, *, skill_id: str | None = None) -> dict[str, Any]:
        parsed = self.parse_skill_markdown(raw_markdown)
        sid = (skill_id or "").strip() or str(uuid4())
        now = _now_iso()
        with self._db.session() as session:
            session.execute(
                text(
                    "INSERT OR REPLACE INTO custom_skills "
                    "(author_id, project_id, branch_id, id, slug, name, description, agent_role, "
                    "triggers_json, markdown_body, enabled, updated_at) "
                    "VALUES (:author_id, :project_id, :branch_id, :id, :slug, :name, :description, "
                    ":agent_role, :triggers_json, :markdown_body, 1, :updated_at)"
                ),
                {
                    **self._scope(),
                    "id": sid,
                    "slug": parsed["slug"],
                    "name": parsed["name"],
                    "description": parsed["description"],
                    "agent_role": parsed["agentRole"],
                    "triggers_json": json.dumps(parsed["triggers"], ensure_ascii=False),
                    "markdown_body": parsed["markdownBody"],
                    "updated_at": now,
                },
            )
            session.commit()
        return {
            "id": sid,
            **parsed,
            "enabled": True,
            "updatedAt": now,
            "markdown": self.render_skill_markdown(parsed),
        }

    def delete_skill(self, skill_id: str) -> None:
        with self._db.session() as session:
            session.execute(
                text(
                    "DELETE FROM custom_skills "
                    "WHERE author_id=:author_id AND project_id=:project_id AND branch_id=:branch_id AND id=:id"
                ),
                {**self._scope(), "id": skill_id},
            )
            session.commit()

    def export_markdown(self, skill_id: str) -> dict[str, Any]:
        if skill_id.startswith("tpl:"):
            slug = skill_id[4:]
            for tpl in BUILTIN_SKILL_TEMPLATES:
                if tpl["slug"] == slug:
                    return {
                        "filename": f"{slug}.SKILL.md",
                        "markdown": self.render_skill_markdown(tpl),
                    }
            raise ValueError("未找到指定的内置技能模板")

        with self._db.session() as session:
            row = session.execute(
                text(
                    "SELECT slug, name, description, agent_role, triggers_json, markdown_body "
                    "FROM custom_skills "
                    "WHERE author_id=:author_id AND project_id=:project_id AND branch_id=:branch_id AND id=:id"
                ),
                {**self._scope(), "id": skill_id},
            ).fetchone()
        if row is None:
            raise ValueError("未找到指定的自定义技能")
        skill = {
            "slug": str(row[0]),
            "name": str(row[1]),
            "description": str(row[2]),
            "agentRole": str(row[3]),
            "triggers": json.loads(str(row[4])),
            "markdownBody": str(row[5]),
        }
        return {
            "filename": f"{skill['slug']}.SKILL.md",
            "markdown": self.render_skill_markdown(skill),
        }
