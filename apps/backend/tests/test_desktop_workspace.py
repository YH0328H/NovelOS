import sqlite3
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import event

from novelos_api.desktop_identity import DesktopSessions, IdentityRejected, Profile, _request
from novelos_api.desktop_workspace import open_workspace
from novelos_api.project_domain.model import Command, Grant, Principal, Unavailable
from novelos_api.project_domain.recovery import DATABASE, backup, restore
from novelos_api.project_domain.service import ProjectStateManager
from novelos_api.project_domain.sqlite_store import SQLiteProjectStorage


def test_sqlite_capacity_failure_does_not_publish_revision(tmp_path: Path) -> None:
    profile = Profile(tmp_path.resolve())
    db = open_workspace(profile.root, profile.author)
    try:
        manager = ProjectStateManager(SQLiteProjectStorage(db))
        create = Grant(Command.CREATE_PROJECT)
        project = manager.execute(
            Principal(profile.author, frozenset({create})),
            create,
            command_id=uuid4(),
            name="Fixture",
            correlation_id="fixture",
        )
        save = Grant(Command.SAVE_DRAFT, project.project_id, project.branch_id)
        read = Grant(Command.READ_ORDINARY_CONTENT, project.project_id, project.branch_id)
        actor = Principal(profile.author, frozenset({save, read}))
        command_id = uuid4()

        @event.listens_for(db.engine, "checkout")
        def constrain(connection: sqlite3.Connection, *_: object) -> None:
            page_count = connection.execute("PRAGMA page_count").fetchone()[0]
            assert type(page_count) is int
            connection.execute(f"PRAGMA max_page_count={page_count}")

        with pytest.raises(Unavailable):
            manager.write_draft(
                actor, save, command_id=command_id, expected=0, content="x" * 256_000
            )
        assert manager.read_workspace(actor, read, version=None, before=None) == (0, b"")
        file = profile.root / "authors" / str(profile.author) / DATABASE
        with closing(sqlite3.connect(file)) as raw:
            assert raw.execute(
                "SELECT count(*) FROM project_audit WHERE command_id=?", (str(command_id),)
            ).fetchone() == (0,)
    finally:
        db.close()


