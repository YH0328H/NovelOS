"""Versioned citations and author assessments. URLs are stored, never executed."""

from dataclasses import asdict, dataclass, replace
from datetime import UTC, date, datetime, timedelta
from enum import StrEnum
from hashlib import sha256
from json import dumps, loads
from re import findall
from urllib.parse import urlsplit
from uuid import UUID, uuid4, uuid5

from sqlalchemy import RowMapping, text
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
    Unavailable,
)

REVISION = "0010_research_notes"
SEARCH_REVISION = "0011_research_search"
_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"
_LIMITS = {
    "title": 200,
    "creator": 200,
    "source": 300,
    "url": 2048,
    "published": 10,
    "accessed": 10,
    "excerpt": 4096,
}
_REVIEW_FILTERS = {
    "revision_changed": "member.note_version<>r.version",
    "provisional": "r.status='Provisional'",
    "contested": "r.status='Contested'",
    "deprecated": "r.status='Deprecated'",
    "stale": "r.status='Verified' AND r.accessed<>'' AND r.accessed<=:cutoff",
    "incomplete": "r.creator='' OR r.published='' OR r.accessed=''",
    "same_source": """EXISTS(SELECT 1 FROM current other WHERE other.id<>r.id AND
        ((r.url<>'' AND r.url=other.url) OR (r.source=other.source AND r.title=other.title)))""",
    "citation_conflict": """r.url<>'' AND EXISTS(SELECT 1 FROM current other
        WHERE other.id<>r.id AND r.url=other.url AND (
            (r.creator<>'' AND other.creator<>'' AND r.creator<>other.creator)
            OR (r.published<>'' AND other.published<>'' AND r.published<>other.published)))""",
}


class ResearchStatus(StrEnum):
    PROVISIONAL = "Provisional"
    VERIFIED = "Verified"
    CONTESTED = "Contested"
    DEPRECATED = "Deprecated"


@dataclass(frozen=True, slots=True)
class Assessment:
    status: ResearchStatus = ResearchStatus.PROVISIONAL
    confidence: int | None = None
    rationale: str = ""

    @classmethod
    def parse(cls, raw: object) -> "Assessment":
        if not isinstance(raw, dict) or raw.keys() != {"status", "confidence", "rationale"}:
            raise ValueError("Invalid evidence assessment")
        status = ResearchStatus(raw["status"])
        confidence, reason = raw["confidence"], raw["rationale"]
        if (
            not isinstance(reason, str)
            or len(reason) > 1000
            or "\0" in reason
            or confidence is not None
            and (type(confidence) is not int or not 0 <= confidence <= 100)
            or status is not ResearchStatus.PROVISIONAL
            and not reason.strip()
            or status is ResearchStatus.VERIFIED
            and confidence is None
        ):
            raise ValueError("Invalid assessment evidence or confidence")
        return cls(status, confidence, reason.strip())


@dataclass(frozen=True, slots=True)
class ResearchNote:
    title: str
    creator: str
    source: str
    url: str
    published: str
    accessed: str
    excerpt: str

    @classmethod
    def parse(cls, raw: object) -> "ResearchNote":
        if not isinstance(raw, dict) or raw.keys() != _LIMITS.keys():
            raise ValueError("Invalid citation fields")
        fields: dict[str, str] = {}
        for key, limit in _LIMITS.items():
            value = raw[key]
            if not isinstance(value, str) or len(value) > limit or "\0" in value:
                raise ValueError("Invalid citation text")
            fields[key] = value.strip()
        if not all(fields[key] for key in ("title", "source", "excerpt")):
            raise ValueError("A citation needs title, source and evidence")
        for key in ("published", "accessed"):
            if fields[key] and date.fromisoformat(fields[key]).isoformat() != fields[key]:
                raise ValueError("Expected a citation date in YYYY-MM-DD")
        if fields["url"]:
            url = urlsplit(fields["url"])
            if (
                url.scheme not in ("http", "https")
                or not url.hostname
                or url.username
                or url.password
            ):
                raise ValueError("Invalid source URL")
        return cls(**fields)


def checksum(payload: str) -> str:
    return sha256(payload.encode()).hexdigest()


