import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict
from datetime import datetime
from hashlib import sha256
from json import loads
from uuid import UUID, uuid4

from sqlalchemy import MetaData, Table, insert, select, text, update
from sqlalchemy.engine import RowMapping
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.project_domain.model import (
    Author,
    Branch,
    Command,
    Conflict,
    NotFound,
    Project,
    Unavailable,
)
from novelos_api.project_domain.proposals import (
    Decision,
    EntitySubject,
    ProtectedProposal,
    Scope,
    Target,
    validate_text,
)
from novelos_api.project_domain.service import (
    AssetInfo,
    Change,
    ProjectStore,
    Receipt,
    RevisionInfo,
)
from novelos_api.story_domain import StoryDraft, StoryKind


def _proposal(row: RowMapping) -> ProtectedProposal:
    fields = (
        "id",
        "author_id",
        "project_id",
        "branch_id",
        "target",
        "base",
        "before_text",
        "after_text",
        "digest",
        "created_at",
    )
    return ProtectedProposal.from_storage(
        tuple(row[field] for field in fields), row.get("subject_json")
    )


class SQLiteProjectStorage:
    def __init__(self, database: Database) -> None:
        self._database = database
        self._tables = MetaData()
        self._tables.reflect(
            bind=database.engine,
            only=(
                "authors",
                "projects",
                "branches",
                "project_versions",
                "project_audit",
                "project_outbox",
            ),
        )

    @contextmanager
    def open(self, *, write: bool = False) -> Iterator[ProjectStore]:
        try:
            with self._database.session() as session, session.begin():
                if write:
                    # Reserve the SQLite writer before checking replay, ownership and version.
                    session.execute(text("BEGIN IMMEDIATE"))
                yield _Store(session, self._tables)
        except OperationalError as exc:
            sqlite_code: int | None = getattr(exc.orig, "sqlite_errorcode", None)
            if sqlite_code is not None and (sqlite_code & 0xFF) in (
                sqlite3.SQLITE_BUSY,
                sqlite3.SQLITE_LOCKED,
                sqlite3.SQLITE_FULL,
                sqlite3.SQLITE_IOERR,
            ):
                raise Unavailable() from exc
            raise


def applied_canon(session: Session, scope: Scope) -> tuple[ProtectedProposal, int, str] | None:
    """Read Canon in the caller's scoped snapshot, not from pending approvals."""
    rows = applied_protected(session, scope, "canon", None, 1)
    return rows[0] if rows else None


def applied_protected(
    session: Session,
    scope: Scope,
    target: Target,
    before: int | None,
    limit: int,
) -> list[tuple[ProtectedProposal, int, str]]:
    has_batches = session.scalar(text("SELECT 1 FROM sqlite_master WHERE name='proposal_batches'"))
    owner = (
        "COALESCE((SELECT leader FROM proposal_batches WHERE member=p.id),p.id)"
        if has_batches
        else "p.id"
    )
    row = session.execute(
        text(f"""SELECT p.*, r.version AS applied_version, d.at AS applied_at
        FROM protected_revisions r JOIN protected_proposals p
          ON p.id=r.proposal_id AND p.author_id=r.author_id AND p.project_id=r.project_id
          AND p.branch_id=r.branch_id AND p.target=r.target
        LEFT JOIN proposal_decisions d ON d.proposal_id={owner} AND d.state='Applied'
        WHERE r.author_id=:a AND r.project_id=:p AND r.branch_id=:b AND r.target=:target
        AND (:before IS NULL OR r.version<:before)
        ORDER BY r.version DESC LIMIT :limit"""),
        {**_scope(*scope), "target": target, "before": before, "limit": limit},
    ).mappings()
    result = []
    for entry in row:
        proposal = _proposal(entry)
        if (
            entry.applied_at is None
            or proposal.subject is not None
            or proposal.computed_digest() != proposal.digest
            or entry.applied_version != proposal.base + 1
        ):
            raise Unavailable("Invalid applied protected revision")
        result.append((proposal, entry.applied_version, entry.applied_at))
    return result


