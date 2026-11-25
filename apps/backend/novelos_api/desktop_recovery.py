"""Author-scoped backup operations for the private desktop pipe."""

import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from novelos_api.connector_calls import CONNECTOR_CALLS_REVISION
from novelos_api.core.local_paths import native_path, readonly_sqlite_uri
from novelos_api.desktop_workspace import WorkspaceCall, open_workspace
from novelos_api.project_domain.model import NotFound, Principal, Unavailable
from novelos_api.project_domain.recovery import DATABASE, backup, restore
from novelos_api.workspace_selection import activate_generation, generation_path
from novelos_api.workspace_upgrade import prepare_upgrade, upgrade_candidate


def _repository(profile: Path, author: UUID) -> Path:
    repository = profile / "backups" / str(author)
    if native_path(repository).resolve() != native_path(repository):
        raise Unavailable()
    return repository


def _candidate(profile: Path, author: UUID, destination: UUID) -> Path:
    target = generation_path(profile, author, destination)
    parent = native_path(target.parent)
    if parent.resolve() != parent:
        raise Unavailable()
    parent.mkdir(parents=True, exist_ok=True)
    return target


def ensure_current(
    profile: Path,
    author: UUID,
    generation: UUID | None,
    selection: sqlite3.Connection,
) -> UUID | None:
    live = generation_path(profile, author, generation)
    file = native_path(live / DATABASE)
    if not file.is_file():
        return generation
    if file.resolve() != file:
        raise Unavailable()
    with closing(sqlite3.connect(readonly_sqlite_uri(live / DATABASE), uri=True)) as prior:
        if prior.execute("SELECT version_num FROM alembic_version").fetchone() == (
            CONNECTOR_CALLS_REVISION,
        ):
            return generation
    destination = uuid4()
    repository = _repository(profile, author)
    native_path(repository).mkdir(parents=True, exist_ok=True)
    target = _candidate(profile, author, destination)
    prepare_upgrade(live, repository, target)
    open_workspace(profile, author, destination).close()
    activate_generation(selection, profile, author, generation, destination, repository)
    return destination


def manage_backup(
    call: WorkspaceCall,
    actor: Principal,
    profile: Path,
    generation: UUID | None,
    selection: sqlite3.Connection | None,
) -> object:
    actor.require(call.grant)
    author = actor.author_id
    repository = _repository(profile, author)
    if call.op == "backup.list":
        items = []
        for file in repository.glob("*.json"):
            native = native_path(file)
            if not native.is_file() or native.resolve() != native:
                continue
            try:
                identifier = UUID(file.stem)
            except ValueError:
                continue
            created = datetime.fromtimestamp(native.stat().st_mtime, UTC).isoformat()
            items.append({"id": str(identifier), "createdAt": created})
        return sorted(items, key=lambda item: (item["createdAt"], item["id"]), reverse=True)[:1000]
    if call.op == "backup.create":
        open_workspace(profile, author, generation).close()
        native_path(repository).mkdir(parents=True, exist_ok=True)
        return {"id": backup(generation_path(profile, author, generation), repository).id}
    if call.op != "backup.restore" or call.request["confirmed"] is not True:
        raise ValueError("Explicit restore confirmation required")
    if selection is None:
        raise Unavailable("Workspace selection requires the exclusive service guard")
    identifier = UUID(call.request["id"])
    if not native_path(repository / f"{identifier}.json").is_file():
        raise NotFound()
    destination = uuid4()
    target = _candidate(profile, author, destination)
    restore(repository, identifier, target)
    upgrade_candidate(target)
    open_workspace(profile, author, destination).close()
    safety = activate_generation(selection, profile, author, generation, destination, repository)
    return {"id": identifier, "safetyBackupId": safety}
