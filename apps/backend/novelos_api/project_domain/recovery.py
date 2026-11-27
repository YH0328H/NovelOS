"""Offline administrative recovery for explicit local roots; no application routes."""

import json
import os
import re
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID, uuid4

from novelos_api.analysis_outcomes import ANALYSIS_REVISION
from novelos_api.capabilities import AGENT_REVISION, CAPABILITY_REVISION
from novelos_api.connector_calls import CONNECTOR_CALLS_REVISION
from novelos_api.core.local_paths import native_path, readonly_sqlite_uri
from novelos_api.creative_storage import decode
from novelos_api.knowledge_packs import KNOWLEDGE_REVISION
from novelos_api.preview_history import PREVIEW_HISTORY_REVISION
from novelos_api.project_domain.model import Unavailable
from novelos_api.project_domain.proposals import ENTITY_CANON_REVISION, ProtectedProposal, digest
from novelos_api.research_notes import REVISION as RESEARCH_REVISION
from novelos_api.research_notes import SEARCH_REVISION
from novelos_api.research_notes import decode as decode_research
from novelos_api.story_storage import REVISION as STORY_REVISION
from novelos_api.story_storage import decode as decode_story
from novelos_api.style_profiles import STYLE_REVISION
from novelos_api.workflow_budgets import (
    BUDGET_REVISION,
    MODEL_USAGE_REVISION,
    PUBLIC_CALLS_REVISION,
)
from novelos_api.workflow_packs import PACK_REVISION, pack_reference
from novelos_api.workflow_plan import PLANS, WORKFLOW_REVISION, compose
from novelos_api.workflow_restrictions import (
    AGENT_POLICY_REVISION,
    RESTRICTABLE,
    RESTRICTIONS_REVISION,
    SCOPED_POLICY_REVISION,
    validate_denied,
)

DATABASE = "projects.sqlite3"
CHUNK_SIZE = 64 * 1024
MAX_CHUNKS = 32768
MAX_MANIFEST = 3 * 1024 * 1024
_HASH = re.compile(r"[0-9a-f]{64}")


class RecoveryError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class Backup:
    id: UUID
    chunks: int
    reused: int


def _directory(path: Path) -> Path:
    native = native_path(path)
    if not path.is_absolute() or native.resolve() != native or not native.is_dir():
        raise RecoveryError("Expected an existing canonical local directory")
    return path


def _file(path: Path) -> Path:
    native = native_path(path)
    if not native.is_file() or native.resolve() != native:
        raise RecoveryError("Expected a regular file within the data directory")
    return path


def _connect(path: Path) -> sqlite3.Connection:
    return sqlite3.connect(readonly_sqlite_uri(_file(path)), uri=True, timeout=3)