def _decode_revision(payload: str, digest: str) -> tuple[ResearchNote, Assessment, list[dict]]:
    if checksum(payload) != digest:
        raise Unavailable("Research revision checksum mismatch")
    try:
        fields = loads(payload)
        if not isinstance(fields, dict):
            raise TypeError("Invalid research payload")
        assessment = (
            Assessment.parse(fields.pop("assessment")) if "assessment" in fields else Assessment()
        )
        origins = fields.pop("origins", [])
        if (
            not isinstance(origins, list)
            or len(origins) > 2
            or any(
                not isinstance(ref, dict)
                or ref.keys() != {"id", "version"}
                or not isinstance(ref["id"], str)
                or str(UUID(ref["id"])) != ref["id"]
                or type(ref["version"]) is not int
                or ref["version"] < 1
                for ref in origins
            )
        ):
            raise ValueError("Invalid research origins")
        return ResearchNote.parse(fields), assessment, origins
    except (ValueError, TypeError) as exc:
        raise Unavailable("Invalid research revision") from exc


def decode_record(payload: str, digest: str) -> tuple[ResearchNote, Assessment]:
    note, assessment, _ = _decode_revision(payload, digest)
    return note, assessment


def decode(payload: str, digest: str) -> ResearchNote:
    return decode_record(payload, digest)[0]


def research_terms(text_hint: str) -> tuple[str, str]:
    terms: list[str] = []
    short: list[str] = []
    for part in findall(r"[\u3400-\u9fff]+|[^\W\d_\u3400-\u9fff]+", text_hint.lower()):
        han = "\u3400" <= part[0] <= "\u9fff"
        if han and len(part) == 2:
            short.append(part)
        elif han and len(part) > 3:
            terms.extend(part[start : start + 3] for start in range(min(len(part) - 2, 16)))
        elif len(part) >= 3:
            terms.append(part[:48])
    return (
        " OR ".join(f'"{key}"' for key in list(dict.fromkeys(terms))[:16]),
        dumps(list(dict.fromkeys(short))[:12], ensure_ascii=False),
    )


SHORT_RESEARCH_MATCH = """EXISTS(SELECT 1 FROM json_each(:short_terms) term
    WHERE instr(json_extract(r.payload,'$.title'),term.value)>0
       OR instr(json_extract(r.payload,'$.source'),term.value)>0
       OR instr(json_extract(r.payload,'$.creator'),term.value)>0
       OR instr(json_extract(r.payload,'$.excerpt'),term.value)>0)"""


def ranked_research_sql(query: str) -> str:
    if not query:
        return "SELECT NULL AS rowid,NULL AS rank WHERE 0"
    return "SELECT rowid,rank FROM research_search WHERE research_search MATCH :query"


def verified_references(
    db: Session, params: dict[str, str], text_hint: str
) -> list[tuple[str, int, str, ResearchNote, Assessment, str | None, int | None]]:
    query, short_terms = research_terms(text_hint)
    if (not query and short_terms == "[]") or not db.scalar(
        text("SELECT 1 FROM sqlite_master WHERE name='research_search'"),
    ):
        return []
    pack_index = db.scalar(text("SELECT 1 FROM sqlite_master WHERE name='knowledge_pack_members'"))
    pack_join = (
        """LEFT JOIN (
        SELECT m.note_id,m.note_version,p.id,p.version,
            row_number() OVER(PARTITION BY m.note_id,m.note_version ORDER BY p.id) AS priority
        FROM knowledge_pack_members m JOIN knowledge_packs p
            ON (p.author_id,p.project_id,p.branch_id,p.id,p.version)=
               (m.author_id,m.project_id,m.branch_id,m.pack_id,m.pack_version)
        WHERE p.author_id=:author AND p.project_id=:project AND p.branch_id=:branch AND p.enabled=1
            AND NOT EXISTS(SELECT 1 FROM knowledge_packs h
                WHERE (h.author_id,h.project_id,h.branch_id,h.id)=(p.author_id,p.project_id,p.branch_id,p.id)
                    AND h.version>p.version)
    ) pack ON pack.note_id=r.id AND pack.note_version=r.version AND pack.priority=1"""
        if pack_index
        else ""
    )
    pack_fields = (
        "pack.id AS pack_id,pack.version AS pack_version"
        if pack_index
        else "NULL AS pack_id,NULL AS pack_version"
    )
    rows = db.execute(
        text(f"""WITH ranked AS ({ranked_research_sql(query)}),
        candidates AS (
            SELECT rowid,rank FROM ranked
            UNION ALL
            SELECT r.rowid,NULL FROM research_revisions r
            WHERE :short_terms<>'[]' AND r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
            AND json_extract(r.payload,'$.assessment.status')='Verified' AND {SHORT_RESEARCH_MATCH}
            AND r.rowid NOT IN (SELECT rowid FROM ranked)
        )
        SELECT r.id,r.version,r.at,r.payload,r.checksum,{pack_fields}
        FROM candidates f JOIN research_revisions r ON r.rowid=f.rowid
        {pack_join}
        WHERE r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
        AND json_extract(r.payload,'$.assessment.status')='Verified'
        AND NOT EXISTS(SELECT 1 FROM research_revisions h WHERE h.author_id=r.author_id
            AND h.project_id=r.project_id AND h.branch_id=r.branch_id AND h.id=r.id
            AND h.version>r.version)
        ORDER BY pack_id IS NULL,f.rank IS NULL,f.rank,r.id LIMIT 6"""),
        {
            **params,
            "query": query,
            "short_terms": short_terms,
        },
    )
    return [
        (
            row.id,
            row.version,
            row.at,
            *decode_record(row.payload, row.checksum),
            row.pack_id,
            row.pack_version,
        )
        for row in rows
    ]