def test_workspace_authorization_idempotency_versions_and_restore(tmp_path: Path) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)
    other, _ = sessions.issue("second", None)

    def rpc(op: str, window: Any = "main", credential: Any = token, **kwargs: Any) -> Any:
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": window,
                "credential": credential,
                "request": {"op": op, **kwargs},
            },
        )

    assert rpc("project.list")["data"] == []
    readonly, _ = sessions.issue("readonly", None, can_write=False)
    assert rpc("project.list", "readonly", readonly)["ok"]
    readonly, _ = sessions.issue("readonly", readonly)
    assert (
        rpc("project.create", "readonly", readonly, name="Denied", commandId=str(uuid4()))["error"]
        == "FORBIDDEN"
    )
    for window, credential in (("second", token), ("main", other), ("main", "forged")):
        with pytest.raises(IdentityRejected):
            rpc("project.list", window, credential)
    assert (
        rpc("project.create", name="P", commandId=str(uuid4()), authorId=str(uuid4()))["error"]
        == "INVALID_REQUEST"
    )

    def create(name: str) -> tuple[str, str]:
        result = rpc("project.create", name=name, commandId=str(uuid4()))
        assert isinstance(result["data"], dict)
        return str(result["data"]["project_id"]), str(result["data"]["branch_id"])

    p, b = create("First")
    p2, b2 = create("Second")
    scope = {"projectId": p, "branchId": b}
    assert rpc("project.rename", projectId=p, name="Renamed", commandId=str(uuid4()), expected=1)[
        "ok"
    ]
    assert rpc("branch.rename", **scope, name="Drafts", commandId=str(uuid4()), expected=1)["ok"]
    fork = rpc("branch.create", projectId=p, name="Empty", commandId=str(uuid4()), expected=2)
    assert isinstance(fork["data"], dict)
    fork_id = str(fork["data"]["branch_id"])
    assert rpc("draft.current", projectId=p, branchId=fork_id)["data"] == {
        "version": 0,
        "content": "",
    }
    assert rpc("draft.current", projectId=p, branchId=b2)["error"] == "NOT_FOUND"
    assert (
        rpc(
            "draft.save", projectId=p2, branchId=b, commandId=str(uuid4()), expected=0, content="x"
        )["error"]
        == "NOT_FOUND"
    )
    assert rpc("canon.write", **scope)["error"] == "INVALID_REQUEST"
    assert rpc("asset.list", **scope)["data"] == []
    asset_id = str(uuid4())
    content = b64encode(b"\x89PNG\r\n\x1a\nfixture").decode()
    upload = {**scope, "commandId": asset_id, "base64": content}
    item = {"id": asset_id, "version": 1, "mime": "image/png"}
    assert rpc("asset.import", "readonly", readonly, **upload)["error"] == "FORBIDDEN"
    assert rpc("asset.import", **upload)["data"] == item
    assert rpc("asset.import", **upload)["data"] == item
    assert rpc("asset.import", **{**upload, "base64": content + "!"})["error"] == "INVALID_REQUEST"
    changed = b64encode(b"\x89PNG\r\n\x1a\nother").decode()
    assert rpc("asset.import", **{**upload, "base64": changed})["error"] == "CONFLICT"
    assert rpc("asset.read", "readonly", readonly, **scope, assetId=asset_id, version=1)[
        "data"
    ] == {"mime": "image/png", "base64": content}
    for wrong_scope in (
        {"projectId": p2, "branchId": b2},
        {"projectId": p, "branchId": fork_id},
        {"projectId": p, "branchId": b2},
    ):
        assert rpc("asset.read", **wrong_scope, assetId=asset_id, version=1) == {
            "ok": False,
            "error": "NOT_FOUND",
        }
    assets = rpc("asset.list", **scope)["data"]
    assert isinstance(assets, list) and [asset["id"] for asset in assets] == [asset_id]

    first = {**scope, "commandId": str(uuid4()), "expected": 0, "content": "初稿"}
    saved = rpc("draft.save", **first)
    assert saved["ok"] and rpc("draft.save", **first) == saved
    assert rpc("draft.save", **{**first, "content": "different"})["error"] == "CONFLICT"
    assert rpc("draft.snapshot", **scope, commandId=str(uuid4()), expected=1)["ok"]

    def racing(args: tuple[str, str]) -> dict[str, Any]:
        return rpc(
            "draft.save", *args, **scope, commandId=str(uuid4()), expected=2, content="later"
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(racing, [("main", token), ("second", other)]))
    assert sorted(bool(result["ok"]) for result in results) == [False, True]
    assert next(result["error"] for result in results if not result["ok"]) == "CONFLICT"

    root = profile.root / "authors" / str(profile.author)
    with closing(sqlite3.connect(root / DATABASE)) as raw, raw:
        raw.execute(
            "CREATE TRIGGER test_no_outbox BEFORE INSERT ON project_outbox BEGIN SELECT RAISE(ABORT,'test'); END"
        )
    restore_args = {**scope, "commandId": str(uuid4()), "expected": 3, "source": 1}
    assert rpc("draft.restore", **restore_args)["error"] == "STORAGE_UNAVAILABLE"
    assert rpc("draft.current", **scope)["data"] == {"version": 3, "content": "later"}
    with closing(sqlite3.connect(root / DATABASE)) as raw, raw:
        assert raw.execute(
            "SELECT count(*) FROM project_audit WHERE command_id=?", (restore_args["commandId"],)
        ).fetchone() == (0,)
        raw.execute("DROP TRIGGER test_no_outbox")
    assert rpc("draft.restore", **restore_args)["ok"]
    assert rpc("draft.current", **scope)["data"] == {"version": 4, "content": "初稿"}
    assert rpc("draft.read", **scope, source=3)["data"] == {"version": 3, "content": "later"}
    assert rpc("draft.read", projectId=p, branchId=fork_id, source=1)["error"] == "NOT_FOUND"
    history = rpc("draft.history", **scope, before=4)["data"]
    assert isinstance(history, list) and [v["version"] for v in history] == [3, 2, 1]

    repository = tmp_path.resolve() / "backups"
    repository.mkdir()
    snapshot = backup(root, repository)
    recovered = tmp_path.resolve() / "recovered"
    restore(repository, snapshot.id, recovered)
    with closing(sqlite3.connect(recovered / DATABASE)) as raw:
        assert raw.execute(
            "SELECT version,data FROM ordinary_revisions ORDER BY version DESC LIMIT 1"
        ).fetchone() == (4, "初稿".encode())
    assert rpc("draft.current", **scope)["data"] == {"version": 4, "content": "初稿"}

    sessions.revoke("main", token)
    with pytest.raises(IdentityRejected):
        rpc("project.list")
    sessions.close()
    assert DesktopSessions(Profile(profile.root)).profile.author == profile.author
