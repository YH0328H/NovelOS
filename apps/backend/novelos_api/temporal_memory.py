"""Tiered A-MEM/Letta memory atoms, Graphiti temporal knowledge graph, HippoRAG multihop recall, and Document RAG."""

from __future__ import annotations

import base64
import io
import json
import math
import re
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from contextlib import nullcontext
from datetime import UTC, datetime
from itertools import pairwise
from typing import Any
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.model_channels import ChannelProvider
from novelos_api.model_gateway import GenerationRequest, ModelError, ModelGateway
from novelos_api.project_domain.model import Command, Forbidden, Grant, NotFound, Principal

_VALID_TIERS = frozenset({"core", "recall", "archival"})
_VALID_STATUS = frozenset({"provisional", "protected"})
_WORD_RE = re.compile(r"[A-Za-z0-9_]+|[\u4e00-\u9fff]")


def _tokenize_for_rag(text_value: str) -> Counter[str]:
    """Hybrid CJK bigram + Latin word tokenizer for zero-dependency offline semantic/lexical RAG."""
    tokens: list[str] = []
    cjk_run: list[str] = []
    for match in _WORD_RE.finditer(text_value.lower()):
        tok = match.group(0)
        if "\u4e00" <= tok <= "\u9fff":
            cjk_run.append(tok)
            tokens.append(tok)
        else:
            if len(cjk_run) >= 2:
                for i in range(len(cjk_run) - 1):
                    tokens.append(cjk_run[i] + cjk_run[i + 1])
            cjk_run.clear()
            tokens.append(tok)
    if len(cjk_run) >= 2:
        for i in range(len(cjk_run) - 1):
            tokens.append(cjk_run[i] + cjk_run[i + 1])
    return Counter(tokens)


def _cosine_score(a: Counter[str], b: Counter[str]) -> float:
    if not a or not b:
        return 0.0
    shared = set(a) & set(b)
    if not shared:
        return 0.0
    dot = sum(a[k] * b[k] for k in shared)
    norm_a = math.sqrt(sum(v * v for v in a.values()))
    norm_b = math.sqrt(sum(v * v for v in b.values()))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def extract_document_text(filename: str, raw_bytes: bytes) -> tuple[str, str]:
    """Parse TXT, Markdown, or DOCX bytes into plain text without external dependencies."""
    lower = filename.lower()
    if lower.endswith(".docx"):
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            xml_bytes = zf.read("word/document.xml")
        root = ET.fromstring(xml_bytes)
        paragraphs: list[str] = []
        for para in root.iter():
            if para.tag.endswith("}p"):
                texts = [n.text for n in para.iter() if n.tag.endswith("}t") and n.text]
                line = "".join(texts).strip()
                if line:
                    paragraphs.append(line)
        return "\n\n".join(paragraphs), "docx"
    fmt = "md" if lower.endswith((".md", ".markdown")) else "txt"
    return raw_bytes.decode("utf-8", errors="replace"), fmt


