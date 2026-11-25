import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, text
from sqlalchemy.exc import IntegrityError

from novelos_api.core.database import Database
from novelos_api.desktop_workspace import open_workspace
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
    Unavailable,
)
from novelos_api.project_domain.ordinary_storage import (
    CorruptContent,
    InvalidContent,
    OrdinaryStorage,
)
from novelos_api.project_domain.recovery import DATABASE, RecoveryError, backup, restore
from novelos_api.workspace_selection import (
    generation_path,
    selected,
    switch_workspace,
    workspace_guard,
)


@pytest.fixture
def dataset(tmp_path: Path) -> tuple[Path, UUID, UUID, UUID]:
    root = tmp_path.resolve() / "live"
    root.mkdir()
    file = root / DATABASE
    calls = [sys.executable, "-m", "alembic", "-x", f"db=sqlite:///{file.as_posix()}", "upgrade"]
    for revision in ("0002_project_domain", "head", "head"):
        result = subprocess.run(
            [*calls, revision], capture_output=True, text=True, timeout=15, check=False
        )
        assert result.returncode == 0, result.stderr
    author, project, branch = uuid4(), uuid4(), uuid4()
    with closing(sqlite3.connect(file)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("INSERT INTO authors VALUES (?,1,'a','a')", (str(author),))
        db.execute(
            "INSERT INTO projects (id,author_id,name,version,created_at,updated_at) VALUES (?,?,'P',1,'a','a')",
            (str(project), str(author)),
        )
        db.execute(
            "INSERT INTO branches VALUES (?,?,'main',1,'a','a',1)", (str(branch), str(project))
        )
    return root, author, project, branch


def test_storage_scope_versions_and_atomicity(dataset: tuple[Path, UUID, UUID, UUID]) -> None:
    root, author, project, branch = dataset
    obj, asset = uuid4(), uuid4()
    read = Grant(Command.READ_ORDINARY_CONTENT, project, branch)
    write = Grant(Command.STORE_ORDINARY_CONTENT, project, branch)
    actor = Principal(author, frozenset({read, write}))
    db = Database(f"sqlite:///{(root / DATABASE).as_posix()}")
    try:
        store = OrdinaryStorage(db)
        assert (
            store.append(actor, project, branch, obj, "draft_text", "长篇".encode(), 0).version == 1
        )
        assert store.append(actor, project, branch, obj, "draft_text", b"new", 1).version == 2
        assert store.read(actor, project, branch, obj, 1).data.decode() == "长篇"
        assert store.append(actor, project, branch, asset, "asset", b"asset", 0).data == b"asset"
        with pytest.raises(Forbidden):
            store.append(
                Principal(author, frozenset({read})), project, branch, obj, "draft_text", b"x", 2
            )
        with pytest.raises(Forbidden):
            store.read(Principal(author, frozenset({write})), project, branch, obj, 1)
        for other_project, other_branch in ((uuid4(), branch), (project, uuid4())):
            with pytest.raises(NotFound):
                store.read(actor, other_project, other_branch, obj, 1)
            with pytest.raises(NotFound):
                store.append(actor, other_project, other_branch, obj, "draft_text", b"x", 2)
        with pytest.raises(NotFound):
            store.append(
                Principal(uuid4(), actor.grants), project, branch, obj, "draft_text", b"x", 2
            )
        with pytest.raises(Conflict):
            store.append(actor, project, branch, obj, "draft_text", b"old", 1)
        with pytest.raises(InvalidContent):
            store.append(actor, project, branch, obj, "draft_text", b"\xff", 2)
        with closing(sqlite3.connect(root / DATABASE)) as raw, raw:
            raw.execute(
                "CREATE TRIGGER no_audit BEFORE INSERT ON storage_audit BEGIN SELECT RAISE(ABORT,'fixture'); END"
            )
        with pytest.raises(IntegrityError):
            store.append(actor, project, branch, obj, "draft_text", b"fail", 2)
        with pytest.raises(NotFound):
            store.read(actor, project, branch, obj, 3)
        with closing(sqlite3.connect(root / DATABASE)) as raw, raw:
            raw.execute(
                "UPDATE ordinary_revisions SET data=? WHERE object_id=? AND version=2",
                (b"changed", str(obj)),
            )
        with pytest.raises(CorruptContent):
            store.read(actor, project, branch, obj, 2)
    finally:
        db.close()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows legacy path limit")
def test_restore_publishes_to_long_windows_path(dataset: tuple[Path, UUID, UUID, UUID]) -> None:
    root, author, _, _ = dataset
    repository = root.parent / "archive"
    repository.mkdir()
    depth = 225 - len(str(root.parent / "authors" / str(author) / "recovery")) - 1
    profile = root.parent / ("p" * depth)
    live = generation_path(profile, author, None)
    live.parent.mkdir(parents=True)
    generation = uuid4()
    candidate = generation_path(profile, author, generation)
    assert len(str(candidate / DATABASE)) > 260

    saved = backup(root, repository)
    original = (root / DATABASE).read_bytes()
    restore(repository, saved.id, live)
    candidate.parent.mkdir()
    restored = restore(repository, saved.id, candidate)
    assert restored == candidate / DATABASE
    switch_workspace(profile, author, None, generation, repository)
    with workspace_guard(profile) as guard:
        assert selected(guard, author) == generation
    db = open_workspace(profile, author, generation)
    try:
        with db.engine.begin() as connection:
            assert connection.execute(text("SELECT id FROM authors")).scalar_one() == str(author)
            assert (
                connection.execute(
                    text("SELECT count(*) FROM storage_audit WHERE event='backup_restored'")
                ).scalar_one()
                == 1
            )
            connection.execute(text("UPDATE projects SET name='Recovered'"))
    finally:
        db.close()
    with pytest.raises(FileExistsError):
        restore(repository, saved.id, candidate)
    db = open_workspace(profile, author, generation)
    try:
        with db.engine.connect() as connection:
            assert connection.execute(text("SELECT name FROM projects")).scalar_one() == "Recovered"
    finally:
        db.close()
    switch_workspace(profile, author, generation, None, repository)
    with workspace_guard(profile) as guard:
        assert selected(guard, author) is None
    with closing(sqlite3.connect(live / DATABASE)) as original_workspace:
        assert original_workspace.execute("SELECT name FROM projects").fetchone() == ("P",)
    assert (root / DATABASE).read_bytes() == original


def test_incremental_restore_and_corruption(dataset: tuple[Path, UUID, UUID, UUID]) -> None:
    root, author, project, branch = dataset
    repository = root.parent / "archive"
    repository.mkdir()
    project_file = root / DATABASE
    db = Database(f"sqlite:///{project_file.as_posix()}")
    actor = Principal(author, frozenset({Grant(Command.STORE_ORDINARY_CONTENT, project, branch)}))
    try:
        OrdinaryStorage(db).append(
            actor, project, branch, uuid4(), "asset", bytes(range(256)) * 4096, 0
        )
    finally:
        db.close()
    first = backup(root, repository)
    second = backup(root, repository)
    assert first.chunks > 1 and second.reused > 0
    location = root.parent / "relocated"
    restored = restore(repository, second.id, location)
    with closing(sqlite3.connect(restored)) as connection:
        assert connection.execute("SELECT length(data) FROM ordinary_revisions").fetchall() == [
            (1048576,)
        ]
        assert connection.execute(
            "SELECT count(*) FROM storage_audit WHERE event='backup_restored'"
        ).fetchone() == (1,)
    with pytest.raises(FileExistsError):
        restore(repository, second.id, root)
    manifest = json.loads((repository / f"{second.id}.json").read_bytes())
    (repository / "chunks" / manifest["chunks"][0]).write_bytes(b"corrupt fixture")
    target = root.parent / "rejected"
    with pytest.raises(RecoveryError):
        restore(repository, second.id, target)
    assert not (target / DATABASE).exists() and project_file.is_file()


def test_sqlite_full_leaves_existing_draft_readable(dataset: tuple[Path, UUID, UUID, UUID]) -> None:
    root, author, project, branch = dataset
    item = uuid4()
    actor = Principal(
        author,
        frozenset(
            {
                Grant(Command.STORE_ORDINARY_CONTENT, project, branch),
                Grant(Command.READ_ORDINARY_CONTENT, project, branch),
            }
        ),
    )
    db = Database(f"sqlite:///{(root / DATABASE).as_posix()}")
    store = OrdinaryStorage(db)
    try:
        store.append(actor, project, branch, item, "draft_text", b"retained", 0)
        db.engine.dispose()

        @event.listens_for(db.engine, "connect")
        def cap_pages(connection: sqlite3.Connection, _: object) -> None:
            pages = connection.execute("PRAGMA page_count").fetchone()[0]
            connection.execute(f"PRAGMA max_page_count={pages}")

        with pytest.raises(Unavailable):
            store.append(actor, project, branch, item, "draft_text", b"x" * (1024 * 1024), 1)
        assert store.read(actor, project, branch, item, 1).data == b"retained"
        with pytest.raises(NotFound):
            store.read(actor, project, branch, item, 2)
    finally:
        db.close()