def _verify(path: Path) -> None:
    with closing(_connect(path)) as db:
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise RecoveryError("SQLite integrity check failed")
        if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise RecoveryError("SQLite foreign keys are inconsistent")
        schema = db.execute("SELECT version_num FROM alembic_version").fetchall()
        if schema == [("0030_phase_d_ecosystem",)]:
            schema = [("0029_memory_graph_lorebook_rag",)]
        if schema == [("0029_memory_graph_lorebook_rag",)]:
            schema = [("0028_conversations_and_compaction",)]
        if schema == [("0028_conversations_and_compaction",)]:
            schema = [(CONNECTOR_CALLS_REVISION,)]
        if schema == [(CONNECTOR_CALLS_REVISION,)]:
            if db.execute("""SELECT 1 FROM connector_calls WHERE
                (state <> 'Uncertain' AND finished_at IS NULL) OR length(revision) <> 64 LIMIT 1""").fetchone():
                raise RecoveryError("Invalid connector call record")
            schema = [(AGENT_POLICY_REVISION,)]
        if schema == [(AGENT_POLICY_REVISION,)]:
            if db.execute("""SELECT 1 FROM agent_policy p WHERE NOT EXISTS(
                SELECT 1 FROM agent_definitions a WHERE (a.author_id,a.project_id,a.branch_id,a.id)=
                    (p.author_id,p.project_id,p.branch_id,p.agent_id)) LIMIT 1""").fetchone():
                raise RecoveryError("Invalid agent restriction target")
            schema = [(SCOPED_POLICY_REVISION,)]
        if schema == [(SCOPED_POLICY_REVISION,)]:
            for level, subject, raw, run, pack in db.execute("""SELECT p.level,p.subject,p.denied,
                EXISTS(SELECT 1 FROM workflow_runs w WHERE (w.author_id,w.project_id,w.branch_id,w.id)=
                    (p.author_id,p.project_id,p.branch_id,p.subject)),
                EXISTS(SELECT 1 FROM workflow_packs w WHERE (w.author_id,w.project_id,w.branch_id,'pack:'||w.id)=
                    (p.author_id,p.project_id,p.branch_id,p.subject))
                FROM scoped_workflow_policy p"""):
                try:
                    validate_denied(json.loads(raw))
                except ValueError as exc:
                    raise RecoveryError("Invalid scoped workflow restrictions") from exc
                if not (
                    (level == "task" and run)
                    or (level == "workflow" and (subject in PLANS or pack))
                ):
                    raise RecoveryError("Invalid scoped workflow restriction target")
            # This revision adds the policy table without changing earlier verification rules.
            schema = [(PREVIEW_HISTORY_REVISION,)]
        has_entities = schema in (
            [(ENTITY_CANON_REVISION,)],
            [(WORKFLOW_REVISION,)],
            [(STYLE_REVISION,)],
            [(CAPABILITY_REVISION,)],
            [(ANALYSIS_REVISION,)],
            [(KNOWLEDGE_REVISION,)],
            [(PACK_REVISION,)],
            [(BUDGET_REVISION,)],
            [(MODEL_USAGE_REVISION,)],
            [(AGENT_REVISION,)],
            [(PUBLIC_CALLS_REVISION,)],
            [(RESTRICTIONS_REVISION,)],
            [(PREVIEW_HISTORY_REVISION,)],
        )
        if schema not in (
            [("0003_ordinary_storage",)],
            [("0004_protected_proposals",)],
            [("0005_proposal_batches",)],
            [("0006_project_archive",)],
            [("0007_blueprint_revisions",)],
            [(STORY_REVISION,)],
            [(RESEARCH_REVISION,)],
            [(SEARCH_REVISION,)],
            [(ENTITY_CANON_REVISION,)],
            [(WORKFLOW_REVISION,)],
            [(STYLE_REVISION,)],
            [(CAPABILITY_REVISION,)],
            [(ANALYSIS_REVISION,)],
            [(KNOWLEDGE_REVISION,)],
            [(PACK_REVISION,)],
            [(BUDGET_REVISION,)],
            [(MODEL_USAGE_REVISION,)],
            [(AGENT_REVISION,)],
            [(PUBLIC_CALLS_REVISION,)],
            [(RESTRICTIONS_REVISION,)],
            [(PREVIEW_HISTORY_REVISION,)],
            [("0008_story_drafts",)],
        ):
            raise RecoveryError("Backup schema is not supported")
        if schema != [("0003_ordinary_storage",)]:
            subject_column = "subject_json" if has_entities else "NULL"
            for row in db.execute(f"""SELECT id,author_id,project_id,branch_id,target,base,
                    before_text,after_text,digest,created_at,{subject_column} FROM protected_proposals"""):
                try:
                    proposal = ProtectedProposal.from_storage(row[:10], row[10])
                except Unavailable as exc:
                    raise RecoveryError("Stored Canon subject is invalid") from exc
                if proposal.computed_digest() != proposal.digest:
                    raise RecoveryError("Protected proposal checksum does not match")
                if proposal.subject is not None:
                    scope = db.execute(
                        """SELECT author_id,project_id,branch_id,entity_id,version
                        FROM entity_canon_revisions WHERE proposal_id=?""",
                        (proposal.id,),
                    ).fetchone()
                    applied = db.execute(
                        "SELECT COUNT(*) FROM proposal_decisions WHERE proposal_id=? AND state='Applied'",
                        (proposal.id,),
                    ).fetchone()[0]
                    expected = (
                        proposal.author_id,
                        proposal.project_id,
                        proposal.branch_id,
                        proposal.subject.id,
                        proposal.base + 1,
                    )
                    if (scope, applied) not in ((None, 0), (expected, 1)):
                        raise RecoveryError("Invalid entity Canon revision scope or approval")
        if schema not in ([("0003_ordinary_storage",)], [("0004_protected_proposals",)]):
            for (
                first,
                second,
                checksum,
                same_scope,
            ) in db.execute("""SELECT p.digest,m.digest,b.digest,
                p.author_id=m.author_id AND p.project_id=m.project_id AND p.branch_id=m.branch_id
                AND p.target='canon' AND m.target='memory' FROM proposal_batches b
                JOIN protected_proposals p ON p.id=b.leader JOIN protected_proposals m ON m.id=b.member"""):
                if not same_scope or digest("batch.v1", first, second) != checksum:
                    raise RecoveryError("Batch checksum or scope does not match")
        if schema in (
            [("0007_blueprint_revisions",)],
            [("0008_story_drafts",)],
            [(STORY_REVISION,)],
            [(RESEARCH_REVISION,)],
            [(SEARCH_REVISION,)],
            [(ENTITY_CANON_REVISION,)],
            [(WORKFLOW_REVISION,)],
            [(STYLE_REVISION,)],
            [(CAPABILITY_REVISION,)],
            [(ANALYSIS_REVISION,)],
            [(KNOWLEDGE_REVISION,)],
            [(PACK_REVISION,)],
            [(BUDGET_REVISION,)],
            [(MODEL_USAGE_REVISION,)],
            [(AGENT_REVISION,)],
            [(PUBLIC_CALLS_REVISION,)],
            [(RESTRICTIONS_REVISION,)],
            [(PREVIEW_HISTORY_REVISION,)],
        ):
            for (
                author,
                project,
                branch,
                identifier,
                version,
                status,
                payload,
                checksum,
            ) in db.execute(
                """SELECT author_id,project_id,branch_id,blueprint_id,version,status,payload,checksum
                FROM blueprint_revisions"""
            ):
                try:
                    item = decode(payload, checksum)
                except Unavailable as exc:
                    raise RecoveryError("Stored blueprint is invalid") from exc
                if (
                    str(item.author_id),
                    str(item.project_id),
                    str(item.branch_id),
                    str(item.id),
                    item.version,
                    item.status,
                ) != (author, project, branch, identifier, version, status):
                    raise RecoveryError("Stored blueprint scope or version does not match")
                replacement = item.replacement
                if item.status == "SUPERSEDED" and replacement is None:
                    raise RecoveryError("Superseded blueprint has no replacement")
                if replacement is not None and (
                    item.status not in ("SUPERSEDED", "ARCHIVED")
                    or replacement.id == item.id
                    or db.execute(
                        """SELECT 1 FROM blueprint_revisions WHERE author_id=? AND project_id=?
                        AND branch_id=? AND blueprint_id=? AND version=? AND status='CONFIRMED'""",
                        (author, project, branch, str(replacement.id), replacement.version),
                    ).fetchone()
                    is None
                ):
                    raise RecoveryError("Invalid stored blueprint replacement")
        if schema in (
            [("0008_story_drafts",)],
            [(STORY_REVISION,)],
            [(RESEARCH_REVISION,)],
            [(SEARCH_REVISION,)],
            [(ENTITY_CANON_REVISION,)],
            [(WORKFLOW_REVISION,)],
            [(STYLE_REVISION,)],
            [(CAPABILITY_REVISION,)],
            [(ANALYSIS_REVISION,)],
            [(KNOWLEDGE_REVISION,)],
            [(PACK_REVISION,)],
            [(BUDGET_REVISION,)],
            [(MODEL_USAGE_REVISION,)],
            [(AGENT_REVISION,)],
            [(PUBLIC_CALLS_REVISION,)],
            [(RESTRICTIONS_REVISION,)],
            [(PREVIEW_HISTORY_REVISION,)],
        ):
            for payload, checksum in db.execute(
                "SELECT payload,checksum FROM story_draft_revisions"
            ):
                try:
                    decode_story(payload, checksum)
                except Unavailable as exc:
                    raise RecoveryError("Stored story draft is invalid") from exc
        if schema in ([(RESEARCH_REVISION,)], [(SEARCH_REVISION,)]) or has_entities:
            for payload, checksum in db.execute("SELECT payload,checksum FROM research_revisions"):
                try:
                    decode_research(payload, checksum)
                except Unavailable as exc:
                    raise RecoveryError("Invalid research revision") from exc
            if db.execute("""SELECT 1 FROM research_revisions r, json_each(r.payload,'$.origins') origin
                WHERE NOT EXISTS (SELECT 1 FROM research_revisions source
                    WHERE (source.author_id,source.project_id,source.branch_id) =
                          (r.author_id,r.project_id,r.branch_id)
                    AND source.id=json_extract(origin.value,'$.id')
                    AND source.version=json_extract(origin.value,'$.version')
                    AND source.id<>r.id)
                LIMIT 1""").fetchone():
                raise RecoveryError("Invalid research origin reference")
        if schema == [(SEARCH_REVISION,)] or has_entities:
            db.execute("SELECT rowid FROM research_search LIMIT 1").fetchone()
        if (
            schema
            in (
                [(MODEL_USAGE_REVISION,)],
                [(AGENT_REVISION,)],
                [(PUBLIC_CALLS_REVISION,)],
                [(RESTRICTIONS_REVISION,)],
                [(PREVIEW_HISTORY_REVISION,)],
            )
            and db.execute("""
            SELECT 1 FROM direct_model_usage u JOIN projects p ON p.id=u.project_id
            WHERE u.author_id<>p.author_id OR typeof(u.tokens)<>'integer' OR u.tokens<0
                OR date(u.day) IS NOT u.day LIMIT 1
        """).fetchone()
        ):
            raise RecoveryError("Invalid model usage")
        if schema in (
            [(AGENT_REVISION,)],
            [(PUBLIC_CALLS_REVISION,)],
            [(RESTRICTIONS_REVISION,)],
            [(PREVIEW_HISTORY_REVISION,)],
        ):
            db.execute("SELECT role FROM agent_definitions LIMIT 1").fetchone()
        if schema in (
            [(PUBLIC_CALLS_REVISION,)],
            [(RESTRICTIONS_REVISION,)],
            [(PREVIEW_HISTORY_REVISION,)],
        ):
            db.execute("SELECT kind,status,tokens FROM public_model_calls LIMIT 1").fetchone()
        if schema == [(PREVIEW_HISTORY_REVISION,)]:
            db.execute("SELECT status,finished_at FROM public_preview_runs LIMIT 1").fetchone()
            if db.execute("""SELECT 1 FROM public_model_calls c JOIN public_preview_runs p ON p.id=c.preview_id
                WHERE (c.author_id,c.project_id,c.branch_id,c.kind)<>(p.author_id,p.project_id,p.branch_id,p.kind)
                LIMIT 1""").fetchone():
                raise RecoveryError("Invalid model call association")
        if schema in ([(RESTRICTIONS_REVISION,)], [(PREVIEW_HISTORY_REVISION,)]):
            for (raw,) in db.execute("SELECT denied FROM workflow_restrictions"):
                values = json.loads(raw)
                if (
                    not isinstance(values, list)
                    or any(
                        not isinstance(value, str) or value not in RESTRICTABLE for value in values
                    )
                    or len(values) != len(set(values))
                ):
                    raise RecoveryError("Invalid workflow restrictions")
        if schema in (
            [(PACK_REVISION,)],
            [(BUDGET_REVISION,)],
            [(MODEL_USAGE_REVISION,)],
            [(AGENT_REVISION,)],
            [(PUBLIC_CALLS_REVISION,)],
            [(RESTRICTIONS_REVISION,)],
            [(PREVIEW_HISTORY_REVISION,)],
        ):
            try:
                for (graph,) in db.execute("SELECT graph FROM workflow_packs"):
                    compose(json.loads(graph))
                for author, project, branch, definition in db.execute(
                    "SELECT author_id,project_id,branch_id,definition FROM workflow_runs"
                ):
                    if definition in PLANS:
                        continue
                    identifier, version = pack_reference(definition)
                    if (
                        db.execute(
                            """SELECT 1 FROM workflow_packs WHERE author_id=? AND project_id=?
                        AND branch_id=? AND id=? AND version=? AND enabled=1""",
                            (author, project, branch, identifier, version),
                        ).fetchone()
                        is None
                    ):
                        raise RecoveryError("Workflow run has no valid pack revision")
            except ValueError as exc:
                raise RecoveryError("Invalid workflow pack or run reference") from exc
        for data, expected in db.execute("SELECT data, sha256 FROM ordinary_revisions"):
            if sha256(data).hexdigest() != expected:
                raise RecoveryError("Stored revision checksum does not match")