def chunk_document_text(content: str, *, chunk_size: int = 600, overlap: int = 100) -> list[dict[str, Any]]:
    """Split text into overlapping chunks with exact character offsets for source highlighting."""
    clean = content.replace("\r\n", "\n").strip()
    if not clean:
        return []
    chunks: list[dict[str, Any]] = []
    step = max(120, chunk_size - overlap)
    pos = 0
    seq = 1
    total = len(clean)
    while pos < total:
        end = min(total, pos + chunk_size)
        if end < total:
            # Prefer snapping to paragraph or sentence boundary
            snap = max(clean.rfind("\n", pos + step // 2, end), clean.rfind("。", pos + step // 2, end))
            if snap > pos:
                end = snap + 1
        snippet = clean[pos:end].strip()
        if snippet:
            chunks.append({"seq": seq, "content": snippet, "charStart": pos, "charEnd": end})
            seq += 1
        if end >= total:
            break
        pos = max(pos + 1, end - overlap)
    return chunks


_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"
_ENTITY = re.compile(r"\[\[([^\[\]\n]{1,120})\]\]|「([^「」\n]{1,120})」")
_DIGEST_FIELDS = {
    "stateChanges": ("sourceEntity", "relation", "targetEntity", "evidence"),
    "newForeshadowing": ("title", "detail"),
    "resolvedForeshadowing": (),
}


def _local_digest(content: str) -> dict[str, Any]:
    changes, clues = [], []
    resolved: list[str] = []
    for raw in re.split(r"[。！？!?；;\n]+", content):
        sentence = raw.strip()
        entities = list(_ENTITY.finditer(sentence))
        names = [str(m[1] or m[2]).strip() for m in entities]
        for i, (left, right) in enumerate(pairwise(entities)):
            verb = sentence[left.end():right.start()].strip()
            relation = {"在": "位于", "来到": "位于", "抵达": "位于", "拿着": "持有"}.get(verb, verb)
            if names[i] and names[i + 1] and relation in {"位于", "持有", "状态"}:
                changes.append({"sourceEntity": names[i], "relation": relation,
                                "targetEntity": names[i + 1], "evidence": sentence})
        if re.search(r"已回收|终于揭开|(?:伏笔|秘密)[已被]?揭晓", sentence):
            resolved.extend(name for name in names if name)
        elif re.search(r"伏笔|暗藏|秘密|失踪|约定|怀表", sentence):
            clues.append({"title": (names[-1] if names and names[-1] else sentence)[:120], "detail": sentence})
    return {"stateChanges": changes, "newForeshadowing": clues, "resolvedForeshadowing": resolved}


def _extract_digest(provider: ChannelProvider | None, title: str, content: str) -> tuple[str, str, dict[str, Any]]:
    if provider is not None and provider.allow_work:
        try:
            raw, _ = ModelGateway(provider).generate(GenerationRequest(
                instruction="仅提取正文支持的状态变化、新埋伏笔及明确回收的伏笔。evidence 引用原文。只返回严格 JSON，无结果用空数组。",
                input_text=f"{title[:120]}\n{content}", max_output_tokens=1500,
                schema={"stateChanges": [{"sourceEntity": "人物", "relation": "位于/持有/状态", "targetEntity": "客体", "evidence": "原文短句"}],
                        "newForeshadowing": [{"title": "伏笔标题", "detail": "埋设内容"}],
                        "resolvedForeshadowing": ["已回收伏笔的标题关键词"]},
            ))
            data = json.loads(raw)
            for key, fields in _DIGEST_FIELDS.items():
                if not isinstance(data[key], list):
                    raise TypeError("Expected digest array")
                for item in data[key]:
                    values = [item[field] for field in fields] if fields else [item]
                    if not all(isinstance(value, str) and value.strip() for value in values):
                        raise ValueError("Invalid digest field")
            return provider.name, provider.model, data
        except (ModelError, OSError, ValueError, TypeError, KeyError, RecursionError):
            # Only extraction falls back; never retry a failed database transaction offline.
            return "local", "deterministic", _local_digest(content)
    return "local", "deterministic", _local_digest(content)


class MemoryGraphService:
    """Manages Letta/A-MEM tiered atoms and Graphiti bi-temporal knowledge graph edges."""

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
        archived = db.scalar(
            text(
                """SELECT p.archived FROM projects p JOIN branches b
                ON b.project_id=p.id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""
            ),
            self.scope,
        )
        if archived is None:
            raise NotFound()
        if archived and command is not Command.READ_CAPABILITY:
            raise Forbidden()

    def list_atoms(self, tier: str | None = None) -> list[dict[str, Any]]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            sql = """SELECT id,tier,title,content,tags_json,linked_ids_json,chapter_num,status,updated_at
                FROM memory_atoms
                WHERE author_id=:author AND project_id=:project AND branch_id=:branch"""
            params: dict[str, Any] = dict(self.scope)
            if tier and tier in _VALID_TIERS:
                sql += " AND tier=:tier"
                params["tier"] = tier
            sql += " ORDER BY chapter_num DESC, updated_at DESC LIMIT 200"
            rows = db.execute(text(sql), params).mappings()
            return [
                {
                    "id": str(r["id"]),
                    "tier": str(r["tier"]),
                    "title": str(r["title"]),
                    "content": str(r["content"]),
                    "tags": json.loads(r["tags_json"]),
                    "linkedIds": json.loads(r["linked_ids_json"]),
                    "chapterNum": int(r["chapter_num"]),
                    "status": str(r["status"]),
                    "updatedAt": str(r["updated_at"]),
                }
                for r in rows
            ]

    def foreshadowing_board(self) -> dict[str, Any]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            rows = db.execute(text(f"""SELECT id,title,content,chapter_num AS chapterNum FROM memory_atoms
                WHERE {_SCOPE} AND EXISTS (SELECT 1 FROM json_each(tags_json) WHERE value='foreshadowing:open')
                ORDER BY chapter_num,id"""), self.scope).mappings()
            items = [dict(row) for row in rows]
            latest = db.scalar(text(f"""WITH drafts AS (
                SELECT payload, row_number() OVER (PARTITION BY id ORDER BY version DESC) AS rank
                FROM story_draft_revisions WHERE {_SCOPE})
                SELECT max(ch) FROM (
                    SELECT max(json_extract(payload,'$.order')) AS ch FROM drafts
                    WHERE rank=1 AND json_extract(payload,'$.kind')='chapter'
                    UNION ALL SELECT max(chapter_num) FROM memory_atoms WHERE {_SCOPE}
                    UNION ALL SELECT max(coalesce(valid_to_chapter,valid_from_chapter)) FROM temporal_edges WHERE {_SCOPE}
                )"""), self.scope)
            return {"items": items, "latestChapter": latest or 1}

    def digest_chapter(self, *, chapter_num: int, chapter_title: str, content: str,
                       provider: ChannelProvider | None = None) -> dict[str, Any]:
        if type(chapter_num) is not int or chapter_num < 1 or not isinstance(content, str) or not content.strip():
            raise ValueError("Expected a positive chapter number and nonempty manuscript")
        if not isinstance(chapter_title, str):
            raise TypeError("Invalid chapter title")
        with self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
        name, model, digest = _extract_digest(provider, chapter_title, content.strip()[:12000])
        created = ended = opened = resolved = 0
        with self.db.session() as db:
            db.execute(text("BEGIN IMMEDIATE"))
            self._guard(db, Command.WRITE_CAPABILITY)
            params = {**self.scope, "ch": chapter_num}
            for change in digest["stateChanges"]:
                source, relation, target = (change[k].strip()[:120] for k in _DIGEST_FIELDS["stateChanges"][:3])
                rows = db.execute(text(f"""SELECT id,target_entity,valid_from_chapter,status FROM temporal_edges
                    WHERE {_SCOPE} AND source_entity=:source AND relation=:rel AND valid_to_chapter IS NULL"""),
                    {**params, "source": source, "rel": relation}).mappings().all()
                if any(r["valid_from_chapter"] > chapter_num or
                       (r["status"] == "protected" and r["target_entity"] != target) for r in rows):
                    continue
                for row in rows:
                    if row["target_entity"] != target:
                        self.invalidate_edge(row["id"], valid_to_chapter=chapter_num, session=db)
                        ended += 1
                if not any(r["target_entity"] == target for r in rows):
                    self.save_edge({"sourceEntity": source, "relation": relation, "targetEntity": target,
                                    "evidence": change["evidence"], "validFromChapter": chapter_num,
                                    "status": "provisional"}, session=db)
                    created += 1
            for clue in digest["newForeshadowing"]:
                title = clue["title"].strip()[:120]
                exists = db.scalar(text(f"""SELECT 1 FROM memory_atoms WHERE {_SCOPE} AND title=:title AND chapter_num=:ch
                    AND EXISTS (SELECT 1 FROM json_each(tags_json) WHERE value IN ('foreshadowing:open','foreshadowing:resolved'))"""),
                    {**params, "title": title})
                if not exists:
                    self.save_atom({"title": title, "content": clue["detail"].strip()[:8000], "tier": "recall",
                                    "chapterNum": chapter_num, "tags": ["foreshadowing:open"], "status": "provisional"}, session=db)
                    opened += 1
            for keyword in digest["resolvedForeshadowing"]:
                result = db.execute(text(f"""UPDATE memory_atoms SET tags_json=:tags,updated_at=:now
                    WHERE {_SCOPE} AND status='provisional' AND chapter_num<=:ch AND instr(title,:keyword)>0
                    AND EXISTS (SELECT 1 FROM json_each(tags_json) WHERE value='foreshadowing:open') RETURNING id"""),
                    {**params, "keyword": keyword.strip(), "now": datetime.now(UTC).isoformat(),
                     "tags": json.dumps(["foreshadowing:resolved", f"resolved_ch:{chapter_num}"])})
                resolved += len(result.all())
            db.commit()
        return {"provider": name, "model": model, "createdEdges": created, "invalidatedEdges": ended,
                "newForeshadowingCount": opened, "resolvedForeshadowingCount": resolved,
                "summary": f"新增状态边 {created} 条，结束旧边 {ended} 条；新埋伏笔 {opened} 条，回收 {resolved} 条。"}

    def save_atom(self, data: dict[str, Any], *, session: Session | None = None) -> dict[str, Any]:
        raw_id = data.get("id")
        aid = str(raw_id).strip() if isinstance(raw_id, str) and raw_id.strip() else str(uuid4())
        tier = str(data.get("tier", "core"))
        if tier not in _VALID_TIERS:
            raise ValueError("Invalid memory tier")
        title = str(data.get("title", "")).strip()
        content = str(data.get("content", "")).strip()
        if not 1 <= len(title) <= 120 or not 1 <= len(content) <= 8000:
            raise ValueError("Invalid memory atom title or content")
        tags = [str(t).strip() for t in (data.get("tags") or []) if str(t).strip()][:16]
        linked = [str(x).strip() for x in (data.get("linkedIds") or []) if str(x).strip()][:32]
        chapter_num = max(1, int(data.get("chapterNum", 1)))
        status = str(data.get("status", "provisional"))
        if status not in _VALID_STATUS:
            raise ValueError("Invalid memory status")
        now = datetime.now(UTC).isoformat()
        with nullcontext(session) if session is not None else self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
            db.execute(
                text(
                    """INSERT OR REPLACE INTO memory_atoms
                    (author_id,project_id,branch_id,id,tier,title,content,tags_json,
                     linked_ids_json,chapter_num,status,updated_at)
                    VALUES (:author,:project,:branch,:id,:tier,:title,:content,:tags,:linked,:ch,:status,:now)"""
                ),
                {
                    **self.scope,
                    "id": aid,
                    "tier": tier,
                    "title": title,
                    "content": content,
                    "tags": json.dumps(tags, ensure_ascii=False),
                    "linked": json.dumps(linked, ensure_ascii=False),
                    "ch": chapter_num,
                    "status": status,
                    "now": now,
                },
            )
            if session is None:
                db.commit()
        return {
            "id": aid,
            "tier": tier,
            "title": title,
            "content": content,
            "tags": tags,
            "linkedIds": linked,
            "chapterNum": chapter_num,
            "status": status,
            "updatedAt": now,
        }

    def list_edges(self, chapter_num: int | None = None) -> list[dict[str, Any]]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            sql = """SELECT id,source_entity,relation,target_entity,valid_from_chapter,
                valid_to_chapter,evidence,status,updated_at
                FROM temporal_edges
                WHERE author_id=:author AND project_id=:project AND branch_id=:branch"""
            params: dict[str, Any] = dict(self.scope)
            if chapter_num is not None:
                sql += " AND valid_from_chapter<=:ch AND (valid_to_chapter IS NULL OR valid_to_chapter>=:ch)"
                params["ch"] = int(chapter_num)
            sql += " ORDER BY valid_from_chapter ASC, updated_at DESC LIMIT 300"
            rows = db.execute(text(sql), params).mappings()
            return [self._edge_view(dict(r)) for r in rows]

    def save_edge(self, data: dict[str, Any], *, session: Session | None = None) -> dict[str, Any]:
        raw_id = data.get("id")
        eid = str(raw_id).strip() if isinstance(raw_id, str) and raw_id.strip() else str(uuid4())
        src = str(data.get("sourceEntity", "")).strip()
        rel = str(data.get("relation", "")).strip()
        tgt = str(data.get("targetEntity", "")).strip()
        if not src or not rel or not tgt:
            raise ValueError("Source, relation, and target are required")
        valid_from = max(1, int(data.get("validFromChapter", 1)))
        raw_to = data.get("validToChapter")
        valid_to = int(raw_to) if raw_to is not None else None
        if valid_to is not None and valid_to < valid_from:
            raise ValueError("validToChapter must be >= validFromChapter")
        evidence = str(data.get("evidence", "")).strip()[:2000]
        status = str(data.get("status", "provisional"))
        if status not in _VALID_STATUS:
            raise ValueError("Invalid edge status")
        now = datetime.now(UTC).isoformat()
        with nullcontext(session) if session is not None else self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
            db.execute(
                text(
                    """INSERT OR REPLACE INTO temporal_edges
                    (author_id,project_id,branch_id,id,source_entity,relation,target_entity,
                     valid_from_chapter,valid_to_chapter,evidence,status,updated_at)
                    VALUES (:author,:project,:branch,:id,:src,:rel,:tgt,:vf,:vt,:ev,:status,:now)"""
                ),
                {
                    **self.scope,
                    "id": eid,
                    "src": src[:120],
                    "rel": rel[:120],
                    "tgt": tgt[:120],
                    "vf": valid_from,
                    "vt": valid_to,
                    "ev": evidence,
                    "status": status,
                    "now": now,
                },
            )
            if session is None:
                db.commit()
        return {
            "id": eid,
            "sourceEntity": src[:120],
            "relation": rel[:120],
            "targetEntity": tgt[:120],
            "validFromChapter": valid_from,
            "validToChapter": valid_to,
            "evidence": evidence,
            "status": status,
            "updatedAt": now,
        }

    def invalidate_edge(self, edge_id: str, valid_to_chapter: int, *, session: Session | None = None) -> dict[str, Any]:
        """End-date a temporal edge without deleting historical truth (Graphiti pattern)."""
        now = datetime.now(UTC).isoformat()
        with nullcontext(session) if session is not None else self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
            row = (
                db.execute(
                    text(
                        """SELECT id,source_entity,relation,target_entity,valid_from_chapter,
                        valid_to_chapter,evidence,status,updated_at
                        FROM temporal_edges
                        WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:id"""
                    ),
                    {**self.scope, "id": edge_id},
                )
                .mappings()
                .first()
            )
            if row is None:
                raise NotFound()
            if valid_to_chapter < int(row["valid_from_chapter"]):
                raise ValueError("validToChapter cannot be earlier than validFromChapter")
            db.execute(
                text(
                    """UPDATE temporal_edges SET valid_to_chapter=:vt, updated_at=:now
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:id"""
                ),
                {**self.scope, "vt": valid_to_chapter, "now": now, "id": edge_id},
            )
            if session is None:
                db.commit()
            updated = dict(row)
            updated["valid_to_chapter"] = valid_to_chapter
            updated["updated_at"] = now
            return self._edge_view(updated)

    def multihop_recall(
        self,
        seed_entities: list[str],
        *,
        chapter_num: int,
        max_hops: int = 2,
    ) -> dict[str, Any]:
        """HippoRAG-inspired multi-hop graph traversal filtered by chapter validity window."""
        edges = self.list_edges(chapter_num=chapter_num)
        frontier = {s.strip().lower() for s in seed_entities if s.strip()}
        visited_entities = set(frontier)
        recalled_edges: list[dict[str, Any]] = []
        seen_edge_ids: set[str] = set()

        for hop in range(1, max(1, min(max_hops, 4)) + 1):
            next_frontier: set[str] = set()
            for edge in edges:
                if edge["id"] in seen_edge_ids:
                    continue
                s_low = edge["sourceEntity"].lower()
                t_low = edge["targetEntity"].lower()
                if s_low in frontier or t_low in frontier:
                    seen_edge_ids.add(edge["id"])
                    recalled_edges.append({**edge, "hop": hop})
                    if s_low not in visited_entities:
                        next_frontier.add(s_low)
                    if t_low not in visited_entities:
                        next_frontier.add(t_low)
            if not next_frontier:
                break
            visited_entities |= next_frontier
            frontier = next_frontier

        return {
            "chapterNum": chapter_num,
            "seedEntities": seed_entities,
            "edges": recalled_edges,
        }

    @staticmethod
    def _edge_view(row: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": str(row["id"]),
            "sourceEntity": str(row["source_entity"]),
            "relation": str(row["relation"]),
            "targetEntity": str(row["target_entity"]),
            "validFromChapter": int(row["valid_from_chapter"]),
            "validToChapter": int(row["valid_to_chapter"]) if row["valid_to_chapter"] is not None else None,
            "evidence": str(row["evidence"]),
            "status": str(row["status"]),
            "updatedAt": str(row["updated_at"]),
        }


class DocumentRagService:
    """Workspace-scoped drop-in document RAG supporting TXT, Markdown, and DOCX."""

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
        archived = db.scalar(
            text(
                """SELECT p.archived FROM projects p JOIN branches b
                ON b.project_id=p.id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""
            ),
            self.scope,
        )
        if archived is None:
            raise NotFound()
        if archived and command is not Command.READ_CAPABILITY:
            raise Forbidden()

    def list_documents(self) -> list[dict[str, Any]]:
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            rows = db.execute(
                text(
                    """SELECT id,filename,format,char_count AS charCount,
                    chunk_count AS chunkCount,created_at AS createdAt
                    FROM rag_documents
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch
                    ORDER BY created_at DESC LIMIT 100"""
                ),
                self.scope,
            ).mappings()
            return [dict(r) for r in rows]

    def import_document(self, filename: str, content_base64: str) -> dict[str, Any]:
        clean_name = filename.strip()[:180]
        if not clean_name:
            raise ValueError("Invalid filename")
        raw = base64.b64decode(content_base64, validate=True)
        if len(raw) > 8 * 1024 * 1024:
            raise ValueError("Document exceeds 8 MiB limit")
        extracted, fmt = extract_document_text(clean_name, raw)
        chunks = chunk_document_text(extracted)
        if not chunks:
            raise ValueError("Document contains no extractable text")
        doc_id = str(uuid4())
        now = datetime.now(UTC).isoformat()
        with self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
            db.execute(
                text(
                    """INSERT INTO rag_documents
                    (author_id,project_id,branch_id,id,filename,format,char_count,chunk_count,created_at)
                    VALUES (:author,:project,:branch,:id,:fn,:fmt,:chars,:cnt,:now)"""
                ),
                {
                    **self.scope,
                    "id": doc_id,
                    "fn": clean_name,
                    "fmt": fmt,
                    "chars": len(extracted),
                    "cnt": len(chunks),
                    "now": now,
                },
            )
            for chunk in chunks:
                db.execute(
                    text(
                        """INSERT INTO rag_chunks
                        (author_id,document_id,id,seq,content,char_start,char_end)
                        VALUES (:author,:doc,:id,:seq,:content,:cs,:ce)"""
                    ),
                    {
                        "author": self.scope["author"],
                        "doc": doc_id,
                        "id": str(uuid4()),
                        "seq": chunk["seq"],
                        "content": chunk["content"],
                        "cs": chunk["charStart"],
                        "ce": chunk["charEnd"],
                    },
                )
            db.commit()
        return {
            "id": doc_id,
            "filename": clean_name,
            "format": fmt,
            "charCount": len(extracted),
            "chunkCount": len(chunks),
            "createdAt": now,
        }

    def delete_document(self, document_id: str) -> None:
        with self.db.session() as db:
            self._guard(db, Command.WRITE_CAPABILITY)
            row = db.execute(
                text(
                    """SELECT 1 FROM rag_documents
                    WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND id=:id"""
                ),
                {**self.scope, "id": document_id},
            ).first()
            if row is None:
                raise NotFound()
            db.execute(
                text("DELETE FROM rag_chunks WHERE author_id=:author AND document_id=:id"),
                {"author": self.scope["author"], "id": document_id},
            )
            db.execute(
                text("DELETE FROM rag_documents WHERE author_id=:author AND id=:id"),
                {"author": self.scope["author"], "id": document_id},
            )
            db.commit()

    def search(self, query: str, top_k: int = 8) -> list[dict[str, Any]]:
        clean = query.strip()
        if not clean:
            return []
        q_vec = _tokenize_for_rag(clean)
        with self.db.session() as db:
            self._guard(db, Command.READ_CAPABILITY)
            rows = db.execute(
                text(
                    """SELECT c.id, c.document_id, d.filename, c.seq, c.content, c.char_start, c.char_end
                    FROM rag_chunks c
                    JOIN rag_documents d ON d.author_id=c.author_id AND d.id=c.document_id
                    WHERE d.author_id=:author AND d.project_id=:project AND d.branch_id=:branch"""
                ),
                self.scope,
            ).mappings()
            scored: list[tuple[float, dict[str, Any]]] = []
            for r in rows:
                content = str(r["content"])
                score = _cosine_score(q_vec, _tokenize_for_rag(content))
                if clean.lower() in content.lower():
                    score += 0.35
                if score > 0.0:
                    scored.append(
                        (
                            round(score, 4),
                            {
                                "chunkId": str(r["id"]),
                                "documentId": str(r["document_id"]),
                                "filename": str(r["filename"]),
                                "seq": int(r["seq"]),
                                "score": round(score, 4),
                                "content": content,
                                "charStart": int(r["char_start"]),
                                "charEnd": int(r["char_end"]),
                            },
                        )
                    )
        scored.sort(key=lambda item: item[0], reverse=True)
        return [item[1] for item in scored[: max(1, min(top_k, 20))]]
