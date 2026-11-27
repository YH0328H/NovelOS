"""Prefix-Cache-preserving 3-tier dynamic context compaction engine for long conversations."""

from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256


# Conservative CJK/Latin hybrid token estimator (~1.5 chars per token on mixed Chinese/English prose)
def estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, (len(text) * 2 + 2) // 3)


@dataclass(frozen=True, slots=True)
class TurnRecord:
    id: str
    seq: int
    role: str
    content: str
    token_count: int
    compacted_into_id: str | None = None
    is_tool_output: bool = False


@dataclass(frozen=True, slots=True)
class CompactedPrompt:
    """Prompt layout strictly ordered for provider KV Prefix Cache stability."""

    static_prefix: str
    prefix_hash: str
    checkpoint_summary: str | None
    messages: tuple[dict[str, str], ...]
    estimated_tokens: int
    context_limit: int
    watermark_ratio: float
    tier_applied: str  # 'none' | 'tier1_micro' | 'tier2_auto' | 'tier3_recommended'
    micro_compacted_ids: tuple[str, ...]
    cold_tail_ids: tuple[str, ...]


def build_static_prefix(
    *,
    agent_system_prompt: str,
    canon_summary: str,
    permissions_summary: str,
) -> tuple[str, str]:
    """Assemble byte-stable static prefix (zero volatile timestamps) to maximize KV cache hits."""
    sections = [agent_system_prompt.strip()]
    if permissions_summary.strip():
        sections.append(f"[权限边界]\n{permissions_summary.strip()}")
    if canon_summary.strip():
        sections.append(f"[锁定正史与设定基线]\n{canon_summary.strip()}")
    prefix = "\n\n".join(sections)
    digest = sha256(prefix.encode("utf-8")).hexdigest()[:16]
    return prefix, digest


def synthesize_structured_summary(
    turns: list[TurnRecord],
    previous_summary: str | None = None,
) -> str:
    """Deterministic local fallback compaction summary preserving decisions, constraints & entities."""
    lines: list[str] = []
    if previous_summary and previous_summary.strip():
        lines.append("## 既有阶段摘要")
        lines.append(previous_summary.strip())
    lines.append("## 本轮压缩沉淀（保留关键决策与约束）")
    for turn in turns:
        label = "作者" if turn.role == "user" else "助手" if turn.role == "assistant" else "工具"
        snippet = " ".join(turn.content.split())
        if len(snippet) > 180:
            snippet = snippet[:177] + "..."
        lines.append(f"- [#{turn.seq} {label}] {snippet}")
    return "\n".join(lines)


def plan_compacted_prompt(
    *,
    static_prefix: str,
    prefix_hash: str,
    turns: list[TurnRecord],
    latest_checkpoint_summary: str | None,
    context_limit: int = 128_000,
    keep_recent_turns: int = 6,
    micro_threshold: float = 0.50,
    tier2_threshold: float = 0.70,
    tier3_threshold: float = 0.85,
) -> CompactedPrompt:
    """Compute cache-friendly message array and determine whether Tier 1/2/3 compaction applies."""
    limit = max(4096, context_limit)
    active_turns = [t for t in turns if t.compacted_into_id is None]
    prefix_tokens = estimate_tokens(static_prefix)
    checkpoint_tokens = estimate_tokens(latest_checkpoint_summary or "")
    raw_turn_tokens = sum(t.token_count or estimate_tokens(t.content) for t in active_turns)
    total_raw = prefix_tokens + checkpoint_tokens + raw_turn_tokens
    ratio = total_raw / limit

    tier_applied = "none"
    micro_ids: list[str] = []
    cold_ids: list[str] = []
    effective_summary = latest_checkpoint_summary

    # Tier 1: MicroCompact — fold verbose tool outputs older than the last 3 turns
    working: list[TurnRecord] = []
    recent_cutoff = max(0, len(active_turns) - 3)
    for idx, turn in enumerate(active_turns):
        t_tokens = turn.token_count or estimate_tokens(turn.content)
        if ratio >= micro_threshold and idx < recent_cutoff and turn.is_tool_output and t_tokens > 320:
            tier_applied = "tier1_micro"
            micro_ids.append(turn.id)
            folded = f"[已折叠工具输出 #{turn.seq} · 原约 {t_tokens} tokens · 可按需回查]"
            working.append(
                TurnRecord(
                    id=turn.id,
                    seq=turn.seq,
                    role=turn.role,
                    content=folded,
                    token_count=estimate_tokens(folded),
                    is_tool_output=True,
                )
            )
        else:
            working.append(turn)

    after_t1 = prefix_tokens + checkpoint_tokens + sum(
        t.token_count or estimate_tokens(t.content) for t in working
    )
    ratio = after_t1 / limit

    # Tier 2 / Tier 3: Keep recent N turns verbatim, fold cold tail into structured summary
    if ratio >= tier2_threshold and len(working) > keep_recent_turns:
        cold = working[:-keep_recent_turns]
        hot = working[-keep_recent_turns:]
        cold_ids = [t.id for t in cold]
        effective_summary = synthesize_structured_summary(cold, latest_checkpoint_summary)
        tier_applied = "tier3_recommended" if ratio >= tier3_threshold else "tier2_auto"
        working = hot

    messages: list[dict[str, str]] = []
    if effective_summary:
        messages.append(
            {
                "role": "user",
                "content": f"[历史长对话压缩检查点]\n{effective_summary}",
            }
        )
    for turn in working:
        role = "user" if turn.role in ("user", "tool", "system_checkpoint") else "assistant"
        messages.append({"role": role, "content": turn.content})

    final_tokens = prefix_tokens + sum(estimate_tokens(m["content"]) for m in messages)
    return CompactedPrompt(
        static_prefix=static_prefix,
        prefix_hash=prefix_hash,
        checkpoint_summary=effective_summary,
        messages=tuple(messages),
        estimated_tokens=final_tokens,
        context_limit=limit,
        watermark_ratio=min(1.0, final_tokens / limit),
        tier_applied=tier_applied,
        micro_compacted_ids=tuple(micro_ids),
        cold_tail_ids=tuple(cold_ids),
    )