def _audit(path: Path, event: str, identifier: UUID) -> None:
    with closing(sqlite3.connect(native_path(_file(path)), timeout=3)) as db, db:
        db.execute(
            "INSERT INTO storage_audit VALUES(?, NULL, ?, ?, ?)",
            (str(uuid4()), event, str(identifier), datetime.now(UTC).isoformat()),
        )


def _publish(content: bytes, scratch: Path, target: Path) -> bool:
    pending = scratch / str(uuid4())
    with native_path(pending).open("xb") as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        os.link(native_path(pending), native_path(target))
    except FileExistsError:
        return False
    except PermissionError:
        if native_path(target).exists():
            return False
        try:
            os.replace(native_path(pending), native_path(target))
        except FileExistsError:
            return False
        return True
    finally:
        native_path(pending).unlink(missing_ok=True)
    return True


def _block(path: Path, digest: str) -> bytes:
    with native_path(_file(path)).open("rb") as stream:
        data = stream.read(CHUNK_SIZE + 1)
    if not (0 < len(data) <= CHUNK_SIZE) or sha256(data).hexdigest() != digest:
        raise RecoveryError("Backup chunk checksum does not match")
    return data


def backup(live: Path, repository: Path) -> Backup:
    source = _file(_directory(live) / DATABASE)
    repository = _directory(repository)
    if live == repository or live in repository.parents or repository in live.parents:
        raise RecoveryError("Backup and live directories must be separate")
    chunks = repository / "chunks"
    chunks.mkdir(exist_ok=True)
    _directory(chunks)
    identifier = uuid4()
    _audit(source, "backup_requested", identifier)
    reused = 0
    paths: list[str] = []
    whole = sha256()
    with TemporaryDirectory(prefix="snapshot-", dir=repository) as temp:
        scratch = Path(temp)
        image = scratch / DATABASE
        with (
            closing(_connect(source)) as original,
            closing(sqlite3.connect(native_path(image))) as snapshot,
        ):
            original.backup(snapshot)
        _verify(image)
        with native_path(image).open("rb") as stream:
            while block := stream.read(CHUNK_SIZE):
                if len(paths) >= MAX_CHUNKS:
                    raise RecoveryError("Backup exceeds the configured 2 GiB limit")
                whole.update(block)
                digest = sha256(block).hexdigest()
                paths.append(digest)
                target = chunks / digest
                if native_path(target).exists() or not _publish(block, scratch, target):
                    _block(target, digest)
                    reused += 1
        manifest = json.dumps(
            {"schema": 1, "id": str(identifier), "chunks": paths, "sha256": whole.hexdigest()},
            separators=(",", ":"),
        ).encode()
        if not _publish(manifest, scratch, repository / f"{identifier}.json"):
            raise RecoveryError("Backup identifier already exists")
    _audit(source, "backup_published", identifier)
    return Backup(identifier, len(paths), reused)


