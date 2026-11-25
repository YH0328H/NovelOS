"""Workspace selection shared by desktop and offline recovery."""

import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import UUID

from novelos_api.core.local_paths import native_path, readonly_sqlite_uri
from novelos_api.project_domain.recovery import DATABASE, RecoveryError, _verify, backup


@contextmanager
def workspace_guard(profile: Path) -> Iterator[sqlite3.Connection]:
    lock = profile / "workspace-selection.sqlite3"
    path = profile / "workspace-active.sqlite3"
    if (
        not profile.is_dir()
        or not profile.is_absolute()
        or path.resolve() != path
        or lock.resolve() != lock
    ):
        raise RecoveryError("Invalid workspace selection file")
    # Keep the legacy-exclusive lock while committing the active generation independently.
    with closing(sqlite3.connect(native_path(lock), timeout=0.25)) as guard:
        guard.execute("BEGIN IMMEDIATE")
        guard.execute("""CREATE TABLE IF NOT EXISTS workspace_selection (
            author TEXT PRIMARY KEY NOT NULL, generation TEXT NOT NULL
        )""")
        with closing(sqlite3.connect(native_path(path), timeout=0.25)) as db, db:
            with db:
                db.execute("BEGIN IMMEDIATE")
                if (
                    db.execute(
                        "SELECT 1 FROM sqlite_master WHERE name='workspace_selection'"
                    ).fetchone()
                    is None
                ):
                    db.execute("""CREATE TABLE workspace_selection (
                        author TEXT PRIMARY KEY NOT NULL, generation TEXT NOT NULL
                    )""")
                    db.executemany(
                        "INSERT INTO workspace_selection VALUES (?,?)",
                        guard.execute("SELECT author, generation FROM workspace_selection"),
                    )
            yield db


def selected(db: sqlite3.Connection, author: UUID) -> UUID | None:
    row = db.execute(
        "SELECT generation FROM workspace_selection WHERE author=?", (str(author),)
    ).fetchone()
    return None if row is None else UUID(row[0])


def generation_path(profile: Path, author: UUID, generation: UUID | None) -> Path:
    root = profile / "authors" / str(author)
    return root if generation is None else root / "recovery" / str(generation)


def switch_workspace(
    profile: Path, author: UUID, expected: UUID | None, destination: UUID | None, repository: Path
) -> UUID:
    with workspace_guard(profile) as db:
        return activate_generation(db, profile, author, expected, destination, repository)


def activate_generation(
    db: sqlite3.Connection,
    profile: Path,
    author: UUID,
    expected: UUID | None,
    destination: UUID | None,
    repository: Path,
) -> UUID:
    if expected == destination:
        raise RecoveryError("Destination is already active")
    if selected(db, author) != expected:
        raise RecoveryError("The active workspace changed")
    target = generation_path(profile, author, destination) / DATABASE
    _verify(target)
    with closing(sqlite3.connect(readonly_sqlite_uri(target), uri=True)) as candidate:
        if candidate.execute("SELECT id FROM authors").fetchall() != [(str(author),)]:
            raise RecoveryError("Candidate belongs to a different author")
    snapshot = backup(generation_path(profile, author, expected), repository)
    with db:
        if destination is None:
            db.execute("DELETE FROM workspace_selection WHERE author=?", (str(author),))
        else:
            db.execute(
                "INSERT OR REPLACE INTO workspace_selection VALUES (?,?)",
                (str(author), str(destination)),
            )
    return snapshot.id