def applied_entity_canon(
    session: Session, scope: Scope, entity: UUID
) -> tuple[int, ProtectedProposal, str] | None:
    if not _has_entity_canon(session):
        return None
    entries = _Store._entity_query(session, scope, entity, None, None, 1)
    return entries[0] if entries else None


def _has_entity_canon(session: Session) -> bool:
    return bool(
        session.scalar(
            text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='entity_canon_revisions'")
        )
    )


class _Store:
    def protected_history(self, scope: Scope, target: Target, before: int | None, limit: int):
        return applied_protected(self._session, scope, target, before, limit)

    def approval_id(self, proposal_id: str) -> str:
        if not self._has_batches():
            return proposal_id
        return (
            self._session.scalar(
                text("SELECT leader FROM proposal_batches WHERE member=:id"), {"id": proposal_id}
            )
            or proposal_id
        )

    def entity_source(
        self, scope: Scope, entity: UUID, version: int, manuscript: int | None
    ) -> tuple[EntitySubject, str]:
        args = {**_scope(*scope), "entity": str(entity), "version": version}
        row = self._session.execute(
            text("""SELECT payload,checksum FROM story_draft_revisions
            WHERE author_id=:a AND project_id=:p AND branch_id=:b AND id=:entity AND version=:version"""),
            args,
        ).first()
        if row is None:
            raise NotFound()
        if len(row.payload) > 65536 or sha256(row.payload.encode()).hexdigest() != row.checksum:
            raise Unavailable()
        try:
            story = StoryDraft.parse(loads(row.payload))
        except (TypeError, ValueError) as exc:
            raise Unavailable() from exc
        if (story.kind is StoryKind.CHAPTER) != (manuscript is not None):
            raise ValueError("Chapter Canon requires a saved manuscript revision")
        content = row.payload
        if manuscript is not None:
            body = self._session.execute(
                text("""SELECT data,sha256 FROM ordinary_revisions
                WHERE author_id=:a AND project_id=:p AND branch_id=:b AND object_id=:entity
                AND version=:manuscript AND kind='draft_text'"""),
                {**args, "manuscript": manuscript},
            ).first()
            if body is None:
                raise NotFound()
            if sha256(body.data).hexdigest() != body.sha256:
                raise Unavailable()
            try:
                content = body.data.decode()
            except UnicodeDecodeError as exc:
                raise Unavailable() from exc
            if not content.strip():
                raise ValueError("Cannot submit an empty manuscript")
            validate_text(content, 256 * 1024)
        return EntitySubject(str(entity), story.kind, story.title, version, manuscript), content

    @staticmethod
    def _entity_query(
        session: Session,
        scope: Scope,
        entity: UUID,
        version: int | None,
        before: int | None,
        limit: int,
    ) -> list[tuple[int, ProtectedProposal, str]]:
        rows = session.execute(
            text("""SELECT p.*,r.version AS applied_version,d.at AS applied_at
            FROM entity_canon_revisions r JOIN protected_proposals p ON p.id=r.proposal_id
            LEFT JOIN proposal_decisions d ON d.proposal_id=p.id AND d.state='Applied'
            WHERE r.author_id=:a AND r.project_id=:p AND r.branch_id=:b AND r.entity_id=:entity
            AND (:version IS NULL OR r.version=:version) AND (:before IS NULL OR r.version<:before)
            ORDER BY r.version DESC LIMIT :limit"""),
            {
                **_scope(*scope),
                "entity": str(entity),
                "version": version,
                "before": before,
                "limit": limit,
            },
        ).mappings()
        result = []
        for row in rows:
            proposal = _proposal(row)
            if (
                proposal.subject is None
                or proposal.subject.id != str(entity)
                or (proposal.author_id, proposal.project_id, proposal.branch_id)
                != tuple(map(str, scope))
                or proposal.computed_digest() != proposal.digest
                or row.applied_at is None
                or row.applied_version != proposal.base + 1
            ):
                raise Unavailable("Invalid applied entity Canon revision")
            result.append((row.applied_version, proposal, row.applied_at))
        return result

    def entity_revision(
        self,
        scope: Scope,
        entity: UUID,
        version: int | None,
    ) -> tuple[int, ProtectedProposal, str] | None:
        if not _has_entity_canon(self._session):
            raise Unavailable()
        entries = self._entity_query(self._session, scope, entity, version, None, 1)
        return entries[0] if entries else None

    def entity_revisions(
        self,
        scope: Scope,
        entity: UUID,
        before: int | None,
    ) -> list[tuple[int, ProtectedProposal, str]]:
        if not _has_entity_canon(self._session):
            raise Unavailable()
        return self._entity_query(self._session, scope, entity, None, before, 20)

    def _has_batches(self) -> bool:
        return bool(
            self._session.scalar(
                text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='proposal_batches'")
            )
        )

    def is_batch_member(self, proposal_id: str) -> bool:
        return self._has_batches() and bool(
            self._session.scalar(
                text("SELECT 1 FROM proposal_batches WHERE member=:id"), {"id": proposal_id}
            )
        )

    def batch_member(self, scope: Scope, proposal_id: str) -> tuple[ProtectedProposal, str] | None:
        if not self._has_batches():
            return None
        row = self._session.execute(
            text("SELECT member,digest FROM proposal_batches WHERE leader=:id"), {"id": proposal_id}
        ).first()
        if row is None:
            return None
        member = self.proposal(scope, UUID(row.member))
        if member is None:
            raise Unavailable()
        return member, row.digest

    def insert_batch(self, leader: str, member: str, checksum: str) -> None:
        if not self._has_batches():
            raise Unavailable()
        self._session.execute(
            text("INSERT INTO proposal_batches VALUES(:leader,:member,:digest)"),
            {"leader": leader, "member": member, "digest": checksum},
        )

    def protected_head(self, scope: Scope, target: Target) -> tuple[int, str]:
        row = self._session.execute(
            text("""SELECT r.version, p.after_text
            FROM protected_revisions r JOIN protected_proposals p ON p.id=r.proposal_id
            WHERE r.author_id=:a AND r.project_id=:p AND r.branch_id=:b AND r.target=:target
            ORDER BY r.version DESC LIMIT 1"""),
            {**_scope(*scope), "target": target},
        ).first()
        return (0, "") if row is None else (row.version, row.after_text)

    def proposal(self, scope: Scope, proposal_id: UUID) -> ProtectedProposal | None:
        row = (
            self._session.execute(
                text("""SELECT * FROM protected_proposals
            WHERE id=:id AND author_id=:a AND project_id=:p AND branch_id=:b"""),
                {**_scope(*scope), "id": str(proposal_id)},
            )
            .mappings()
            .first()
        )
        return None if row is None else _proposal(row)

    def proposal_ids(self, scope: Scope) -> list[str]:
        exclude = (
            "AND id NOT IN (SELECT member FROM proposal_batches)" if self._has_batches() else ""
        )
        return list(
            self._session.execute(
                text(f"""SELECT id FROM protected_proposals
            WHERE author_id=:a AND project_id=:p AND branch_id=:b
            {exclude}
            ORDER BY created_at DESC,id LIMIT 100"""),
                _scope(*scope),
            ).scalars()
        )

    def proposal_queue(self, scope: Scope, queue: str, before: UUID | None) -> dict:
        params = _scope(*scope)
        boundary = ""
        if before is not None:
            at = self._session.scalar(
                text("""SELECT created_at FROM protected_proposals
                WHERE author_id=:a AND project_id=:p AND branch_id=:b AND id=:before"""),
                {**params, "before": str(before)},
            )
            if at is None:
                raise NotFound()
            boundary = "AND (p.created_at,p.id)<(:at,:before)"
            params.update(at=at, before=str(before))
        batches = self._has_batches()
        kind = (
            "CASE WHEN EXISTS (SELECT 1 FROM proposal_batches WHERE leader=p.id) THEN 'batch' ELSE p.target END"
            if batches
            else "p.target"
        )
        exclude = (
            "AND NOT EXISTS (SELECT 1 FROM proposal_batches WHERE member=p.id)" if batches else ""
        )
        title = (
            "json_extract(p.subject_json,'$.title')" if _has_entity_canon(self._session) else "NULL"
        )
        pending = (
            "AND d.state IN ('Submitted','Reviewing','Approved')" if queue == "pending" else ""
        )
        rows = (
            self._session.execute(
                text(f"""SELECT p.id,{kind} AS target,{title} AS title,
            d.state,d.at AS updatedAt FROM protected_proposals p JOIN proposal_decisions d
            ON d.proposal_id=p.id AND d.sequence=(SELECT max(sequence) FROM proposal_decisions WHERE proposal_id=p.id)
            WHERE p.author_id=:a AND p.project_id=:p AND p.branch_id=:b {exclude} {boundary} {pending}
            ORDER BY p.created_at DESC,p.id DESC LIMIT 41"""),
                params,
            )
            .mappings()
            .all()
        )
        return {
            "items": [dict(row) for row in rows[:40]],
            "next": rows[39].id if len(rows) > 40 else None,
        }

    def decisions(self, proposal_id: str) -> list[Decision]:
        rows = self._session.execute(
            text("""SELECT sequence,author_id,action,state,note,at
            FROM proposal_decisions WHERE proposal_id=:id ORDER BY sequence"""),
            {"id": proposal_id},
        )
        return [Decision(*row) for row in rows]

    def proposal_replay(self, author: UUID, command_id: UUID) -> tuple[str, str, Decision] | None:
        row = self._session.execute(
            text("""SELECT proposal_id,fingerprint,sequence,author_id,
            action,state,note,at FROM proposal_decisions WHERE author_id=:a AND command_id=:id"""),
            {"a": str(author), "id": str(command_id)},
        ).first()
        return None if row is None else (row.proposal_id, row.fingerprint, Decision(*row[2:]))

    def insert_proposal(self, proposal: ProtectedProposal) -> None:
        fields = asdict(proposal)
        del fields["subject"]
        if proposal.subject:
            fields["subject_json"] = proposal.subject.encode()
        columns = ",".join(fields)
        parameters = ",".join(f":{name}" for name in fields)
        self._session.execute(
            text(f"INSERT INTO protected_proposals ({columns}) VALUES ({parameters})"), fields
        )

    def insert_decision(
        self, proposal_id: str, decision: Decision, command_id: UUID, fingerprint: str
    ) -> None:
        self._session.execute(
            text("""INSERT INTO proposal_decisions
            VALUES(:id,:sequence,:author_id,:command,:action,:state,:note,:at,:fingerprint)"""),
            {
                **asdict(decision),
                "id": proposal_id,
                "command": str(command_id),
                "fingerprint": fingerprint,
            },
        )

    def apply_proposal(self, proposal: ProtectedProposal) -> None:
        if proposal.subject is not None:
            self._session.execute(
                text("""INSERT INTO entity_canon_revisions
                (author_id,project_id,branch_id,entity_id,version,proposal_id)
                VALUES (:author,:project,:branch,:entity,:version,:id)"""),
                {
                    "author": proposal.author_id,
                    "project": proposal.project_id,
                    "branch": proposal.branch_id,
                    "entity": proposal.subject.id,
                    "version": proposal.base + 1,
                    "id": proposal.id,
                },
            )
            return
        self._session.execute(
            text("""INSERT INTO protected_revisions
            VALUES(:a,:p,:b,:target,:version,:id)"""),
            {
                "a": proposal.author_id,
                "p": proposal.project_id,
                "b": proposal.branch_id,
                "target": proposal.target,
                "version": proposal.base + 1,
                "id": proposal.id,
            },
        )

    def __init__(self, session: Session, tables: MetaData) -> None:
        self._session = session
        self._authors = tables.tables["authors"]
        self._projects = tables.tables["projects"]
        self._branches = tables.tables["branches"]
        self._versions = tables.tables["project_versions"]
        self._audit = tables.tables["project_audit"]
        self._outbox = tables.tables["project_outbox"]

    def author(self, author: UUID) -> Author | None:
        row = (
            self._session.execute(select(self._authors).where(self._authors.c.id == str(author)))
            .mappings()
            .one_or_none()
        )
        return (
            None
            if row is None
            else Author(
                author,
                row.version,
                datetime.fromisoformat(row.created_at),
                datetime.fromisoformat(row.updated_at),
            )
        )

    def project(self, author: UUID, project: UUID) -> Project | None:
        row = (
            self._session.execute(
                select(self._projects).where(
                    self._projects.c.id == str(project),
                    self._projects.c.author_id == str(author),
                )
            )
            .mappings()
            .one_or_none()
        )
        return (
            None
            if row is None
            else Project(project, author, *_content(row), bool(row.get("archived", 0)))
        )

    def branch(self, author: UUID, project: UUID, branch: UUID) -> Branch | None:
        row = (
            self._session.execute(
                select(self._branches)
                .join(self._projects)
                .where(
                    self._projects.c.author_id == str(author),
                    self._branches.c.project_id == str(project),
                    self._branches.c.id == str(branch),
                )
            )
            .mappings()
            .one_or_none()
        )
        return None if row is None else Branch(branch, project, *_content(row))

    def previous(self, author: UUID, command_id: UUID) -> tuple[str, Receipt] | None:
        row = (
            self._session.execute(
                select(self._audit).where(
                    self._audit.c.author_id == str(author),
                    self._audit.c.command_id == str(command_id),
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            return None
        return row.fingerprint, Receipt(
            UUID(row.project_id), UUID(row.branch_id) if row.branch_id else None, row.version
        )

    def projects(self, author: UUID) -> list[Project]:
        rows = self._session.execute(
            select(self._projects)
            .where(self._projects.c.author_id == str(author))
            .order_by(self._projects.c.created_at, self._projects.c.id)
            .limit(500)
        ).mappings()
        return [
            Project(UUID(row.id), author, *_content(row), bool(row.get("archived", 0)))
            for row in rows
        ]

    def branches(self, author: UUID, project: UUID) -> list[Branch]:
        rows = self._session.execute(
            select(self._branches)
            .join(self._projects)
            .where(
                self._projects.c.author_id == str(author),
                self._branches.c.project_id == str(project),
            )
            .order_by(
                self._branches.c.is_default.desc(), self._branches.c.created_at, self._branches.c.id
            )
            .limit(500)
        ).mappings()
        return [Branch(UUID(row.id), project, *_content(row)) for row in rows]

    def revisions(
        self, author: UUID, project: UUID, branch: UUID, before: int
    ) -> list[RevisionInfo]:
        rows = self._session.execute(
            text("""SELECT version, sha256, created_at FROM ordinary_revisions
            WHERE author_id=:a AND project_id=:p AND branch_id=:b AND object_id=:b
            AND kind='draft_text' AND version<:before ORDER BY version DESC LIMIT 50"""),
            {**_scope(author, project, branch), "before": before},
        )
        return [RevisionInfo(row.version, row.sha256, row.created_at) for row in rows]

    def assets(self, author: UUID, project: UUID, branch: UUID) -> list[AssetInfo]:
        has_provenance = self._session.scalar(
            text("""SELECT 1 FROM pragma_table_info('ordinary_revisions')
            WHERE name='provenance'""")
        )
        name = (
            "CASE WHEN json_valid(provenance) THEN json_extract(provenance,'$.name') END"
            if has_provenance
            else "NULL"
        )
        rows = self._session.execute(
            text(f"""SELECT object_id, version, sha256, created_at,{name} AS name
            FROM ordinary_revisions r WHERE author_id=:a AND project_id=:p AND branch_id=:b
            AND kind='asset' AND version=(SELECT MAX(v.version) FROM ordinary_revisions v
            WHERE v.author_id=r.author_id AND v.project_id=r.project_id AND v.branch_id=r.branch_id
            AND v.object_id=r.object_id AND v.kind='asset') ORDER BY object_id LIMIT 500"""),
            _scope(author, project, branch),
        )
        return [
            AssetInfo(
                row.object_id, RevisionInfo(row.version, row.sha256, row.created_at), row.name
            )
            for row in rows
        ]

    def draft(
        self, author: UUID, project: UUID, branch: UUID, version: int | None
    ) -> tuple[int, bytes] | None:
        row = self._session.execute(
            text("""SELECT version, data, sha256 FROM ordinary_revisions
            WHERE author_id=:a AND project_id=:p AND branch_id=:b AND object_id=:b
            AND kind='draft_text' AND (:v IS NULL OR version=:v) ORDER BY version DESC LIMIT 1"""),
            {**_scope(author, project, branch), "v": version},
        ).one_or_none()
        if row is None:
            return None
        if sha256(row.data).hexdigest() != row.sha256:
            raise Unavailable()
        return row.version, row.data

    def append_draft(self, change: Change, data: bytes) -> None:
        receipt = change.receipt
        assert receipt.branch_id is not None
        self._session.execute(
            text("""INSERT INTO ordinary_revisions
            (author_id,project_id,branch_id,object_id,version,kind,sha256,data,created_at)
            VALUES (:a,:p,:b,:b,:v,'draft_text',:digest,:data,:at)"""),
            {
                **_scope(change.author_id, receipt.project_id, receipt.branch_id),
                "v": receipt.version,
                "digest": sha256(data).hexdigest(),
                "data": data,
                "at": change.occurred_at.isoformat(),
            },
        )

    def create(self, project: Project, default_branch: Branch) -> None:
        self._session.execute(
            insert(self._projects).values(
                id=str(project.id),
                author_id=str(project.author_id),
                name=project.name,
                version=project.version,
                created_at=project.created_at.isoformat(),
                updated_at=project.updated_at.isoformat(),
            )
        )
        self._session.execute(
            insert(self._branches).values(
                id=str(default_branch.id),
                project_id=str(project.id),
                name=default_branch.name,
                version=default_branch.version,
                is_default=True,
                created_at=default_branch.created_at.isoformat(),
                updated_at=default_branch.updated_at.isoformat(),
            )
        )

    def rename(self, change: Change, name: str, expected_version: int) -> None:
        receipt = change.receipt
        if receipt.branch_id is None:
            table = self._projects
            criteria = (
                table.c.id == str(receipt.project_id),
                table.c.author_id == str(change.author_id),
            )
        else:
            table = self._branches
            criteria = (
                table.c.id == str(receipt.branch_id),
                table.c.project_id == str(receipt.project_id),
            )
        updated = self._session.scalar(
            update(table)
            .where(
                *criteria,
                table.c.version == expected_version,
            )
            .values(name=name, version=receipt.version, updated_at=change.occurred_at.isoformat())
            .returning(table.c.id)
        )
        if updated is None:
            raise Conflict()

    def set_archived(self, change: Change, archived: bool, expected: int) -> None:
        table = self._projects
        if "archived" not in table.c:
            raise Unavailable()
        updated = self._session.scalar(
            update(table)
            .where(
                table.c.id == str(change.receipt.project_id),
                table.c.author_id == str(change.author_id),
                table.c.version == expected,
                table.c.archived != int(archived),
            )
            .values(
                archived=int(archived),
                version=change.receipt.version,
                updated_at=change.occurred_at.isoformat(),
            )
            .returning(table.c.id)
        )
        if updated is None:
            raise Conflict()

    def create_branch(self, branch: Branch, expected_project_version: int) -> None:
        if (
            self._session.scalar(
                select(self._projects.c.version).where(
                    self._projects.c.id == str(branch.project_id)
                )
            )
            != expected_project_version
        ):
            raise Conflict()
        self._session.execute(
            insert(self._branches).values(
                id=str(branch.id),
                project_id=str(branch.project_id),
                name=branch.name,
                version=branch.version,
                is_default=False,
                created_at=branch.created_at.isoformat(),
                updated_at=branch.updated_at.isoformat(),
            )
        )

    def record(self, change: Change, name: str) -> None:
        receipt = change.receipt
        project_id = str(receipt.project_id)
        branch_id = str(receipt.branch_id) if receipt.branch_id else None
        occurred_at = change.occurred_at.isoformat()
        base = {
            "author_id": str(change.author_id),
            "command_id": str(change.command_id),
            "project_id": project_id,
            "branch_id": branch_id,
            "occurred_at": occurred_at,
            "correlation_id": change.correlation_id,
        }
        create = change.command is Command.CREATE_PROJECT
        if change.command not in (
            Command.SAVE_DRAFT,
            Command.SNAPSHOT_DRAFT,
            Command.RESTORE_DRAFT,
            Command.APPLY_PROPOSAL,
        ):
            self._version(
                self._versions,
                project_id,
                None if create else branch_id,
                name,
                receipt.version,
                occurred_at,
            )
        if create:
            self._version(self._versions, project_id, branch_id, "main", 1, occurred_at)
        self._session.execute(
            insert(self._audit).values(
                **base,
                command=change.command.value,
                fingerprint=change.fingerprint,
                version=receipt.version,
            )
        )
        event_type = {
            Command.CREATE_PROJECT: "project.created",
            Command.RENAME_PROJECT: "project.renamed",
            Command.ARCHIVE_PROJECT: "project.archived",
            Command.UNARCHIVE_PROJECT: "project.unarchived",
            Command.RENAME_BRANCH: "branch.renamed",
            Command.CREATE_BRANCH: "branch.created",
            Command.SAVE_DRAFT: "draft.saved",
            Command.SNAPSHOT_DRAFT: "draft.snapshotted",
            Command.RESTORE_DRAFT: "draft.restored",
            Command.APPLY_PROPOSAL: "canon.entity.applied"
            if change.entity_id
            else "proposal.applied",
        }[change.command]
        self._session.execute(
            insert(self._outbox).values(
                **base,
                event_id=str(uuid4()),
                aggregate_id=project_id if create or branch_id is None else branch_id,
                aggregate_type="project" if create or branch_id is None else "branch",
                event_type=event_type,
                payload_version=1,
                aggregate_version=receipt.version,
            )
        )

    def _version(
        self,
        table: Table,
        project_id: str,
        branch_id: str | None,
        name: str,
        version: int,
        created_at: str,
    ) -> None:
        self._session.execute(
            insert(table).values(
                id=str(uuid4()),
                project_id=project_id,
                branch_id=branch_id,
                name=name,
                version=version,
                created_at=created_at,
            )
        )


def _content(row: RowMapping) -> tuple[str, int, datetime, datetime]:
    return (
        row.name,
        row.version,
        datetime.fromisoformat(row.created_at),
        datetime.fromisoformat(row.updated_at),
    )


def _scope(author: UUID, project: UUID, branch: UUID) -> dict[str, str]:
    return {"a": str(author), "p": str(project), "b": str(branch)}
