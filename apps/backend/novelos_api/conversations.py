"""Persistent multi-turn conversation threads, built-in agents, Artifacts, and 4-state HITL."""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.context_compactor import (
    TurnRecord,
    build_static_prefix,
    estimate_tokens,
    plan_compacted_prompt,
    synthesize_structured_summary,
)
from novelos_api.core.database import Database
from novelos_api.model_channels import ChannelProvider
from novelos_api.project_domain.model import Command, Forbidden, Grant, NotFound, Principal

CONVERSATIONS_REVISION = "0028_conversations_and_compaction"

BUILTIN_AGENTS: list[dict[str, Any]] = [
    {
        "id": "writer",
        "name": "执笔写手",
        "tagline": "长篇正文起草、场景节奏与对白润色",
        "role": "writer",
        "systemPrompt": (
            "你是 NovelOS 执笔写手。严格遵守作者提供的正史与人物性格，写出有画面感、节奏紧凑且去 AI 味的中文长篇小说正文。"
            "当你产出完整章节片段或大纲草案时，请使用带标题的 Markdown 段落或代码块以便右侧画布提取。"
        ),
        "defaultPermissions": {
            "readCanon": True,
            "writeDraft": True,
            "proposeCanon": False,
            "useTools": True,
            "autoCompact": True,
        },
    },
    {
        "id": "world",
        "name": "世界设定官",
        "tagline": "世界观规则、势力地理、力量体系与设定推演",
        "role": "world",
        "systemPrompt": (
            "你是 NovelOS 世界设定官。负责维护世界观自洽性、补全规则边界与设定演进建议。"
            "涉及修改正史（Canon）的建议必须清晰标出变更前后对比，等待作者审批。"
        ),
        "defaultPermissions": {
            "readCanon": True,
            "writeDraft": False,
            "proposeCanon": True,
            "useTools": True,
            "autoCompact": True,
        },
    },
    {
        "id": "character",
        "name": "人物导演",
        "tagline": "人物弧光、心理动机、关系张力与台词人设",
        "role": "character",
        "systemPrompt": (
            "你是 NovelOS 人物导演。专注于角色立体感、情绪逻辑、人际冲突和避免 OOC。"
            "回答应结合具体情节给出可执行的动作与对白方案。"
        ),
        "defaultPermissions": {
            "readCanon": True,
            "writeDraft": False,
            "proposeCanon": True,
            "useTools": True,
            "autoCompact": True,
        },
    },
    {
        "id": "plot",
        "name": "剧情策划",
        "tagline": "卷纲章纲编排、冲突升级、伏笔埋设与回收",
        "role": "plot",
        "systemPrompt": (
            "你是 NovelOS 剧情策划。擅长多线叙事节奏控制、爽点与钩子布局、伏笔埋设与回收闭环设计。"
        ),
        "defaultPermissions": {
            "readCanon": True,
            "writeDraft": True,
            "proposeCanon": True,
            "useTools": True,
            "autoCompact": True,
        },
    },
    {
        "id": "continuity",
        "name": "连续性审稿官",
        "tagline": "跨章时间线、设定冲突、物品归属与逻辑漏洞审计",
        "role": "continuity",
        "systemPrompt": (
            "你是 NovelOS 连续性审稿官。以冷静严谨的编辑视角核对正文与正史之间的时间线、空间位置、人物状态和伏笔一致性，"
            "按严重程度列出问题与修复建议。"
        ),
        "defaultPermissions": {
            "readCanon": True,
            "writeDraft": False,
            "proposeCanon": False,
            "useTools": True,
            "autoCompact": True,
        },
    },
    {
        "id": "memory",
        "name": "记忆管理员",
        "tagline": "情节沉淀、阶段摘要压缩与长期记忆整理",
        "role": "memory",
        "systemPrompt": (
            "你是 NovelOS 记忆管理员。负责提炼长对话和章节中的关键事实、人物状态变化与未解伏笔，"
            "生成高密度且不丢失约束的记忆检查点，所有正史变更须交由作者审批。"
        ),
        "defaultPermissions": {
            "readCanon": True,
            "writeDraft": False,
            "proposeCanon": True,
            "useTools": False,
            "autoCompact": True,
        },
    },
]

