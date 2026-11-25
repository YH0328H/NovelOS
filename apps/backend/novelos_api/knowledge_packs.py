"""Author-selected, branch-scoped collections of immutable research revisions."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
    ordinary_name,
)
from novelos_api.research_notes import (
    SHORT_RESEARCH_MATCH,
    Assessment,
    ResearchNote,
    decode_record,
    ranked_research_sql,
    research_terms,
)

KNOWLEDGE_REVISION = "0017_knowledge_packs"
_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"
_FIELDS = "id,version,name,enabled,at"


def specialist_sources(
    db: Session,
    scope: dict[str, str],
    identifier: UUID,
    version: int,
    hint: str,
) -> tuple[dict, list[tuple[str, int, str, ResearchNote, Assessment, str, int]]]:
    query, short_terms = research_terms(hint)
    args = {
        **scope,
        "id": str(identifier),
        "version": version,
        "query": query,
        "short_terms": short_terms,
    }
    pack = (
        db.execute(
            text(f"""SELECT id,version,name,enabled FROM knowledge_packs
        WHERE {_SCOPE} AND id=:id ORDER BY version DESC LIMIT 1"""),
            args,
        )
        .mappings()
        .first()
    )
    if pack is None:
        raise NotFound()
    if pack.version != version or not pack.enabled:
        raise Conflict()
    rows = db.execute(
        text(f"""
        WITH ranked AS ({ranked_research_sql(query)})
        SELECT r.id,r.version,r.at,r.payload,r.checksum
        FROM knowledge_pack_members m JOIN research_revisions r
            ON (r.author_id,r.project_id,r.branch_id,r.id,r.version)=
               (m.author_id,m.project_id,m.branch_id,m.note_id,m.note_version)
        LEFT JOIN ranked f ON f.rowid=r.rowid
        WHERE m.author_id=:author AND m.project_id=:project AND m.branch_id=:branch
            AND m.pack_id=:id AND m.pack_version=:version
            AND json_extract(r.payload,'$.assessment.status')='Verified'
            AND NOT EXISTS(SELECT 1 FROM research_revisions h
                WHERE (h.author_id,h.project_id,h.branch_id,h.id)=(r.author_id,r.project_id,r.branch_id,r.id)
                    AND h.version>r.version)
        ORDER BY f.rank IS NULL,f.rank,({SHORT_RESEARCH_MATCH}) DESC,
            json_extract(r.payload,'$.assessment.confidence') DESC,r.id LIMIT 6
    """),
        args,
    )
    return {key: pack[key] for key in ("id", "version", "name")}, [
        (
            row.id,
            row.version,
            row.at,
            *decode_record(row.payload, row.checksum),
            pack.id,
            pack.version,
        )
        for row in rows
    ]


class KnowledgePacks:
    def __init__(self, database: Database, principal: Principal, grant: Grant) -> None:
        principal.require(grant)
        self.database, self.grant = database, grant
        self.scope = {
            "author": str(principal.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }

    def _guard(self, db: Session, command: Command) -> None:
        if self.grant.command is not command:
            raise Forbidden()
        archived = db.scalar(
            text("""SELECT p.archived FROM projects p JOIN branches b ON b.project_id=p.id
            WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
            self.scope,
        )
        if archived is None:
            raise NotFound()
        if archived and command is Command.WRITE_KNOWLEDGE_PACK:
            raise Forbidden()

    def _members(self, db: Session, pack: str, version: int) -> list[dict]:
        rows = db.execute(
            text("""SELECT m.note_id AS id,m.note_version AS version,
            json_extract(r.payload,'$.title') AS title,
            coalesce(json_extract(r.payload,'$.assessment.status'),'Provisional') AS status,
            h.version AS "currentVersion",json_extract(h.payload,'$.title') AS "currentTitle",
            coalesce(json_extract(h.payload,'$.assessment.status'),'Provisional') AS "currentStatus"
            FROM knowledge_pack_members m JOIN research_revisions r
                ON (r.author_id,r.project_id,r.branch_id,r.id,r.version)=
                   (m.author_id,m.project_id,m.branch_id,m.note_id,m.note_version)
            JOIN research_revisions h ON (h.author_id,h.project_id,h.branch_id,h.id)=
                (r.author_id,r.project_id,r.branch_id,r.id)
                AND h.version=(SELECT max(v.version) FROM research_revisions v
                    WHERE (v.author_id,v.project_id,v.branch_id,v.id)=(r.author_id,r.project_id,r.branch_id,r.id))
            WHERE m.author_id=:author AND m.project_id=:project AND m.branch_id=:branch
                AND m.pack_id=:id AND m.pack_version=:version ORDER BY m.note_id"""),
            {**self.scope, "id": pack, "version": version},
        ).mappings()
        return [dict(row) for row in rows]

    @staticmethod
    def _view(row) -> dict:
        return {**dict(row), "enabled": bool(row.enabled)}

    def list_heads(self, after: UUID | None) -> list[dict]:
        with self.database.session() as db:
            self._guard(db, Command.READ_KNOWLEDGE_PACK)
            rows = db.execute(
                text(f"""SELECT {_FIELDS} FROM knowledge_packs WHERE {_SCOPE}
                AND id>:after AND (id,version) IN (SELECT id,max(version) FROM knowledge_packs
                    WHERE {_SCOPE} GROUP BY id) ORDER BY id LIMIT 20"""),
                {**self.scope, "after": str(after) if after else ""},
            ).mappings()
            return [self._view(row) for row in rows]

    def read(self, pack: UUID, version: int) -> dict:
        with self.database.session() as db:
            self._guard(db, Command.READ_KNOWLEDGE_PACK)
            row = (
                db.execute(
                    text(f"""SELECT {_FIELDS} FROM knowledge_packs
                WHERE {_SCOPE} AND id=:id AND version=:version"""),
                    {**self.scope, "id": str(pack), "version": version},
                )
                .mappings()
                .first()
            )
            if row is None:
                raise NotFound()
            return {**self._view(row), "members": self._members(db, row.id, version)}

    def save(
        self,
        command: UUID,
        pack: UUID | None,
        expected: int,
        name: str,
        enabled: bool,
        members: list[tuple[UUID, int]],
    ) -> dict:
        if not isinstance(name, str) or type(enabled) is not bool:
            raise ValueError("Invalid knowledge pack fields")
        normalized = ordinary_name(name)
        membership = {(str(note), version) for note, version in members}
        if len({note for note, _ in membership}) != len(members) or not 1 <= len(members) <= 24:
            raise ValueError("Expected one to 24 distinct research notes")
        if (pack is None) != (expected == 0):
            raise ValueError("Invalid knowledge pack base version")
        with self.database.session() as db:
            db.execute(text("BEGIN IMMEDIATE"))
            self._guard(db, Command.WRITE_KNOWLEDGE_PACK)
            args = {**self.scope, "command": str(command)}
            prior = (
                db.execute(
                    text(f"""SELECT {_FIELDS},project_id,branch_id FROM knowledge_packs
                WHERE author_id=:author AND command_id=:command"""),
                    args,
                )
                .mappings()
                .first()
            )
            if prior is not None:
                if (
                    (prior.project_id, prior.branch_id) != (args["project"], args["branch"])
                    or prior.version != expected + 1
                    or (pack is not None and prior.id != str(pack))
                    or (prior.name, bool(prior.enabled)) != (normalized, enabled)
                ):
                    raise Conflict()
                pinned = self._members(db, prior.id, prior.version)
                if membership != {(item["id"], item["version"]) for item in pinned}:
                    raise Conflict()
                return {
                    key: value
                    for key, value in {**self._view(prior), "members": pinned}.items()
                    if key not in ("project_id", "branch_id")
                }
            identifier = str(pack or uuid4())
            head = db.scalar(
                text(f"SELECT max(version) FROM knowledge_packs WHERE {_SCOPE} AND id=:id"),
                {**args, "id": identifier},
            )
            if pack is not None and head is None:
                raise NotFound()
            if (head or 0) != expected:
                raise Conflict()
            for note, version in membership:
                if (
                    db.scalar(
                        text(f"""SELECT 1 FROM research_revisions WHERE {_SCOPE}
                    AND id=:note AND version=:revision"""),
                        {**args, "note": note, "revision": version},
                    )
                    is None
                ):
                    raise NotFound()
            version, at = expected + 1, datetime.now(UTC).isoformat()
            values = {
                **args,
                "id": identifier,
                "version": version,
                "name": normalized,
                "enabled": enabled,
                "at": at,
            }
            db.execute(
                text("""INSERT INTO knowledge_packs
                (author_id,project_id,branch_id,id,version,command_id,name,enabled,at)
                VALUES (:author,:project,:branch,:id,:version,:command,:name,:enabled,:at)"""),
                values,
            )
            db.execute(
                text("""INSERT INTO knowledge_pack_members
                (author_id,project_id,branch_id,pack_id,pack_version,note_id,note_version)
                VALUES (:author,:project,:branch,:id,:version,:note,:revision)"""),
                [{**values, "note": note, "revision": revision} for note, revision in membership],
            )
            pinned = self._members(db, identifier, version)
            db.commit()
            return {
                "id": identifier,
                "version": version,
                "name": normalized,
                "enabled": enabled,
                "at": at,
                "members": pinned,
            }