def restore(repository: Path, identifier: UUID, target: Path) -> Path:
    repository = _directory(repository)
    parent = _directory(target.parent)
    if target != parent / target.name or repository == parent or repository in parent.parents:
        raise RecoveryError("Recovery requires a separate, explicit destination")
    with native_path(_file(repository / f"{identifier}.json")).open("rb") as stream:
        raw = stream.read(MAX_MANIFEST + 1)
    try:
        manifest = json.loads(raw) if len(raw) <= MAX_MANIFEST else None
    except ValueError as exc:
        raise RecoveryError("Malformed backup manifest") from exc
    if (
        not isinstance(manifest, dict)
        or set(manifest) != {"schema", "id", "chunks", "sha256"}
        or manifest["schema"] != 1
        or manifest["id"] != str(identifier)
    ):
        raise RecoveryError("Malformed backup manifest")
    hashes = manifest["chunks"]
    if (
        not isinstance(hashes, list)
        or not 0 < len(hashes) <= MAX_CHUNKS
        or not all(isinstance(item, str) and _HASH.fullmatch(item) for item in hashes)
    ):
        raise RecoveryError("Invalid backup chunks")
    chunks = _directory(repository / "chunks")
    os.mkdir(native_path(target))
    with TemporaryDirectory(prefix="restore-", dir=parent) as temp:
        recovered = Path(temp) / DATABASE
        whole = sha256()
        with native_path(recovered).open("xb") as stream:
            for index, digest in enumerate(hashes):
                block = _block(chunks / digest, digest)
                if index < len(hashes) - 1 and len(block) != CHUNK_SIZE:
                    raise RecoveryError("Incomplete backup chunk")
                whole.update(block)
                stream.write(block)
            stream.flush()
            os.fsync(stream.fileno())
        if whole.hexdigest() != manifest["sha256"]:
            raise RecoveryError("Restored database checksum does not match")
        _verify(recovered)
        _audit(recovered, "backup_restored", identifier)
        try:
            os.link(native_path(recovered), native_path(target / DATABASE))
        except PermissionError:
            os.replace(native_path(recovered), native_path(target / DATABASE))
    return target / DATABASE
