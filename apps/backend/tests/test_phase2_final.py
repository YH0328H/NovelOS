import json
import sqlite3
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from subprocess import PIPE, Popen
from uuid import uuid4

import pytest

from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.desktop_workspace import open_workspace
from novelos_api.project_domain import service
from novelos_api.project_domain.recovery import DATABASE, RecoveryError, backup, restore
from novelos_api.workspace_selection import generation_path, switch_workspace, workspace_guard


def test_batch_is_atomic(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)

    def rpc(op: str, **fields: object):
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": token,
                "request": {"op": op, **fields},
            },
        )

    project = rpc("project.create", name="Fixture", commandId=str(uuid4()))["data"]
    scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}

    def approved():
        ident = rpc("proposal.createBatch", **scope, commandId=str(uuid4()), canon="c", memory="m")[
            "data"
        ]
        detail = rpc("proposal.read", **scope, proposalId=ident)["data"]
        assert len(detail["changes"]) == 2
        hidden = detail["changes"][1]["id"]
        assert rpc("proposal.read", **scope, proposalId=hidden)["error"] == "NOT_FOUND"
        args = {**scope, "proposalId": ident, "digest": detail["digest"]}
        for action, state in (
            ("submit", "Submitted"),
            ("review", "Reviewing"),
            ("approve", "Approved"),
        ):
            assert (
                rpc("proposal.decide", **args, commandId=str(uuid4()), action=action, note="")[
                    "data"
                ]["state"]
                == state
            )
        return args

    first, stale, expired = approved(), approved(), approved()
    assert rpc("canon.coreRead", **scope, version=None)["data"] is None
    future = datetime.now(UTC) + timedelta(hours=25)

    class FutureClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return future

    with monkeypatch.context() as clock:
        clock.setattr(service, "datetime", FutureClock)
        result = rpc("proposal.apply", **expired, commandId=str(uuid4()))["data"]
        assert (result["state"], result["note"]) == ("Expired", "APPROVAL_EXPIRED")
    file = generation_path(profile.root, profile.author, None) / DATABASE
    with closing(sqlite3.connect(file)) as db, db:
        db.execute("""CREATE TRIGGER fail_second BEFORE INSERT ON protected_revisions
            WHEN NEW.target='memory' BEGIN SELECT RAISE(ABORT,'fixture'); END""")
    args = {**first, "commandId": str(uuid4())}
    assert rpc("proposal.apply", **args)["error"] == "STORAGE_UNAVAILABLE"
    assert rpc("canon.coreRead", **scope, version=None)["data"] is None
    with closing(sqlite3.connect(file)) as db, db:
        assert db.execute("SELECT count(*) FROM protected_revisions").fetchone() == (0,)
        db.execute("DROP TRIGGER fail_second")
    with ThreadPoolExecutor(max_workers=4) as workers:
        results = list(workers.map(lambda _: rpc("proposal.apply", **args), range(12)))
    applied = results[0]
    assert applied["data"]["state"] == "Applied"
    assert all(result == applied for result in results)
    core = rpc("canon.coreRead", **scope, version=1)["data"]
    assert (core["version"], core["content"], core["proposalId"]) == (1, "c", first["proposalId"])
    assert rpc("canon.coreRead", **scope, version=2)["error"] == "NOT_FOUND"
    assert (
        rpc("canon.coreRead", **(scope | {"branchId": str(uuid4())}), version=None)["error"]
        == "NOT_FOUND"
    )
    memory = rpc("memory.read", **scope, version=None)["data"]
    assert (memory["version"], memory["content"], memory["proposalId"]) == (
        1,
        "m",
        first["proposalId"],
    )
    assert rpc("proposal.apply", **stale, commandId=str(uuid4()))["data"]["note"] == "BASE_CHANGED"
    with closing(sqlite3.connect(file)) as db:
        assert db.execute(
            "SELECT count(*) FROM project_outbox WHERE event_type='proposal.applied'"
        ).fetchone() == (1,)
        assert db.execute(
            "SELECT target,version FROM protected_revisions ORDER BY target"
        ).fetchall() == [("canon", 1), ("memory", 1)]