_AGENT_BY_ID: dict[str, dict[str, Any]] = {a["id"]: a for a in BUILTIN_AGENTS}
_ARTIFACT_BLOCK = re.compile(r"```(?:markdown|md|novel|outline|yaml|json)?\r?\n(.*?)\r?\n```", re.DOTALL)
_VALID_HITL_DECISIONS = frozenset({"approve", "edit", "reject", "respond"})


def _extract_artifacts(content: str, agent_name: str) -> list[dict[str, str]]:
    artifacts: list[dict[str, str]] = []
    for idx, match in enumerate(_ARTIFACT_BLOCK.finditer(content), start=1):
        body = match.group(1).strip()
        if len(body) >= 40:
            first_line = body.splitlines()[0].lstrip("#").strip()[:48] or f"{agent_name} 产出 #{idx}"
            artifacts.append(
                {
                    "id": str(uuid4()),
                    "title": first_line,
                    "kind": "draft",
                    "content": body,
                }
            )
    if not artifacts and len(content.strip()) >= 280:
        first_line = content.strip().splitlines()[0].lstrip("#").strip()[:48] or f"{agent_name} 长文产出"
        artifacts.append(
            {
                "id": str(uuid4()),
                "title": first_line,
                "kind": "prose",
                "content": content.strip(),
            }
        )
    return artifacts


def _detect_protected_approval(content: str, permissions: dict[str, Any]) -> dict[str, Any] | None:
    if not permissions.get("proposeCanon", False):
        return None
    triggers = ("提案", "修改正史", "更新设定", "写入正史", "Canon")
    if any(t in content for t in triggers):
        return {
            "id": str(uuid4()),
            "status": "pending",
            "title": "受保护设定 / 正史变更建议",
            "summary": "该回复包含正史或受保护记忆变更建议，需经作者四态审批后方可在审批中心正式提交。",
            "proposedText": content[:1200],
            "decision": None,
            "note": "",
        }
    return None


