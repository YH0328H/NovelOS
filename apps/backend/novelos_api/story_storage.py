"""Author-scoped SQLite storage for non-Canon story revisions."""

from collections.abc import Sequence
from contextlib import nullcontext
from dataclasses import asdict, replace
from datetime import UTC, datetime
from hashlib import sha256
from json import dumps, loads
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import RowMapping, text
from sqlalchemy.orm import Session

from novelos_api.chapter_context import (
    BlueprintSource,
    CanonSource,
    ChapterContext,
    ChapterSource,
    HistoricalSource,
    MemorySource,
    ResearchSource,
    StyleSource,
    VersionConflict,
    WritingSource,
    context_cache,
)
from novelos_api.core.database import Database
from novelos_api.creative_storage import CreativeStorage
from novelos_api.knowledge_packs import specialist_sources
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
    Unavailable,
)
from novelos_api.project_domain.proposals import Scope
from novelos_api.project_domain.sqlite_store import (
    applied_canon,
    applied_entity_canon,
    applied_protected,
)
from novelos_api.research_notes import Assessment, ResearchNote, verified_references
from novelos_api.story_domain import MEDIA_REFERENCE, REFERENCES, StoryDraft, StoryKind
from novelos_api.style_profiles import style_sources

TABLE = "story_draft_revisions"
REVISION = "0009_manuscript_provenance"
_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"
HISTORY_LIMIT = 3
HISTORY_EXCERPT_BYTES = 1600


def digest(payload: str) -> str:
    return sha256(payload.encode()).hexdigest()


def decode(payload: str, checksum: str) -> StoryDraft:
    if len(payload) > 65536 or digest(payload) != checksum:
        raise Unavailable("Story draft checksum mismatch")
    try:
        return StoryDraft.parse(loads(payload))
    except (TypeError, ValueError) as exc:
        raise Unavailable("Invalid story draft revision") from exc