def test_offline_selection_and_real_backend_force_stop(tmp_path: Path) -> None:
    profile = Profile(tmp_path.resolve())
    repository = tmp_path / "backups"
    repository.mkdir()
    root = generation_path(profile.root, profile.author, None)
    open_workspace(profile.root, profile.author).close()
    generation = uuid4()
    candidate = generation_path(profile.root, profile.author, generation)
    candidate.parent.mkdir()
    snapshot = backup(root, repository.resolve())
    restore(repository.resolve(), snapshot.id, candidate)
    invalid = uuid4()
    invalid_dir = generation_path(profile.root, profile.author, invalid)
    invalid_dir.mkdir()
    (invalid_dir / DATABASE).write_bytes(b"not a database")
    with pytest.raises(sqlite3.DatabaseError):
        switch_workspace(profile.root, profile.author, None, invalid, repository.resolve())
    with workspace_guard(profile.root), pytest.raises(sqlite3.OperationalError, match="locked"):
        switch_workspace(profile.root, profile.author, None, generation, repository.resolve())
    switch_workspace(profile.root, profile.author, None, generation, repository.resolve())
    args = [sys.executable, "-m", "novelos_api.desktop_identity", str(profile.root)]

    def send(child, op: str, **fields: object):
        child.stdin.write(json.dumps({"op": op, "window": "main", **fields}) + "\n")
        child.stdin.flush()
        return json.loads(child.stdout.readline())

    with Popen(args, stdin=PIPE, stdout=PIPE, text=True) as child:
        try:
            token = send(child, "begin")["credential"]
            assert send(
                child,
                "workspace",
                credential=token,
                request={
                    "op": "project.create",
                    "name": "Selected",
                    "commandId": str(uuid4()),
                },
            )["ok"]
        finally:
            child.kill()
            child.wait(timeout=10)
    with Popen(args, stdin=PIPE, stdout=PIPE, text=True) as child:
        try:
            assert not send(child, "status", credential=token)["ok"]
            new = send(child, "begin")["credential"]
            assert (
                send(child, "workspace", credential=new, request={"op": "project.list"})["data"][0][
                    "name"
                ]
                == "Selected"
            )
        finally:
            assert child.stdin is not None
            child.stdin.close()
            child.wait(timeout=10)
    with pytest.raises(RecoveryError, match="changed"):
        switch_workspace(profile.root, profile.author, None, uuid4(), repository.resolve())
    switch_workspace(profile.root, profile.author, generation, None, repository.resolve())
    with closing(sqlite3.connect(root / DATABASE)) as db:
        assert db.execute("SELECT count(*) FROM projects").fetchone() == (0,)
    with closing(sqlite3.connect(candidate / DATABASE)) as db:
        assert db.execute("SELECT count(*) FROM projects").fetchone() == (1,)


def test_windows_process_death_during_uncommitted_write(tmp_path: Path) -> None:
    live = tmp_path / "live.sqlite3"
    rollback = tmp_path / "rollback.sqlite3"
    with closing(sqlite3.connect(live)) as db:
        db.execute("CREATE TABLE sample (content TEXT NOT NULL)")
        db.execute("INSERT INTO sample VALUES ('committed')")
        db.commit()
        with closing(sqlite3.connect(rollback)) as copy:
            db.backup(copy)
    args = [
        sys.executable,
        "-c",
        """
import sqlite3
import sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute('BEGIN IMMEDIATE')
    db.execute("UPDATE sample SET content = 'uncommitted'")
    print('transaction-open', flush=True)
    sys.stdin.readline()
""",
        str(live),
    ]
    with Popen(args, stdin=PIPE, stdout=PIPE, text=True) as child:
        try:
            assert child.stdout is not None
            assert child.stdout.readline().strip() == "transaction-open"
        finally:
            child.kill()
            child.wait(timeout=10)
    for file in (live, rollback):
        with closing(sqlite3.connect(file)) as db:
            assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
            assert db.execute("SELECT content FROM sample").fetchone() == ("committed",)