class ResearchStorage:
    def __init__(self, database: Database) -> None:
        self._db = database

    @staticmethod
    def _scope(db: Session, principal: Principal, grant: Grant, *, write: bool) -> dict[str, str]:
        if grant.command is not (Command.WRITE_RESEARCH if write else Command.READ_RESEARCH):
            raise Forbidden()
        principal.require(grant)
        params = {
            "author": str(principal.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }
        archived = db.execute(
            text("""SELECT p.archived FROM projects p JOIN branches b
            ON b.project_id=p.id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
            params,
        ).scalar_one_or_none()
        if archived is None:
            raise NotFound()
        if write and archived:
            raise Forbidden()
        return params

    @staticmethod
    def _view(row: RowMapping) -> dict[str, object]:
        note, assessment, origins = _decode_revision(row.payload, row.checksum)
        return {
            **asdict(note),
            **asdict(assessment),
            **({"origins": origins} if origins else {}),
            "id": row.id,
            "version": row.version,
            "updatedAt": row.at,
        }

    def save(
        self,
        principal: Principal,
        grant: Grant,
        command: UUID,
        identifier: UUID | None,
        expected: int,
        raw: object,
    ) -> dict[str, object]:
        note = ResearchNote.parse(raw)
        if (identifier is None) != (expected == 0):
            raise ValueError("Invalid research base version")
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            params = self._scope(db, principal, grant, write=True)
            return self._append(db, params, command, identifier, expected, note, None)

    def refresh_access(
        self,
        principal: Principal,
        grant: Grant,
        command: UUID,
        identifier: UUID,
        expected: int,
        accessed: object,
    ) -> dict[str, object]:
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            params = self._scope(db, principal, grant, write=True)
            row = db.execute(
                text(f"""SELECT payload,checksum FROM research_revisions
                WHERE {_SCOPE} AND id=:id AND version=:version"""),
                {**params, "id": str(identifier), "version": expected},
            ).first()
            if row is None:
                self._head(db, params, identifier)
                raise Conflict()
            note, assessment = decode_record(row.payload, row.checksum)
            if assessment.status is not ResearchStatus.VERIFIED:
                raise Conflict()
            refreshed = ResearchNote.parse({**asdict(note), "accessed": accessed})
            if not note.accessed < refreshed.accessed <= date.today().isoformat():
                raise ValueError("Expected a later access date no later than today")
            return self._append(db, params, command, identifier, expected, refreshed, assessment)

    def import_text(
        self,
        principal: Principal,
        grant: Grant,
        command: UUID,
        title: object,
        source: object,
        content: object,
    ) -> list[str]:
        if (
            not isinstance(title, str)
            or not 1 <= len(title.strip()) <= 180
            or not isinstance(source, str)
            or not 1 <= len(source.strip()) <= 300
            or not isinstance(content, str)
            or not content.strip()
            or len(content) > 131072
            or "\0" in content
        ):
            raise ValueError("Invalid local research document")
        remaining = content.replace("\r\n", "\n").replace("\r", "\n").strip()
        chunks: list[str] = []
        while remaining:
            limit = 4096
            if len(remaining) > limit:
                split = max(remaining.rfind("\n", 2048, limit), remaining.rfind(" ", 2048, limit))
                if split >= 0:
                    limit = split
            chunks.append(remaining[:limit].rstrip())
            remaining = remaining[limit:].lstrip()
        notes = [
            ResearchNote.parse(
                {
                    "title": title.strip()
                    if len(chunks) == 1
                    else f"{title.strip()} [{index + 1}/{len(chunks)}]",
                    "source": source,
                    "excerpt": chunk,
                    "creator": "",
                    "url": "",
                    "published": "",
                    "accessed": "",
                }
            )
            for index, chunk in enumerate(chunks)
        ]
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            params = self._scope(db, principal, grant, write=True)

            def slot(index: int) -> UUID:
                return uuid5(command, f"novelos-research-text:{index}")

            def exists(index: int) -> bool:
                return bool(
                    db.scalar(
                        text("""SELECT 1 FROM research_revisions
                    WHERE author_id=:author AND command_id=:command"""),
                        {**params, "command": str(slot(index))},
                    )
                )

            if exists(0) and (not exists(len(notes) - 1) or exists(len(notes))):
                raise Conflict()
            return [
                str(self._append(db, params, slot(index), None, 0, note, None)["id"])
                for index, note in enumerate(notes)
            ]

    def assess(
        self,
        principal: Principal,
        grant: Grant,
        command: UUID,
        identifier: UUID,
        expected: int,
        raw: object,
    ) -> dict[str, object]:
        assessment = Assessment.parse(raw)
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            params = self._scope(db, principal, grant, write=True)
            source = db.execute(
                text(f"""SELECT payload,checksum FROM research_revisions
                WHERE {_SCOPE} AND id=:id AND version=:version"""),
                {**params, "id": str(identifier), "version": expected},
            ).one_or_none()
            if source is None:
                raise NotFound()
            note, previous = decode_record(source.payload, source.checksum)
            if assessment == previous:
                raise Conflict()
            return self._append(db, params, command, identifier, expected, note, assessment)

    @staticmethod
    def _can_retire(source: Assessment, target: Assessment) -> bool:
        return (
            source.status != ResearchStatus.DEPRECATED
            and target.status != ResearchStatus.DEPRECATED
            and (source == target or source == Assessment())
        )

    @staticmethod
    def _merge_note(left: ResearchNote, right: ResearchNote) -> ResearchNote | None:
        # A shared URL alone does not establish identical editions or authorship.
        if left.excerpt == right.excerpt or replace(left, excerpt=right.excerpt) != right:
            return None
        excerpt = f"{left.excerpt}\n\n{right.excerpt}"
        if len(excerpt) > _LIMITS["excerpt"]:
            return None
        return replace(left, excerpt=excerpt)

    @staticmethod
    def _head(db: Session, params: dict[str, str], identifier: UUID):
        row = (
            db.execute(
                text(f"""SELECT * FROM research_revisions WHERE {_SCOPE} AND id=:id
            ORDER BY version DESC LIMIT 1"""),
                {**params, "id": str(identifier)},
            )
            .mappings()
            .first()
        )
        if row is None:
            raise NotFound()
        return row

    def review(self, principal: Principal, grant: Grant, identifier: UUID, expected: int) -> dict:
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN"))
            params = self._scope(db, principal, grant, write=False)
            head = self._head(db, params, identifier)
            if head.version != expected:
                raise Conflict()
            note, assessment = decode_record(head.payload, head.checksum)
            rows = (
                db.execute(
                    text(f"""SELECT * FROM research_revisions r WHERE {_SCOPE} AND id<>:id
                AND ((:url<>'' AND json_extract(payload,'$.url')=:url)
                OR (json_extract(payload,'$.source')=:source AND json_extract(payload,'$.title')=:title))
                AND NOT EXISTS(SELECT 1 FROM research_revisions h WHERE h.author_id=r.author_id
                    AND h.project_id=r.project_id AND h.branch_id=r.branch_id AND h.id=r.id AND h.version>r.version)
                AND coalesce(json_extract(payload,'$.assessment.status'),'Provisional')<>'Deprecated'
                ORDER BY (CASE WHEN :url<>'' AND json_extract(payload,'$.url')=:url AND (
                    (:creator<>'' AND json_extract(payload,'$.creator') NOT IN ('', :creator))
                    OR (:published<>'' AND json_extract(payload,'$.published') NOT IN ('', :published)))
                    THEN 0 ELSE 1 END), id LIMIT 21"""),
                    {
                        **params,
                        "id": str(identifier),
                        "url": note.url,
                        "creator": note.creator,
                        "published": note.published,
                        "source": note.source,
                        "title": note.title,
                    },
                )
                .mappings()
                .all()
            )
            matches = []
            for row in rows[:20]:
                candidate, state = decode_record(row.payload, row.checksum)
                differences = {
                    field: {"selected": left, "candidate": right}
                    for field in ("creator", "published")
                    if note.url
                    and candidate.url == note.url
                    and (left := getattr(note, field))
                    and (right := getattr(candidate, field))
                    and left != right
                }
                matches.append(
                    {
                        "id": row.id,
                        "version": row.version,
                        "title": candidate.title,
                        "excerpt": candidate.excerpt,
                        "status": state.status,
                        "duplicate": candidate == note,
                        "citationDifferences": differences,
                        "canRetire": candidate == note and self._can_retire(assessment, state),
                        "canMerge": assessment.status is not ResearchStatus.DEPRECATED
                        and self._merge_note(note, candidate) is not None,
                    }
                )
            return {
                "missing": [
                    key
                    for key in ("creator", "url", "published", "accessed")
                    if not getattr(note, key)
                ],
                "status": assessment.status,
                "matches": matches,
                "hasMore": len(rows) > 20,
            }

    def review_queue(
        self,
        principal: Principal,
        grant: Grant,
        category: object,
        after: UUID | None,
        *,
        pack: tuple[UUID, int] | None = None,
    ) -> dict:
        if not isinstance(category, str) or category not in _REVIEW_FILTERS:
            raise ValueError("Unknown research review category")
        if category == "revision_changed" and pack is None:
            raise ValueError("Revision comparison requires a knowledge pack")
        cutoff = (datetime.now(UTC).date() - timedelta(days=365)).isoformat()
        with self._db.session() as db:
            db.execute(text("BEGIN"))
            scope_params = self._scope(db, principal, grant, write=False)
            params: dict[str, object] = dict(scope_params)
            membership, pinned = "", "NULL"
            if pack is not None:
                params.update(pack=str(pack[0]), pack_version=pack[1])
                if not db.scalar(
                    text("SELECT 1 FROM sqlite_master WHERE name='knowledge_packs'")
                ) or not db.scalar(
                    text(
                        f"SELECT 1 FROM knowledge_packs WHERE {_SCOPE} AND id=:pack AND version=:pack_version"
                    ),
                    params,
                ):
                    raise NotFound()
                membership = """JOIN knowledge_pack_members member ON member.author_id=:author
                    AND member.project_id=:project AND member.branch_id=:branch AND member.pack_id=:pack
                    AND member.pack_version=:pack_version AND member.note_id=r.id"""
                pinned = "member.note_version"
            predicate = _REVIEW_FILTERS[category]
            rows = (
                db.execute(
                    text(f"""WITH current AS (
                SELECT id,version,payload,checksum,at,
                    coalesce(json_extract(payload,'$.assessment.status'),'Provisional') AS status,
                    json_extract(payload,'$.creator') AS creator,
                    json_extract(payload,'$.accessed') AS accessed,
                    json_extract(payload,'$.published') AS published,
                    json_extract(payload,'$.url') AS url,
                    json_extract(payload,'$.source') AS source,
                    json_extract(payload,'$.title') AS title
                FROM research_revisions r WHERE {_SCOPE}
                AND NOT EXISTS(SELECT 1 FROM research_revisions h WHERE h.author_id=r.author_id
                    AND h.project_id=r.project_id AND h.branch_id=r.branch_id
                    AND h.id=r.id AND h.version>r.version)
                AND (:include_deprecated OR
                    coalesce(json_extract(payload,'$.assessment.status'),'Provisional')<>'Deprecated')
            ) SELECT r.*,{pinned} AS pinned_version FROM current r {membership}
            WHERE r.id>:after AND ({predicate})
            ORDER BY r.id LIMIT 21"""),
                    {
                        **params,
                        "after": str(after) if after else "",
                        "cutoff": cutoff,
                        "include_deprecated": category in ("deprecated", "revision_changed"),
                    },
                )
                .mappings()
                .all()
            )
            items = []
            for row in rows[:20]:
                note, assessment = decode_record(row.payload, row.checksum)
                items.append(
                    {
                        "id": row.id,
                        "version": row.version,
                        "title": note.title,
                        "status": assessment.status,
                        "source": note.source,
                        "accessed": note.accessed,
                        **({"pinnedVersion": row.pinned_version} if pack else {}),
                    }
                )
            return {
                "items": items,
                "next": rows[19].id if len(rows) > 20 else None,
                "cutoff": cutoff if category == "stale" else None,
            }

    def retire_duplicate(
        self,
        principal: Principal,
        grant: Grant,
        command: UUID,
        discard: UUID,
        expected: int,
        retain: UUID,
        retained_version: int,
    ) -> dict:
        if discard == retain:
            raise ValueError("Choose two distinct records")
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            params = self._scope(db, principal, grant, write=True)
            source = (
                db.execute(
                    text(f"""SELECT * FROM research_revisions WHERE {_SCOPE}
                AND id=:id AND version=:version"""),
                    {**params, "id": str(discard), "version": expected},
                )
                .mappings()
                .first()
            )
            if source is None:
                raise NotFound()
            note, status = decode_record(source.payload, source.checksum)
            marker = f"Duplicate of {retain} version {retained_version}"
            assessment = Assessment(ResearchStatus.DEPRECATED, status.confidence, marker)
            prior = db.scalar(
                text("""SELECT 1 FROM research_revisions
                WHERE author_id=:author AND command_id=:command"""),
                {**params, "command": str(command)},
            )
            if not prior:
                target = self._head(db, params, retain)
                other, other_status = decode_record(target.payload, target.checksum)
                if (
                    target.version != retained_version
                    or other != note
                    or not self._can_retire(status, other_status)
                ):
                    raise Conflict()
            return self._append(db, params, command, discard, expected, note, assessment)

    def split(
        self,
        principal: Principal,
        grant: Grant,
        command: UUID,
        identifier: UUID,
        expected: int,
        boundary: int,
        titles: object,
    ) -> dict:
        if (
            not isinstance(titles, list)
            or len(titles) != 2
            or any(
                not isinstance(title, str)
                or not 1 <= len(title.strip()) <= _LIMITS["title"]
                or not title.strip().isprintable()
                for title in titles
            )
            or titles[0].strip() == titles[1].strip()
        ):
            raise ValueError("Provide two distinct research titles")
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            params = self._scope(db, principal, grant, write=True)
            source = (
                db.execute(
                    text(f"""SELECT * FROM research_revisions
                WHERE {_SCOPE} AND id=:id AND version=:version"""),
                    {
                        **params,
                        "id": str(identifier),
                        "version": expected,
                    },
                )
                .mappings()
                .first()
            )
            if source is None:
                raise NotFound()
            note, assessment = decode_record(source.payload, source.checksum)
            if assessment.status is ResearchStatus.DEPRECATED:
                raise Conflict()
            if not 0 < boundary < len(note.excerpt):
                raise ValueError("The split must be inside the excerpt")
            segments = (note.excerpt[:boundary].strip(), note.excerpt[boundary:].strip())
            if not all(segments):
                raise ValueError("Both excerpts must contain evidence")
            parts = [
                self._append(
                    db,
                    params,
                    uuid5(command, f"research-split:{index}"),
                    None,
                    0,
                    replace(note, title=title.strip(), excerpt=part),
                    Assessment(rationale=f"Split part {index + 1} from {identifier} v{expected}"),
                    origins=[{"id": str(identifier), "version": expected}],
                )
                for index, (title, part) in enumerate(zip(titles, segments, strict=True))
            ]
            status = Assessment(
                ResearchStatus.DEPRECATED,
                assessment.confidence,
                f"Split into {parts[0]['id']} and {parts[1]['id']}",
            )
            original = self._append(db, params, command, identifier, expected, note, status)
            return {"original": original, "parts": parts}

    def merge(
        self,
        principal: Principal,
        grant: Grant,
        command: UUID,
        identifier: UUID,
        expected: int,
        other: UUID,
        other_version: int,
    ) -> dict:
        if identifier == other:
            raise ValueError("Choose two distinct records")
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN IMMEDIATE"))
            params = self._scope(db, principal, grant, write=True)

            def load(key: UUID, version: int) -> tuple[ResearchNote, Assessment]:
                row = db.execute(
                    text(f"""SELECT payload,checksum FROM research_revisions
                    WHERE {_SCOPE} AND id=:id AND version=:version"""),
                    {
                        **params,
                        "id": str(key),
                        "version": version,
                    },
                ).one_or_none()
                if row is None:
                    raise NotFound()
                return decode_record(row.payload, row.checksum)

            left, left_state = load(identifier, expected)
            right, right_state = load(other, other_version)
            combined = self._merge_note(left, right)
            if combined is None or ResearchStatus.DEPRECATED in (
                left_state.status,
                right_state.status,
            ):
                raise Conflict()
            reference = f"{identifier}:{expected}:{other}:{other_version}"
            merged = self._append(
                db,
                params,
                uuid5(command, f"research-merge:{reference}"),
                None,
                0,
                combined,
                Assessment(
                    rationale=(f"Merged from {identifier} v{expected} and {other} v{other_version}")
                ),
                origins=[
                    {"id": str(identifier), "version": expected},
                    {"id": str(other), "version": other_version},
                ],
            )
            marker = f"Merged into {merged['id']} from {identifier} v{expected} and {other} v{other_version}"
            target = self._append(
                db,
                params,
                command,
                identifier,
                expected,
                left,
                Assessment(ResearchStatus.DEPRECATED, left_state.confidence, marker),
            )
            self._append(
                db,
                params,
                uuid5(command, f"research-merge-retire:{reference}"),
                other,
                other_version,
                right,
                Assessment(ResearchStatus.DEPRECATED, right_state.confidence, marker),
            )
            return {"original": target, "merged": merged}

    def _append(
        self,
        db: Session,
        params: dict[str, str],
        command: UUID,
        identifier: UUID | None,
        expected: int,
        note: ResearchNote,
        assessment: Assessment | None,
        *,
        origins: list[dict] | None = None,
    ) -> dict[str, object]:
        values = asdict(note)
        if assessment is not None:
            values["assessment"] = asdict(assessment)
        legacy_digest = None
        if origins:
            legacy_digest = checksum(
                dumps(values, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
            )
        elif identifier is not None:
            parent = db.execute(
                text(f"""SELECT payload,checksum FROM research_revisions
                WHERE {_SCOPE} AND id=:id AND version=:version"""),
                {**params, "id": str(identifier), "version": expected},
            ).first()
            if parent is not None:
                _, _, origins = _decode_revision(parent.payload, parent.checksum)
        if origins:
            values["origins"] = origins
        payload = dumps(values, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        digest = checksum(payload)
        previous = (
            db.execute(
                text("""SELECT * FROM research_revisions
            WHERE author_id=:author AND command_id=:command"""),
                {**params, "command": str(command)},
            )
            .mappings()
            .one_or_none()
        )
        if previous is not None:
            if (
                previous.project_id != params["project"]
                or previous.branch_id != params["branch"]
                or (identifier is not None and previous.id != str(identifier))
                or previous.version != expected + 1
                or previous.checksum not in (digest, legacy_digest)
            ):
                raise Conflict()
            return self._view(previous)
        oid = identifier or uuid4()
        latest = db.scalar(
            text(f"SELECT MAX(version) FROM research_revisions WHERE {_SCOPE} AND id=:id"),
            {**params, "id": str(oid)},
        )
        if identifier is not None and latest is None:
            raise NotFound()
        if (latest or 0) != expected:
            raise Conflict()
        values = {
            **params,
            "id": str(oid),
            "command": str(command),
            "version": expected + 1,
            "payload": payload,
            "checksum": digest,
            "at": datetime.now(UTC).isoformat(),
        }
        row = (
            db.execute(
                text("""INSERT INTO research_revisions
            (author_id,project_id,branch_id,id,version,command_id,payload,checksum,at)
            VALUES(:author,:project,:branch,:id,:version,:command,:payload,:checksum,:at)
            RETURNING *"""),
                values,
            )
            .mappings()
            .one()
        )
        db.execute(
            text("INSERT INTO storage_audit VALUES(:event,:author,'research_revision',:id,:at)"),
            {**values, "event": str(uuid4())},
        )
        return self._view(row)

    def read(
        self, principal: Principal, grant: Grant, identifier: UUID, version: int | None
    ) -> dict[str, object]:
        with self._db.session() as db:
            params = self._scope(db, principal, grant, write=False)
            if version is None:
                return self._view(self._head(db, params, identifier))
            row = (
                db.execute(
                    text(
                        f"SELECT * FROM research_revisions WHERE {_SCOPE} AND id=:id AND version=:version"
                    ),
                    {**params, "id": str(identifier), "version": version},
                )
                .mappings()
                .one_or_none()
            )
            if row is None:
                raise NotFound()
            return self._view(row)

    def derivatives(
        self,
        principal: Principal,
        grant: Grant,
        identifier: UUID,
        version: int,
        after: UUID | None,
        *,
        current_candidates: bool = False,
    ) -> dict:
        with self._db.session() as db, db.begin():
            db.execute(text("BEGIN"))
            params = {
                **self._scope(db, principal, grant, write=False),
                "id": str(identifier),
                "version": version,
                "after": str(after) if after else "",
                "current": current_candidates,
            }
            if not db.scalar(
                text(
                    f"SELECT 1 FROM research_revisions WHERE {_SCOPE} AND id=:id AND version=:version"
                ),
                params,
            ):
                raise NotFound()
            rows = (
                db.execute(
                    text(f"""SELECT r.* FROM research_revisions r
                WHERE {_SCOPE} AND r.id>:after
                AND ((NOT :current AND r.version=1) OR (:current
                    AND coalesce(json_extract(r.payload,'$.assessment.status'),'Provisional')<>'Deprecated'
                    AND NOT EXISTS(SELECT 1 FROM research_revisions h WHERE h.author_id=r.author_id
                        AND h.project_id=r.project_id AND h.branch_id=r.branch_id
                        AND h.id=r.id AND h.version>r.version)))
                AND EXISTS(SELECT 1 FROM research_revisions origin,
                    json_each(origin.payload,'$.origins') ref
                    WHERE origin.author_id=r.author_id AND origin.project_id=r.project_id
                    AND origin.branch_id=r.branch_id AND origin.id=r.id AND origin.version=1
                    AND json_extract(ref.value,'$.id')=:id
                    AND (:current OR json_extract(ref.value,'$.version')=:version))
                ORDER BY r.id LIMIT 21"""),
                    params,
                )
                .mappings()
                .all()
            )
            items = []
            for row in rows[:20]:
                note, assessment = decode_record(row.payload, row.checksum)
                items.append(
                    {
                        "id": row.id,
                        "version": row.version,
                        "title": note.title,
                        "status": assessment.status,
                    }
                )
            return {"items": items, "next": rows[19].id if len(rows) > 20 else None}

    def search(
        self,
        principal: Principal,
        grant: Grant,
        query: object,
        after: UUID | None,
        *,
        include_coverage: bool = False,
        pack: tuple[UUID, int] | None = None,
        verified_only: bool = False,
    ) -> list[dict[str, object]] | dict[str, object]:
        if not isinstance(query, str) or len(query) > 160 or "\0" in query:
            raise ValueError("Invalid research query")
        needle = query.strip()
        with self._db.session() as db:
            db.execute(text("BEGIN"))
            scope_params = self._scope(db, principal, grant, write=False)
            params: dict[str, object] = dict(scope_params)
            membership = ""
            if pack is not None:
                args: dict[str, object] = {**params, "pack": str(pack[0]), "pack_version": pack[1]}
                if not db.scalar(
                    text(
                        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_packs'"
                    )
                ) or not db.scalar(
                    text("""SELECT 1 FROM knowledge_packs WHERE author_id=:author AND project_id=:project
                        AND branch_id=:branch AND id=:pack AND version=:pack_version"""),
                    args,
                ):
                    raise NotFound()
                params = args
                membership = """AND EXISTS(SELECT 1 FROM knowledge_pack_members m
                    WHERE (m.author_id,m.project_id,m.branch_id,m.note_id,m.note_version)=
                          (r.author_id,r.project_id,r.branch_id,r.id,r.version)
                      AND m.pack_id=:pack AND m.pack_version=:pack_version)"""
            indexed = (
                len(needle) >= 3
                and db.scalar(
                    text(
                        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='research_search'"
                    )
                )
                is not None
            )
            predicate = (
                """r.rowid IN (
                SELECT rowid FROM research_search WHERE research_search MATCH :phrase
            )"""
                if indexed
                else """(:query='' OR instr(lower(json_extract(r.payload,'$.title')),lower(:query))>0
                OR instr(lower(json_extract(r.payload,'$.source')),lower(:query))>0
                OR instr(lower(json_extract(r.payload,'$.creator')),lower(:query))>0
                OR instr(lower(json_extract(r.payload,'$.excerpt')),lower(:query))>0)"""
            )
            matching = f"""FROM research_revisions r
                WHERE r.author_id=:author AND r.project_id=:project AND r.branch_id=:branch
                    AND ({predicate})
                    AND (:verified_only=0 OR json_extract(r.payload,'$.assessment.status')='Verified')
                    {membership}
                    AND r.version=(SELECT MAX(h.version) FROM research_revisions h
                        WHERE h.author_id=r.author_id AND h.project_id=r.project_id
                            AND h.branch_id=r.branch_id AND h.id=r.id)"""
            args = {
                **params,
                "query": needle,
                "phrase": '"' + needle.replace('"', '""') + '"',
                "after": str(after) if after else "",
                "verified_only": verified_only,
            }
            rows = db.execute(
                text(f"SELECT r.* {matching} AND r.id>:after ORDER BY r.id LIMIT 20"),
                args,
            ).mappings()
            items = [self._view(row) for row in rows]
            if not include_coverage:
                return items
            coverage = None
            if (needle or pack is not None or verified_only) and after is None:
                coverage = dict(
                    db.execute(
                        text(f"""SELECT count(*) AS matches,
                    count(CASE WHEN json_extract(r.payload,'$.assessment.status')='Verified' THEN 1 END) AS verified
                    {matching}"""),
                        args,
                    )
                    .mappings()
                    .one()
                )
            return {"items": items, "coverage": coverage}