def require_conversation_branch(db: Session, scope: dict[str, str], *, writable: bool) -> None:
    archived = db.scalar(
        text(
            """SELECT p.archived FROM projects p JOIN branches b
            ON b.project_id=p.id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""
        ),
        scope,
    )
    if archived is None:
        raise NotFound()
    if archived and writable:
        raise Forbidden()


class ConversationService:
    def __init__(self, db: Database, actor: Principal, grant: Grant) -> None:
        actor.require(grant)
        self.db = db
        self.grant = grant
        self.scope = {
            "author": str(actor.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }

    def _guard(self, db: Session, command: Command) -> None:
        if self.grant.command is not command:
            raise Forbidden()
        require_conversation_branch(db, self.scope, writable=command is not Command.READ_CAPABILITY)

    def _load_canon_baseline(self, db: Session) -> str:
        rows = db.execute(
            text(
                """SELECT p.target, p.after_text FROM protected_revisions r
                JOIN protected_proposals p ON p.id = r.proposal_id
                WHERE r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
                  AND r.target IN ('canon', 'memory')
                  AND (r.target, r.version) IN (
                    SELECT target, MAX(version) FROM protected_revisions
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch
                    GROUP BY target
                  )
                ORDER BY p.target ASC"""
            ),
            self.scope,
        ).fetchall()
        parts = [
            f"[{row[0]}]\n{row[1].strip()}"
            for row in rows
            if isinstance(row[1], str) and row[1].strip()
        ]
        return "\n\n".join(parts)[:4000]

    def list_threads(self) -> list[dict[str, Any]]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            rows = db.execute(
                text(
                    """SELECT id,title,agent_role,permissions_json,context_limit,last_tokens,
                    cache_read_tokens,cache_write_tokens,created_at,updated_at
                    FROM conversation_threads
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch
                    ORDER BY updated_at DESC LIMIT 50"""
                ),
                self.scope,
            ).mappings()
            return [self._thread_view(dict(r)) for r in rows]

    def create_thread(
        self,
        title: str,
        agent_role: str,
        permissions: dict[str, bool] | None = None,
        context_limit: int = 128_000,
    ) -> dict[str, Any]:
        agent = _AGENT_BY_ID.get(agent_role)
        if agent is None:
            raise ValueError("Unknown built-in agent role")
        clean_title = title.strip()[:120] or f"{agent['name']} · 新对话"
        perms = dict(agent["defaultPermissions"])
        if isinstance(permissions, dict):
            for k in perms:
                if k in permissions and isinstance(permissions[k], bool):
                    perms[k] = permissions[k]
        limit = max(4096, min(int(context_limit), 2_000_000))
        now = datetime.now(UTC).isoformat()
        tid = str(uuid4())
        with self.db.session() as db:
            self._guard(db, Command.CONSULT_SPECIALIST)
            db.execute(
                text(
                    """INSERT INTO conversation_threads
                    (author_id,project_id,branch_id,id,title,agent_role,permissions_json,
                     context_limit,last_tokens,cache_read_tokens,cache_write_tokens,created_at,updated_at)
                    VALUES (:author,:project,:branch,:id,:title,:role,:perms,:limit,0,0,0,:now,:now)"""
                ),
                {
                    **self.scope,
                    "id": tid,
                    "title": clean_title,
                    "role": agent_role,
                    "perms": json.dumps(perms),
                    "limit": limit,
                    "now": now,
                },
            )
            db.commit()
        return self._thread_view(
            {
                "id": tid,
                "title": clean_title,
                "agent_role": agent_role,
                "permissions_json": json.dumps(perms),
                "context_limit": limit,
                "last_tokens": 0,
                "cache_read_tokens": 0,
                "cache_write_tokens": 0,
                "created_at": now,
                "updated_at": now,
            }
        )

    def fork_thread(self, thread_id: str, *, up_to_seq: int, title: str | None = None) -> dict[str, Any]:
        if type(up_to_seq) is not int or not 1 <= up_to_seq < 2**53:
            raise ValueError("Invalid fork sequence")
        if title is not None and not isinstance(title, str):
            raise TypeError("Invalid fork title")

        with self.db.session() as db:
            db.execute(text("BEGIN IMMEDIATE"))
            self._guard(db, Command.CONSULT_SPECIALIST)
            params = {**self.scope, "source": thread_id, "cutoff": up_to_seq}
            source = db.execute(text("""SELECT title,agent_role,permissions_json,context_limit
                FROM conversation_threads
                WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:source"""),
                params).mappings().first()
            if source is None:
                raise NotFound()

            turns = db.execute(text("""SELECT seq,role,content,thinking,steps_json,artifacts_json,
                citations_json,approval_json,token_count,created_at FROM conversation_turns
                WHERE author_id=:author AND thread_id=:source AND seq<=:cutoff ORDER BY seq"""),
                params).mappings().all()
            suffix = f"（分支 #{up_to_seq}）"
            now = datetime.now(UTC).isoformat()
            thread = {
                **source,
                "id": str(uuid4()),
                "title": (title or "").strip()[:120] or source["title"][:120 - len(suffix)] + suffix,
                "last_tokens": 0,
                "cache_read_tokens": 0,
                "cache_write_tokens": 0,
                "created_at": now,
                "updated_at": now,
            }
            db.execute(text("""INSERT INTO conversation_threads
                (author_id,project_id,branch_id,id,title,agent_role,permissions_json,context_limit,
                 last_tokens,cache_read_tokens,cache_write_tokens,created_at,updated_at)
                VALUES (:author,:project,:branch,:id,:title,:agent_role,:permissions_json,:context_limit,
                        0,0,0,:created_at,:updated_at)"""), {**self.scope, **thread})
            if turns:
                db.execute(
                    text("""INSERT INTO conversation_turns
                        (author_id,thread_id,id,seq,role,content,thinking,steps_json,artifacts_json,
                         citations_json,approval_json,token_count,compacted_into_id,created_at)
                        VALUES (:author,:thread,:id,:seq,:role,:content,:thinking,:steps_json,:artifacts_json,
                                :citations_json,:approval_json,:token_count,NULL,:created_at)"""),
                    [
                        {**turn, "author": self.scope["author"], "thread": thread["id"], "id": str(uuid4())}
                        for turn in turns
                    ],
                )
            db.commit()
        return self._thread_view(thread)

    def delete_thread(self, thread_id: str) -> None:
        with self.db.session() as db:
            self._guard(db, Command.CONSULT_SPECIALIST)
            row = db.execute(
                text(
                    """SELECT 1 FROM conversation_threads
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:id"""
                ),
                {**self.scope, "id": thread_id},
            ).first()
            if row is None:
                raise NotFound()
            db.execute(
                text("DELETE FROM conversation_turns WHERE author_id=:author AND thread_id=:id"),
                {"author": self.scope["author"], "id": thread_id},
            )
            db.execute(
                text("DELETE FROM compaction_checkpoints WHERE author_id=:author AND thread_id=:id"),
                {"author": self.scope["author"], "id": thread_id},
            )
            db.execute(
                text("DELETE FROM conversation_threads WHERE author_id=:author AND id=:id"),
                {"author": self.scope["author"], "id": thread_id},
            )
            db.commit()

    def read_thread(self, thread_id: str) -> dict[str, Any]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            return self._read_thread_in(db, thread_id)

    def _read_thread_in(self, db: Session, thread_id: str) -> dict[str, Any]:
        trow = (
            db.execute(
                text(
                    """SELECT id,title,agent_role,permissions_json,context_limit,last_tokens,
                    cache_read_tokens,cache_write_tokens,created_at,updated_at
                    FROM conversation_threads
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:id"""
                ),
                {**self.scope, "id": thread_id},
            )
            .mappings()
            .first()
        )
        if trow is None:
            raise NotFound()
        turns = [
            self._turn_view(dict(r))
            for r in db.execute(
                text(
                    """SELECT id,seq,role,content,thinking,steps_json,artifacts_json,citations_json,
                    approval_json,token_count,compacted_into_id,created_at
                    FROM conversation_turns
                    WHERE author_id=:author AND thread_id=:id ORDER BY seq ASC"""
                ),
                {"author": self.scope["author"], "id": thread_id},
            ).mappings()
        ]
        checkpoints = [
            dict(r)
            for r in db.execute(
                text(
                    """SELECT id,tier,summary,covered_turn_count AS coveredTurnCount,
                    saved_tokens AS savedTokens,created_at AS createdAt,updated_at AS updatedAt
                    FROM compaction_checkpoints
                    WHERE author_id=:author AND thread_id=:id ORDER BY created_at DESC"""
                ),
                {"author": self.scope["author"], "id": thread_id},
            ).mappings()
        ]
        return {
            "thread": self._thread_view(dict(trow)),
            "turns": turns,
            "checkpoints": checkpoints,
        }

    def send_message(
        self,
        thread_id: str,
        content: str,
        *,
        provider: ChannelProvider | None,
        citations: list[str] | None = None,
        on_stream: Callable[[dict[str, Any]], None] | None = None,
    ) -> dict[str, Any]:
        clean = content.strip()
        if not clean or len(clean) > 32_000:
            raise ValueError("Invalid message content")
        now = datetime.now(UTC).isoformat()
        with self.db.session() as db:
            self._guard(db, Command.CONSULT_SPECIALIST)
            detail = self._read_thread_in(db, thread_id)
            thread = detail["thread"]
            existing_turns: list[dict[str, Any]] = detail["turns"]
            checkpoints: list[dict[str, Any]] = detail["checkpoints"]
            next_seq = (existing_turns[-1]["seq"] + 1) if existing_turns else 1
            user_id = str(uuid4())
            user_tokens = estimate_tokens(clean)
            db.execute(
                text(
                    """INSERT INTO conversation_turns
                    (author_id,thread_id,id,seq,role,content,thinking,steps_json,artifacts_json,
                     citations_json,approval_json,token_count,compacted_into_id,created_at)
                    VALUES (:author,:tid,:id,:seq,'user',:content,'','[]','[]',:cites,NULL,:tok,NULL,:now)"""
                ),
                {
                    "author": self.scope["author"],
                    "tid": thread_id,
                    "id": user_id,
                    "seq": next_seq,
                    "content": clean,
                    "cites": json.dumps(citations or [], ensure_ascii=False),
                    "tok": user_tokens,
                    "now": now,
                },
            )
            canon_summary = self._load_canon_baseline(db) if thread["permissions"].get("readCanon") else ""
            db.commit()

        # Build Prefix-Cache-safe compacted prompt
        agent = _AGENT_BY_ID.get(thread["agentRole"], BUILTIN_AGENTS[0])
        perms_summary = ", ".join(
            f"{k}={'允许' if v else '禁止'}" for k, v in thread["permissions"].items()
        )
        static_prefix, prefix_hash = build_static_prefix(
            agent_system_prompt=agent["systemPrompt"],
            canon_summary=canon_summary,
            permissions_summary=perms_summary,
        )
        turn_records = [
            TurnRecord(
                id=t["id"],
                seq=t["seq"],
                role=t["role"],
                content=t["content"],
                token_count=t["tokenCount"],
                compacted_into_id=t["compactedIntoId"],
                is_tool_output=(t["role"] == "tool"),
            )
            for t in existing_turns
        ] + [
            TurnRecord(
                id=user_id,
                seq=next_seq,
                role="user",
                content=clean,
                token_count=user_tokens,
            )
        ]
        latest_summary = checkpoints[0]["summary"] if checkpoints else None
        planned = plan_compacted_prompt(
            static_prefix=static_prefix,
            prefix_hash=prefix_hash,
            turns=turn_records,
            latest_checkpoint_summary=latest_summary,
            context_limit=int(thread["contextLimit"]),
        )

        steps: list[dict[str, str]] = [
            {"title": f"加载 {agent['name']} 静态前缀 (cache#{prefix_hash[:8]})", "status": "done"},
            {
                "title": f"上下文预算评估：{planned.estimated_tokens} / {planned.context_limit} tokens ({planned.tier_applied})",
                "status": "done",
            },
        ]

        cache_read = 0
        cache_write = 0
        out_tokens = 0
        thinking = ""
        if provider is None:
            reply_text = (
                f"当前尚未为「多轮对话」或「主写作模型」绑定已启用的模型渠道。\n\n"
                f"请前往 **设置 → 模型与渠道中心** 添加一个服务商（如 DeepSeek / OpenAI / Anthropic / Gemini / Ollama），"
                f"拉取模型并保存后，即可在这里与 **{agent['name']}** 进行真正的多轮长对话与协作。"
            )
            steps.append({"title": "未检测到已绑定模型渠道（返回配置指引）", "status": "done"})
        else:
            steps.append({"title": f"调用 {provider.model}（缓存模板生效）", "status": "done"})
            if on_stream is None:
                output = provider.chat(
                    system_text=planned.static_prefix, messages=list(planned.messages),
                )
            else:
                output = provider.chat_stream(
                    system_text=planned.static_prefix, messages=list(planned.messages), on_event=on_stream,
                )
            reply_text = output.text
            out_tokens = output.output_tokens or estimate_tokens(reply_text)
            cache_read = output.cache_read_tokens or 0
            cache_write = output.cache_write_tokens or 0

        artifacts = _extract_artifacts(reply_text, agent["name"])
        approval = _detect_protected_approval(reply_text, thread["permissions"])
        if artifacts:
            steps.append({"title": f"已提取 {len(artifacts)} 份产出物至右侧 Artifacts 画布", "status": "done"})
        if approval:
            steps.append({"title": "检测到受保护设定建议，已生成四态审批卡", "status": "done"})

        reply_now = datetime.now(UTC).isoformat()
        reply_id = str(uuid4())
        with self.db.session() as db:
            self._guard(db, Command.CONSULT_SPECIALIST)
            # Persist auto Tier 2 checkpoint when triggered
            if planned.cold_tail_ids and planned.checkpoint_summary:
                cp_id = str(uuid4())
                saved_tok = sum(
                    t.token_count for t in turn_records if t.id in set(planned.cold_tail_ids)
                ) - estimate_tokens(planned.checkpoint_summary)
                db.execute(
                    text(
                        """INSERT INTO compaction_checkpoints
                        (author_id,thread_id,id,tier,summary,covered_turn_count,saved_tokens,created_at,updated_at)
                        VALUES (:author,:tid,:id,'tier2_auto',:summary,:cnt,:saved,:now,:now)"""
                    ),
                    {
                        "author": self.scope["author"],
                        "tid": thread_id,
                        "id": cp_id,
                        "summary": planned.checkpoint_summary,
                        "cnt": len(planned.cold_tail_ids),
                        "saved": max(0, saved_tok),
                        "now": reply_now,
                    },
                )
                for cid in planned.cold_tail_ids:
                    db.execute(
                        text(
                            "UPDATE conversation_turns SET compacted_into_id=:cp WHERE author_id=:author AND id=:id"
                        ),
                        {"cp": cp_id, "author": self.scope["author"], "id": cid},
                    )
            db.execute(
                text(
                    """INSERT INTO conversation_turns
                    (author_id,thread_id,id,seq,role,content,thinking,steps_json,artifacts_json,
                     citations_json,approval_json,token_count,compacted_into_id,created_at)
                    VALUES (:author,:tid,:id,:seq,'assistant',:content,:thinking,:steps,:arts,'[]',:appr,:tok,NULL,:now)"""
                ),
                {
                    "author": self.scope["author"],
                    "tid": thread_id,
                    "id": reply_id,
                    "seq": next_seq + 1,
                    "content": reply_text,
                    "thinking": thinking,
                    "steps": json.dumps(steps, ensure_ascii=False),
                    "arts": json.dumps(artifacts, ensure_ascii=False),
                    "appr": json.dumps(approval, ensure_ascii=False) if approval else None,
                    "tok": out_tokens or estimate_tokens(reply_text),
                    "now": reply_now,
                },
            )
            db.execute(
                text(
                    """UPDATE conversation_threads
                    SET last_tokens=:lt, cache_read_tokens=cache_read_tokens+:cr,
                        cache_write_tokens=cache_write_tokens+:cw, updated_at=:now
                    WHERE author_id=:author AND id=:id"""
                ),
                {
                    "lt": planned.estimated_tokens + (out_tokens or estimate_tokens(reply_text)),
                    "cr": cache_read,
                    "cw": cache_write,
                    "now": reply_now,
                    "author": self.scope["author"],
                    "id": thread_id,
                },
            )
            db.commit()
            return self._read_thread_in(db, thread_id)

    def compact_thread(self, thread_id: str, keep_recent: int = 4) -> dict[str, Any]:
        now = datetime.now(UTC).isoformat()
        with self.db.session() as db:
            self._guard(db, Command.CONSULT_SPECIALIST)
            detail = self._read_thread_in(db, thread_id)
            active = [t for t in detail["turns"] if t["compactedIntoId"] is None]
            keep = max(0, min(keep_recent, len(active)))
            to_fold = active[:-keep] if keep > 0 else active
            if not to_fold:
                return detail
            prev = detail["checkpoints"][0]["summary"] if detail["checkpoints"] else None
            records = [
                TurnRecord(id=t["id"], seq=t["seq"], role=t["role"], content=t["content"], token_count=t["tokenCount"])
                for t in to_fold
            ]
            summary = synthesize_structured_summary(records, prev)
            saved = max(0, sum(r.token_count for r in records) - estimate_tokens(summary))
            cp_id = str(uuid4())
            db.execute(
                text(
                    """INSERT INTO compaction_checkpoints
                    (author_id,thread_id,id,tier,summary,covered_turn_count,saved_tokens,created_at,updated_at)
                    VALUES (:author,:tid,:id,'tier3_manual',:summary,:cnt,:saved,:now,:now)"""
                ),
                {
                    "author": self.scope["author"],
                    "tid": thread_id,
                    "id": cp_id,
                    "summary": summary,
                    "cnt": len(records),
                    "saved": saved,
                    "now": now,
                },
            )
            for rec in records:
                db.execute(
                    text(
                        "UPDATE conversation_turns SET compacted_into_id=:cp WHERE author_id=:author AND id=:id"
                    ),
                    {"cp": cp_id, "author": self.scope["author"], "id": rec.id},
                )
            remaining_tokens = estimate_tokens(summary) + sum(
                t["tokenCount"] for t in active[-keep:] if keep > 0
            )
            db.execute(
                text(
                    "UPDATE conversation_threads SET last_tokens=:lt, updated_at=:now WHERE author_id=:author AND id=:id"
                ),
                {"lt": remaining_tokens, "now": now, "author": self.scope["author"], "id": thread_id},
            )
            db.commit()
            return self._read_thread_in(db, thread_id)

    def edit_checkpoint(self, thread_id: str, checkpoint_id: str, summary: str) -> dict[str, Any]:
        clean = summary.strip()
        if not clean or len(clean) > 24_000:
            raise ValueError("Invalid checkpoint summary")
        now = datetime.now(UTC).isoformat()
        with self.db.session() as db:
            self._guard(db, Command.CONSULT_SPECIALIST)
            exists = db.execute(
                text(
                    "SELECT 1 FROM compaction_checkpoints WHERE author_id=:author AND thread_id=:tid AND id=:id"
                ),
                {"author": self.scope["author"], "tid": thread_id, "id": checkpoint_id},
            ).first()
            if exists is None:
                raise NotFound()
            db.execute(
                text(
                    """UPDATE compaction_checkpoints SET summary=:summary, updated_at=:now
                    WHERE author_id=:author AND thread_id=:tid AND id=:id"""
                ),
                {
                    "summary": clean,
                    "now": now,
                    "author": self.scope["author"],
                    "tid": thread_id,
                    "id": checkpoint_id,
                },
            )
            db.commit()
            return self._read_thread_in(db, thread_id)

    def resolve_approval(
        self,
        thread_id: str,
        turn_id: str,
        decision: str,
        note: str = "",
        edited_text: str | None = None,
    ) -> dict[str, Any]:
        if decision not in _VALID_HITL_DECISIONS:
            raise ValueError("Invalid HITL decision")
        with self.db.session() as db:
            self._guard(db, Command.CONSULT_SPECIALIST)
            row = db.execute(
                text(
                    """SELECT approval_json FROM conversation_turns
                    WHERE author_id=:author AND thread_id=:tid AND id=:id"""
                ),
                {"author": self.scope["author"], "tid": thread_id, "id": turn_id},
            ).first()
            if row is None or not row[0]:
                raise NotFound()
            approval = json.loads(row[0])
            approval["status"] = decision
            approval["decision"] = decision
            approval["note"] = note.strip()[:2000]
            if decision == "edit" and isinstance(edited_text, str) and edited_text.strip():
                approval["proposedText"] = edited_text.strip()[:12_000]
            db.execute(
                text(
                    """UPDATE conversation_turns SET approval_json=:appr
                    WHERE author_id=:author AND thread_id=:tid AND id=:id"""
                ),
                {
                    "appr": json.dumps(approval, ensure_ascii=False),
                    "author": self.scope["author"],
                    "tid": thread_id,
                    "id": turn_id,
                },
            )
            db.commit()
            return self._read_thread_in(db, thread_id)

    @staticmethod
    def _thread_view(row: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": row["id"],
            "title": row["title"],
            "agentRole": row["agent_role"],
            "permissions": json.loads(row["permissions_json"]),
            "contextLimit": row["context_limit"],
            "lastTokens": row["last_tokens"],
            "cacheReadTokens": row["cache_read_tokens"],
            "cacheWriteTokens": row["cache_write_tokens"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }

    @staticmethod
    def _turn_view(row: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": row["id"],
            "seq": row["seq"],
            "role": row["role"],
            "content": row["content"],
            "thinking": row["thinking"],
            "steps": json.loads(row["steps_json"]),
            "artifacts": json.loads(row["artifacts_json"]),
            "citations": json.loads(row["citations_json"]),
            "approval": json.loads(row["approval_json"]) if row["approval_json"] else None,
            "tokenCount": row["token_count"],
            "compactedIntoId": row["compacted_into_id"],
            "createdAt": row["created_at"],
        }