class StoryStorage:
    def __init__(self, database: Database) -> None:
        self._db = database

    @staticmethod
    def _scope(session: Session, actor: Principal, grant: Grant, write: bool) -> dict[str, str]:
        if grant.command is not (Command.WRITE_STORY_DRAFT if write else Command.READ_STORY_DRAFT):
            raise Forbidden()
        actor.require(grant)
        params = {
            "author": str(actor.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }
        project = session.execute(
            text("""SELECT p.archived FROM projects p JOIN branches b
            ON b.project_id=p.id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
            params,
        ).one_or_none()
        if project is None:
            raise NotFound()
        if write and project.archived:
            raise Forbidden()
        if not session.scalar(
            text("SELECT 1 FROM sqlite_master WHERE type='table' AND name=:table"), {"table": TABLE}
        ):
            raise Unavailable("Upgrade the workspace before using story drafts")
        return params

    @staticmethod
    def _latest(session: Session, params: dict[str, str], identifier: UUID) -> RowMapping | None:
        return (
            session.execute(
                text(f"""SELECT * FROM {TABLE} WHERE {_SCOPE} AND id=:id
            ORDER BY version DESC LIMIT 1"""),
                {**params, "id": str(identifier)},
            )
            .mappings()
            .one_or_none()
        )

    @staticmethod
    def _view(row: RowMapping) -> dict[str, Any]:
        draft = decode(row.payload, row.checksum)
        return {"id": row.id, "version": row.version, "updated_at": row.created_at, **asdict(draft)}

    def head(self, actor: Principal, grant: Grant, identifier: UUID) -> dict[str, Any]:
        with self._db.session() as session:
            params = self._scope(session, actor, grant, False)
            row = self._latest(session, params, identifier)
            if row is None:
                raise NotFound()
            return self._view(row)

    def read(
        self, actor: Principal, grant: Grant, identifier: UUID, version: int
    ) -> dict[str, Any]:
        with self._db.session() as session:
            params = self._scope(session, actor, grant, False)
            row = (
                session.execute(
                    text(f"SELECT * FROM {TABLE} WHERE {_SCOPE} AND id=:id AND version=:version"),
                    {**params, "id": str(identifier), "version": version},
                )
                .mappings()
                .one_or_none()
            )
            if row is None:
                raise NotFound()
            return self._view(row)

    def list(self, actor: Principal, grant: Grant, after: UUID | None) -> list[dict[str, Any]]:
        with self._db.session() as session:
            params = self._scope(session, actor, grant, False)
            rows = session.execute(
                text(f"""SELECT r.* FROM {TABLE} r JOIN (
                SELECT id, MAX(version) AS version FROM {TABLE} WHERE {_SCOPE} AND id>:after
                GROUP BY id ORDER BY id LIMIT 20
            ) current ON current.id=r.id AND current.version=r.version
            WHERE r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch ORDER BY r.id"""),
                {**params, "after": str(after) if after is not None else ""},
            ).mappings()
            return [self._view(row) for row in rows]

    def search(
        self,
        actor: Principal,
        grant: Grant,
        query: object,
        after: UUID | None,
        kind: StoryKind | None = None,
    ) -> dict[str, Any]:
        if not isinstance(query, str) or not query.strip() or len(query) > 160 or "\0" in query:
            raise ValueError("Invalid story search query")
        with self._db.session() as session:
            session.execute(text("BEGIN"))
            params = self._scope(session, actor, grant, False)
            rows = (
                session.execute(
                    text(f"""SELECT r.* FROM {TABLE} r
                WHERE {_SCOPE} AND r.id>:after
                AND (:kind IS NULL OR json_extract(r.payload,'$.kind')=:kind)
                AND (instr(lower(json_extract(r.payload,'$.title')), lower(:query))>0
                    OR instr(lower(json_extract(r.payload,'$.notes')), lower(:query))>0)
                AND r.version=(SELECT MAX(h.version) FROM {TABLE} h
                    WHERE h.author_id=r.author_id AND h.project_id=r.project_id
                        AND h.branch_id=r.branch_id AND h.id=r.id)
                ORDER BY r.id LIMIT 21"""),
                    {
                        **params,
                        "query": query.strip(),
                        "after": str(after) if after else "",
                        "kind": kind.value if kind is not None else None,
                    },
                )
                .mappings()
                .all()
            )
            items = []
            for row in rows[:20]:
                draft = decode(row.payload, row.checksum)
                items.append(
                    {"id": row.id, "version": row.version, "title": draft.title, "kind": draft.kind}
                )
            return {"items": items, "next": rows[19].id if len(rows) > 20 else None}

    def list_kind(
        self, actor: Principal, grant: Grant, kind: StoryKind, after: str | None
    ) -> dict[str, Any]:
        with self._db.session() as session:
            session.execute(text("BEGIN"))
            params = self._scope(session, actor, grant, False)
            position, identifier = -1, ""
            if after is not None:
                raw_id, _, raw_version = after.partition(":")
                version = int(raw_version)
                if not 1 <= version < 2**63 or after != f"{UUID(raw_id)}:{version}":
                    raise ValueError("Invalid story page cursor")
                anchor = session.execute(
                    text(
                        f"SELECT payload, checksum FROM {TABLE} WHERE {_SCOPE} "
                        "AND id=:id AND version=:version"
                    ),
                    {**params, "id": raw_id, "version": version},
                ).one_or_none()
                if anchor is None:
                    raise NotFound()
                draft = decode(anchor.payload, anchor.checksum)
                if draft.kind != kind:
                    raise ValueError("Story page cursor belongs to a different kind")
                position, identifier = draft.order if draft.order is not None else -1, raw_id
            rows = (
                session.execute(
                    text(f"""WITH latest AS (
                    SELECT id, MAX(version) AS version FROM {TABLE} WHERE {_SCOPE} GROUP BY id
                ), records AS (
                    SELECT r.*, coalesce(json_extract(r.payload, '$.order'), -1) AS position
                    FROM {TABLE} r JOIN latest ON latest.id=r.id AND latest.version=r.version
                    WHERE r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
                      AND json_extract(r.payload, '$.kind')=:kind
                ) SELECT * FROM records WHERE (position, id) > (:position, :id)
                  ORDER BY position, id LIMIT 21"""),
                    {**params, "kind": kind.value, "position": position, "id": identifier},
                )
                .mappings()
                .all()
            )
            return {
                "items": [self._view(row) for row in rows[:20]],
                "next": f"{rows[19].id}:{rows[19].version}" if len(rows) > 20 else None,
            }

    def connections(
        self,
        actor: Principal,
        grant: Grant,
        identifier: UUID,
        after: UUID | None,
        *,
        include_excerpts: bool = False,
    ) -> dict[str, Any]:
        with self._db.session() as session:
            session.execute(text("BEGIN"))
            params = self._scope(session, actor, grant, False)
            root = self._latest(session, params, identifier)
            if root is None:
                raise NotFound()
            draft = decode(root.payload, root.checksum)

            def edge(row: RowMapping, node: StoryDraft, role: str) -> dict[str, Any]:
                return {
                    "id": row.id,
                    "version": row.version,
                    "kind": node.kind,
                    "title": node.title,
                    "role": role,
                    **({"excerpt": node.notes[:600]} if include_excerpts else {}),
                }

            outgoing = []
            if after is None:
                for role in REFERENCES[draft.kind]:
                    for target in draft.references.get(role, ()):
                        record = self._latest(session, params, target)
                        if record is None:
                            raise Unavailable("Story relationship points to a missing draft")
                        outgoing.append(edge(record, decode(record.payload, record.checksum), role))
            records = (
                session.execute(
                    text(f"""SELECT r.* FROM {TABLE} r
                WHERE r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
                AND r.id>:after AND r.version=(SELECT max(h.version) FROM {TABLE} h
                    WHERE (h.author_id,h.project_id,h.branch_id,h.id)=
                          (r.author_id,r.project_id,r.branch_id,r.id))
                AND EXISTS(SELECT 1 FROM json_each(r.payload,'$.references') roles,
                    json_each(roles.value) targets WHERE roles.key<>'media' AND targets.value=:id)
                ORDER BY r.id LIMIT 21"""),
                    {
                        **params,
                        "id": str(identifier),
                        "after": str(after) if after else "",
                    },
                )
                .mappings()
                .all()
            )
            incoming: list[dict[str, Any]] = []
            for record in records[:20]:
                node = decode(record.payload, record.checksum)
                incoming.extend(
                    edge(record, node, role)
                    for role in REFERENCES[node.kind]
                    if identifier in node.references.get(role, ())
                )
            return {
                "version": root.version,
                "outgoing": outgoing,
                "incoming": incoming,
                "next": records[19].id if len(records) > 20 else None,
            }

    def chapter_context(
        self,
        actor: Principal,
        grant: Grant,
        identifier: UUID,
        version: int,
        byte_budget: int,
        *,
        for_generation: bool = False,
        for_review: bool = False,
        transaction: Session | None = None,
        knowledge_pack: tuple[UUID, int] | None = None,
        blueprint: tuple[UUID, int] | None = None,
    ) -> ChapterContext:
        if not 1024 <= byte_budget <= 65536:
            raise ValueError("Invalid chapter context budget")
        assert grant.project_id is not None and grant.branch_id is not None
        with self._db.session() if transaction is None else nullcontext(transaction) as session:
            if transaction is None:
                session.execute(text("BEGIN"))
            params = self._scope(session, actor, grant, for_generation)

            def source(key: UUID, kind: StoryKind, layer: str, reason: str) -> ChapterSource:
                row = self._latest(session, params, key)
                if row is None:
                    raise NotFound()
                draft = decode(row.payload, row.checksum)
                if draft.kind is not kind:
                    raise ValueError("Unexpected context source kind")
                return ChapterSource(key, row.version, row.created_at, draft, layer, reason)

            chapter = source(identifier, StoryKind.CHAPTER, "L3", "target_chapter")
            if chapter.version != version:
                raise Conflict()
            sources: list[WritingSource] = []
            conflicts: dict[UUID, VersionConflict] = {}
            included_entities: set[UUID] = set()
            scope = (actor.author_id, grant.project_id, grant.branch_id)

            def canonical(record: ChapterSource) -> tuple[CanonSource, StoryDraft] | None:
                applied = applied_entity_canon(session, scope, record.id)
                if applied is None:
                    return None
                entity_version, proposal, at = applied
                assert proposal.subject is not None
                try:
                    draft = StoryDraft.parse(loads(proposal.after_text))
                except (TypeError, ValueError) as exc:
                    raise Unavailable("Invalid applied story entity") from exc
                if record.draft.kind is not draft.kind:
                    raise Unavailable("Applied story entity kind changed")
                canonical_text = proposal.after_text
                if MEDIA_REFERENCE in draft.references:
                    content = loads(canonical_text)
                    content["references"].pop(MEDIA_REFERENCE)
                    canonical_text = dumps(content, ensure_ascii=False, separators=(",", ":"))
                return CanonSource(
                    UUID(proposal.id),
                    entity_version,
                    at,
                    canonical_text,
                    record.id,
                    proposal.subject.title,
                ), draft

            viewpoint = next(iter(chapter.draft.references.get("viewpoint", ())), None)
            if blueprint is not None:
                if viewpoint is not None:
                    raise ValueError("A full blueprint cannot be supplied to a viewpoint chapter")
                read_plan = Grant(Command.READ_BLUEPRINT, grant.project_id, grant.branch_id)
                selected_plan = CreativeStorage(self._db).for_writing(
                    session,
                    Principal(actor.author_id, frozenset({read_plan})),
                    read_plan,
                    *blueprint,
                )

            def add_record(record: ChapterSource, official: tuple[CanonSource, StoryDraft] | None):
                if record.id in included_entities:
                    return
                included_entities.add(record.id)
                if official is None:
                    sources.append(record)
                    return
                canon, applied = official
                sources.append(canon)
                if applied != record.draft:
                    conflicts[record.id] = {
                        "kind": "version_conflict",
                        "entity_id": str(record.id),
                        "canon_version": canon.version,
                        "draft_version": record.version,
                    }

            if viewpoint is not None and not for_review:
                # Only explicit knowledge grants can release narrative text into a viewpoint.
                visible_facts = []
                facts = chapter.draft.references.get("facts", ())
                for key in facts:
                    record = source(key, StoryKind.FACT, "L2", "chapter_fact")
                    applied = canonical(record)
                    effective = applied[1] if applied else record.draft
                    if viewpoint not in effective.references.get("known_by", ()):
                        continue
                    visible_facts.append(key)
                    if applied:
                        canon, draft = applied
                        projected = {**asdict(draft), "references": {}}
                        add_record(
                            record,
                            (replace(canon, text=dumps(projected, ensure_ascii=False)), draft),
                        )
                    else:
                        sources.append(replace(record, draft=replace(record.draft, references={})))
                refs = {"viewpoint": (viewpoint,), "facts": tuple(visible_facts)}
                target = replace(
                    chapter, draft=replace(chapter.draft, title="", notes="", references=refs)
                )
                return context_cache.compile(
                    actor.author_id,
                    grant.project_id,
                    grant.branch_id,
                    [target, *sources],
                    byte_budget,
                    conflicts.values(),
                    for_review=for_review,
                    withheld_facts=len(facts) - len(visible_facts),
                )

            official = applied_canon(session, scope)
            if official is not None:
                proposal, applied_version, applied_at = official
                sources.append(
                    CanonSource(UUID(proposal.id), applied_version, applied_at, proposal.after_text)
                )
            sources.append(chapter)
            if blueprint is not None:
                assert selected_plan.confirmed_text is not None
                sources.append(
                    BlueprintSource(
                        selected_plan.id,
                        selected_plan.version,
                        selected_plan.updated_at.isoformat(),
                        selected_plan.confirmed_text,
                    )
                )
            hint = f"{chapter.draft.title}\n{chapter.draft.notes}"
            selected = None
            research: Sequence[
                tuple[str, int, str, ResearchNote, Assessment, str | None, int | None]
            ]
            if knowledge_pack is None:
                research = verified_references(session, params, hint)
            else:
                selected, research = specialist_sources(session, params, *knowledge_pack, hint)
            sources.extend(
                StyleSource(UUID(row.id), row.version, row.at, layer, row.content)
                for layer, row in style_sources(session, params, identifier)
            )
            if viewpoint is not None:
                pov = source(viewpoint, StoryKind.CHARACTER, "L2", "viewpoint_character")
                add_record(pov, canonical(pov))
            event_links: dict[UUID, tuple[StoryKind, str]] = {}
            for role, kind, reason in (
                ("facts", StoryKind.FACT, "chapter_fact"),
                ("events", StoryKind.EVENT, "chapter_event"),
            ):
                for key in chapter.draft.references.get(role, ()):
                    record = source(key, kind, "L2", reason)
                    applied = canonical(record)
                    effective = applied[1] if applied else record.draft
                    if kind is StoryKind.EVENT:
                        for role_name, linked_kind, inclusion in (
                            ("location", StoryKind.WORLD, "event_location"),
                            ("participants", StoryKind.CHARACTER, "event_participant"),
                        ):
                            for linked in effective.references.get(role_name, ()):
                                event_links.setdefault(linked, (linked_kind, inclusion))
                    if (
                        kind is StoryKind.FACT
                        and viewpoint is not None
                        and viewpoint not in effective.references.get("known_by", ())
                    ):
                        if applied:
                            applied = (replace(applied[0], unknown_to_viewpoint=True), effective)
                        else:
                            record = replace(record, unknown_to_viewpoint=True)
                    add_record(record, applied)
            for arc_id in chapter.draft.references.get("arc", ()):
                arc = source(arc_id, StoryKind.ARC, "L2", "chapter_arc")
                official_arc = canonical(arc)
                effective_arc = official_arc[1] if official_arc else arc.draft
                cast = [
                    source(key, StoryKind.CHARACTER, "L2", "arc_character")
                    for key in effective_arc.references.get("characters", ())
                    if key != viewpoint
                ]
                add_record(arc, official_arc)
                for record in cast:
                    add_record(record, canonical(record))
                assert chapter.draft.order is not None
                past = self._history(session, params, scope, arc_id, chapter.draft.order)
                sources.extend(item for item in past if item.canonical)
                sources.extend(item for item in past if not item.canonical)
            # Expand only explicit one-hop links, after direct chapter and arc sources.
            for key, (kind, reason) in list(event_links.items())[:32]:
                if key not in included_entities:
                    record = source(key, kind, "L2", reason)
                    add_record(record, canonical(record))
            if session.scalar(text("SELECT 1 FROM sqlite_master WHERE name='protected_revisions'")):
                for memory, rev, at in applied_protected(session, scope, "memory", None, 1):
                    if memory.after_text.strip():
                        sources.append(MemorySource(UUID(memory.id), rev, at, memory.after_text))
            sources.extend(
                ResearchSource(
                    UUID(key),
                    rev,
                    at,
                    note.title,
                    note.source,
                    note.excerpt,
                    assessment.confidence,
                    pack,
                    pack_version,
                )
                for key, rev, at, note, assessment, pack, pack_version in research
            )
            package = context_cache.compile(
                actor.author_id,
                grant.project_id,
                grant.branch_id,
                sources,
                byte_budget,
                conflicts.values(),
                for_review=for_review,
            )
            if selected is not None:
                return {**package, "manifest": {**package["manifest"], "knowledge_pack": selected}}
            return package

    @staticmethod
    def _history(
        session: Session, params: dict[str, str], scope: Scope, arc: UUID, before: int
    ) -> tuple[HistoricalSource, ...]:
        rows = session.execute(
            text(f"""WITH heads AS (
                SELECT id, MAX(version) AS version FROM {TABLE} WHERE {_SCOPE} GROUP BY id
            )
            SELECT s.id,s.version AS chapter_version,s.payload,s.checksum,
                   m.version,m.data,m.sha256,m.created_at
            FROM heads h JOIN {TABLE} s ON s.id=h.id AND s.version=h.version
            JOIN ordinary_revisions m ON m.author_id=s.author_id AND m.project_id=s.project_id
                AND m.branch_id=s.branch_id AND m.object_id=s.id
            WHERE s.author_id=:author AND s.project_id=:project AND s.branch_id=:branch
                AND json_extract(s.payload,'$.kind')='chapter'
                AND json_extract(s.payload,'$.references.arc[0]')=:arc
                AND json_extract(s.payload,'$.order')<:before
                AND m.version=(SELECT MAX(r.version) FROM ordinary_revisions r
                    WHERE r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
                        AND r.object_id=s.id)
                AND m.kind='draft_text' AND length(m.data)>0
            ORDER BY json_extract(s.payload,'$.order') DESC,s.id LIMIT :limit"""),
            {**params, "arc": str(arc), "before": before, "limit": HISTORY_LIMIT},
        ).mappings()
        result = []
        for row in rows:
            chapter = decode(row.payload, row.checksum)
            applied = applied_entity_canon(session, scope, UUID(row.id))
            if applied is not None:
                version, proposal, at = applied
                assert proposal.subject is not None
                data = proposal.after_text.encode()
                result.append(
                    HistoricalSource(
                        UUID(proposal.id),
                        version,
                        at,
                        proposal.subject.draft_version,
                        proposal.subject.title,
                        data[-HISTORY_EXCERPT_BYTES:].decode(errors="ignore"),
                        len(data) > HISTORY_EXCERPT_BYTES,
                        canonical=True,
                    )
                )
                continue
            if sha256(row.data).hexdigest() != row.sha256:
                raise Unavailable("Historical manuscript checksum mismatch")
            try:
                body = row.data.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise Unavailable("Invalid historical manuscript encoding") from exc
            if not body.strip():
                continue
            excerpt = row.data[-HISTORY_EXCERPT_BYTES:].decode("utf-8", errors="ignore")
            result.append(
                HistoricalSource(
                    UUID(row.id),
                    row.version,
                    row.created_at,
                    row.chapter_version,
                    chapter.title,
                    excerpt,
                    len(row.data) > HISTORY_EXCERPT_BYTES,
                )
            )
        return tuple(result)

    def require_chapter(
        self,
        session: Session,
        actor: Principal,
        grant: Grant,
        identifier: UUID,
        version: int,
        *,
        write: bool,
        historical: bool = False,
    ) -> None:
        params = self._scope(session, actor, grant, write)
        if historical and not write:
            row = (
                session.execute(
                    text(f"SELECT * FROM {TABLE} WHERE {_SCOPE} AND id=:id AND version=:version"),
                    {**params, "id": str(identifier), "version": version},
                )
                .mappings()
                .one_or_none()
            )
        else:
            row = self._latest(session, params, identifier)
        if row is None or decode(row.payload, row.checksum).kind is not StoryKind.CHAPTER:
            raise NotFound()
        if row.version != version:
            raise Conflict()

    def write(
        self,
        actor: Principal,
        grant: Grant,
        command: UUID,
        identifier: UUID | None,
        expected: int,
        raw: object,
    ) -> dict[str, Any]:
        draft = StoryDraft.parse(raw)
        payload = dumps(
            asdict(draft), default=str, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        )
        fingerprint = digest(dumps([str(identifier), expected, payload], ensure_ascii=False))
        with self._db.session() as session, session.begin():
            session.execute(text("BEGIN IMMEDIATE"))
            params = self._scope(session, actor, grant, True)
            replay = (
                session.execute(
                    text(f"SELECT * FROM {TABLE} WHERE author_id=:author AND command_id=:command"),
                    {**params, "command": str(command)},
                )
                .mappings()
                .one_or_none()
            )
            if replay is not None:
                if (replay.project_id, replay.branch_id, replay.request_hash) != (
                    params["project"],
                    params["branch"],
                    fingerprint,
                ):
                    raise Conflict()
                return self._view(replay)
            if identifier is None:
                if expected != 0:
                    raise Conflict()
                identifier = uuid4()
            else:
                existing = self._latest(session, params, identifier)
                if existing is None:
                    raise NotFound()
                if existing.version != expected:
                    raise Conflict()
                if decode(existing.payload, existing.checksum).kind is not draft.kind:
                    raise ValueError("Story draft kind is immutable")
            for role, links in draft.references.items():
                for link in links:
                    if role == MEDIA_REFERENCE:
                        if not session.scalar(
                            text(f"""SELECT 1 FROM ordinary_revisions WHERE {_SCOPE}
                            AND object_id=:object AND kind='asset' AND version=1"""),
                            {**params, "object": str(link)},
                        ):
                            raise NotFound()
                        continue
                    reference = self._latest(session, params, link)
                    if reference is None:
                        raise NotFound()
                    if (
                        decode(reference.payload, reference.checksum).kind
                        is not REFERENCES[draft.kind][role][0]
                    ):
                        raise ValueError("Story draft reference has the wrong kind")
            at = datetime.now(UTC).isoformat()
            session.execute(
                text(f"""INSERT INTO {TABLE}
                (author_id,project_id,branch_id,id,version,command_id,request_hash,payload,checksum,created_at)
                VALUES (:author,:project,:branch,:id,:version,:command,:fingerprint,:payload,:checksum,:at)"""),
                {
                    **params,
                    "id": str(identifier),
                    "version": expected + 1,
                    "command": str(command),
                    "fingerprint": fingerprint,
                    "payload": payload,
                    "checksum": digest(payload),
                    "at": at,
                },
            )
            return {
                "id": str(identifier),
                "version": expected + 1,
                "updated_at": at,
                **asdict(draft),
            }
