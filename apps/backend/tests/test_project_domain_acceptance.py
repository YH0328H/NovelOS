import socket
import sqlite3
import subprocess
import sys
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from threading import Thread
from time import monotonic, sleep
from uuid import UUID, uuid4

import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient

from novelos_api.api.v1.project_acceptance import PREFIX, create_acceptance_app
from novelos_api.api.v1.project_identity import LocalSessions
from novelos_api.main import create_app
from novelos_api.project_domain.model import Command, Grant, Principal

BACKEND = Path(__file__).resolve().parents[1]


def migrate(
    file: Path, operation: str = "upgrade", revision: str = "head"
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            sys.executable,
            "-m",
            "alembic",
            "-x",
            f"db=sqlite:///{file.as_posix()}",
            operation,
            revision,
        ],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )


def snapshot(source: Path, destination: Path) -> None:
    assert source.resolve() != destination.resolve()
    destination.parent.mkdir(exist_ok=True)
    with destination.open("xb"):
        pass
    with (
        closing(sqlite3.connect(f"{source.as_uri()}?mode=ro", uri=True)) as source_db,
        closing(sqlite3.connect(destination)) as backup_db,
    ):
        source_db.backup(backup_db)
        assert backup_db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert backup_db.execute("PRAGMA foreign_key_check").fetchall() == []


@dataclass
class Harness:
    file: Path
    sessions: LocalSessions
    client: TestClient
    author: UUID
    creator: dict[str, str]

    def headers(self, *grants: Grant, author: UUID | None = None) -> dict[str, str]:
        token = self.sessions.issue(Principal(author or self.author, frozenset(grants)))
        return {"Authorization": f"Bearer {token}"}

    def create(self, name: str) -> tuple[UUID, UUID]:
        response = self.client.post(
            PREFIX, headers=self.creator, json={"name": name, "command_id": str(uuid4())}
        )
        assert response.status_code == 201, response.text
        return UUID(response.json()["project_id"]), UUID(response.json()["branch_id"])


@pytest.fixture
def synthetic(tmp_path: Path) -> Iterator[Harness]:
    file = (tmp_path / "synthetic-projects.db").resolve()
    initialized = migrate(file, revision="0001_foundation")
    assert initialized.returncode == 0, initialized.stderr
    snapshot(file, file.with_name("before-advance.db"))
    upgraded = migrate(file)
    assert upgraded.returncode == 0, upgraded.stderr
    author = uuid4()
    with closing(sqlite3.connect(file)) as db, db:
        now = datetime.now(UTC).isoformat()
        db.execute(
            "INSERT INTO authors (id, version, created_at, updated_at) VALUES (?, 1, ?, ?)",
            (str(author), now, now),
        )
    app = create_acceptance_app(file)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
        harness = Harness(file, app.state.acceptance_sessions, client, author, {})
        harness.creator = harness.headers(Grant(Command.CREATE_PROJECT))
        yield harness


def rename(
    name: str = "更新名称", version: int = 1, key: UUID | None = None
) -> dict[str, str | int]:
    return {"name": name, "expected_version": version, "command_id": str(key or uuid4())}


def branch_path(project: UUID, branch: UUID) -> str:
    return f"{PREFIX}/{project}/branches/{branch}"


def test_default_app_cannot_mount_routes_and_acceptance_contract_is_separate(
    synthetic: Harness,
) -> None:
    default = TestClient(create_app(), base_url="http://127.0.0.1")
    assert default.post(PREFIX).status_code == 404
    assert all(not path.startswith(PREFIX) for path in default.get("/openapi.json").json()["paths"])
    schema = synthetic.client.get("/openapi.json").json()
    operation = schema["paths"][PREFIX]["post"]
    assert operation["security"] == [{"AcceptanceSession": []}]
    assert {"201", "401", "403", "404", "409", "422", "500", "503"} == set(operation["responses"])
    assert (
        synthetic.client.post(
            PREFIX, json={"name": "Synthetic", "command_id": str(uuid4())}
        ).status_code
        == 401
    )
    for origin in ("http://127.0.0.1:1420", "http://elsewhere.invalid"):
        assert (
            synthetic.client.post(
                PREFIX,
                headers={**synthetic.creator, "Origin": origin},
                json={"name": "Synthetic", "command_id": str(uuid4())},
            ).status_code
            == 403
        )
        preflight = synthetic.client.options(
            PREFIX,
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization",
            },
        )
        assert preflight.status_code == 400


def test_project_read_write_scope_and_owner(synthetic: Harness) -> None:
    a, _ = synthetic.create("作品甲")
    b, _ = synthetic.create("作品乙")
    read = synthetic.headers(Grant(Command.READ_PROJECT, a))
    write = synthetic.headers(Grant(Command.RENAME_PROJECT, a))
    ca, cb = f"{PREFIX}/{a}", f"{PREFIX}/{b}"
    assert synthetic.client.get(ca, headers=read).json()["name"] == "作品甲"
    for path in (cb, f"{PREFIX}/{uuid4()}"):
        missing = synthetic.client.get(path, headers=read)
        assert missing.status_code == 404 and missing.json()["code"] == "NOT_FOUND"
        assert synthetic.client.patch(path, headers=write, json=rename()).status_code == 404
    assert synthetic.client.patch(ca, headers=read, json=rename()).status_code == 403
    assert synthetic.client.get(ca, headers=write).status_code == 403
    bogus = synthetic.headers(
        Grant(Command.READ_PROJECT, a), Grant(Command.RENAME_PROJECT, a), author=uuid4()
    )
    assert synthetic.client.get(ca, headers=bogus).status_code == 404
    assert synthetic.client.patch(ca, headers=bogus, json=rename()).status_code == 404
    assert (
        synthetic.client.patch(
            ca, headers=write, json={**rename(), "author_id": str(synthetic.author)}
        ).status_code
        == 422
    )
    assert synthetic.client.patch(ca, headers=write, json=rename("  ")).status_code == 422
    assert synthetic.client.patch(ca, headers=write, json=rename()).json()["version"] == 2
    assert (
        synthetic.client.get(cb, headers=synthetic.headers(Grant(Command.READ_PROJECT, b))).json()[
            "name"
        ]
        == "作品乙"
    )


def test_branch_scope_and_database_constraints(synthetic: Harness) -> None:
    a, a1 = synthetic.create("A")
    b, b1 = synthetic.create("B")
    a2 = uuid4()
    # A second branch is only a fixture, not a publicly available branch-create command.
    with closing(sqlite3.connect(synthetic.file)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute(
            "INSERT INTO branches SELECT ?, project_id, 'secondary', 1, created_at, updated_at, 0 FROM branches WHERE id = ?",
            (str(a2), str(a1)),
        )
        for sql, args in (
            (
                "INSERT INTO branches SELECT ?, ?, name, 1, created_at, updated_at, 0 FROM branches WHERE id = ?",
                (str(uuid4()), str(uuid4()), str(a1)),
            ),
            (
                "INSERT INTO project_versions SELECT ?, ?, ?, name, 1, created_at FROM branches WHERE id = ?",
                (str(uuid4()), str(a), str(b1), str(b1)),
            ),
            ("UPDATE branches SET project_id=? WHERE id=?", (str(b), str(a1))),
            ("DELETE FROM projects WHERE id=?", (str(a),)),
            ("DELETE FROM branches WHERE id=?", (str(a1),)),
        ):
            with pytest.raises(sqlite3.IntegrityError):
                db.execute(sql, args)
    headers = synthetic.headers(
        Grant(Command.READ_BRANCH, a, a1), Grant(Command.RENAME_BRANCH, a, a1)
    )
    mismatched = synthetic.headers(
        Grant(Command.READ_BRANCH, a, b1), Grant(Command.RENAME_BRANCH, a, b1)
    )
    absent = uuid4()
    missing_grant = synthetic.headers(
        Grant(Command.READ_BRANCH, a, absent), Grant(Command.RENAME_BRANCH, a, absent)
    )
    for path, creds in (
        (branch_path(a, a2), headers),
        (branch_path(b, b1), headers),
        (branch_path(a, b1), mismatched),
        (branch_path(a, absent), missing_grant),
    ):
        assert synthetic.client.get(path, headers=creds).status_code == 404
        assert synthetic.client.patch(path, headers=creds, json=rename()).status_code == 404
    path = branch_path(a, a1)
    assert synthetic.client.patch(path, headers=headers, json=rename()).json()["version"] == 2
    assert synthetic.client.get(path, headers=headers).json()["name"] == "更新名称"
    assert (
        synthetic.client.get(
            branch_path(a, a2), headers=synthetic.headers(Grant(Command.READ_BRANCH, a, a2))
        ).json()["name"]
        == "secondary"
    )


def test_commit_and_replay_atomicity_under_concurrency(synthetic: Harness) -> None:
    a, _ = synthetic.create("Seed")
    path = f"{PREFIX}/{a}"
    headers = synthetic.headers(Grant(Command.RENAME_PROJECT, a))
    same = rename(key=uuid4())
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = list(
            pool.map(lambda _: synthetic.client.patch(path, headers=headers, json=same), range(2))
        )
    assert first.status_code == second.status_code == 200 and first.json() == second.json()
    assert (
        synthetic.client.patch(
            path, headers=headers, json={**same, "name": "Different"}
        ).status_code
        == 409
    )

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(
            pool.map(
                lambda name: synthetic.client.patch(path, headers=headers, json=rename(name, 2)),
                ("one", "two"),
            )
        )
    assert sorted(item.status_code for item in outcomes) == [200, 409]
    with closing(sqlite3.connect(synthetic.file)) as db:
        for table, count in (("project_audit", 3), ("project_outbox", 3), ("project_versions", 4)):
            assert db.execute(f"SELECT count(*) FROM {table}").fetchone() == (count,)
        assert db.execute(
            "SELECT count(*) FROM project_outbox WHERE aggregate_type='project' AND aggregate_id=project_id"
        ).fetchone() == (3,)


def test_failure_at_outbox_rolls_back_creation_and_update(synthetic: Harness) -> None:
    a, _ = synthetic.create("Seed")
    path = f"{PREFIX}/{a}"
    headers = synthetic.headers(Grant(Command.RENAME_PROJECT, a))
    with closing(sqlite3.connect(synthetic.file)) as db, db:
        db.execute(
            "CREATE TRIGGER fail_outbox BEFORE INSERT ON project_outbox BEGIN SELECT RAISE(ABORT, 'synthetic error'); END"
        )
    for response in (
        synthetic.client.patch(path, headers=headers, json=rename()),
        synthetic.client.post(
            PREFIX, headers=synthetic.creator, json={"command_id": str(uuid4()), "name": "Failed"}
        ),
    ):
        assert response.status_code == 500 and response.json()["code"] == "INTERNAL_ERROR"
        assert "synthetic error" not in response.text
    with closing(sqlite3.connect(synthetic.file)) as db:
        assert db.execute("SELECT name, version FROM projects").fetchall() == [("Seed", 1)]
        for table, count in (
            ("branches", 1),
            ("project_versions", 2),
            ("project_audit", 1),
            ("project_outbox", 1),
        ):
            assert db.execute(f"SELECT count(*) FROM {table}").fetchone() == (count,)


def test_migration_backup_recovery_and_refusal_to_drop_data(synthetic: Harness) -> None:
    a, _ = synthetic.create("Recover me")
    retained = migrate(synthetic.file, "downgrade", "0001_foundation")
    assert (
        retained.returncode != 0 and "Refusing to drop nonempty Project Domain" in retained.stderr
    )
    repeated = migrate(synthetic.file)
    assert repeated.returncode == 0, repeated.stderr
    saved = synthetic.file.with_name("after-data.db")
    snapshot(synthetic.file, saved)
    restored = synthetic.file.parent / "restored" / synthetic.file.name
    snapshot(saved, restored)
    before = synthetic.file.parent / "before-restored" / synthetic.file.name
    snapshot(synthetic.file.with_name("before-advance.db"), before)
    with closing(sqlite3.connect(before)) as db:
        assert db.execute("SELECT version_num FROM alembic_version").fetchone() == (
            "0001_foundation",
        )
        assert db.execute(
            "SELECT count(*) FROM sqlite_master WHERE name='projects'"
        ).fetchone() == (0,)
    assert migrate(before).returncode == 0
    assert migrate(before, "downgrade", "0001_foundation").returncode == 0
    assert migrate(before).returncode == 0
    app = create_acceptance_app(restored)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
        assert client.get("/api/v1/health").status_code == 200
        assert client.get(f"{PREFIX}/{a}", headers=synthetic.creator).status_code == 401
        h = Harness(restored, app.state.acceptance_sessions, client, synthetic.author, {})
        assert (
            client.get(f"{PREFIX}/{a}", headers=h.headers(Grant(Command.READ_PROJECT, a))).json()[
                "name"
            ]
            == "Recover me"
        )


def test_failed_migration_removes_partial_ddl(tmp_path: Path) -> None:
    file = (tmp_path / "synthetic-projects.db").resolve()
    assert migrate(file, revision="0001_foundation").returncode == 0
    with closing(sqlite3.connect(file)) as db, db:
        db.execute("CREATE TABLE branches (fixture INTEGER)")
    failed = migrate(file)
    assert failed.returncode != 0 and "table branches already exists" in failed.stderr
    with closing(sqlite3.connect(file)) as db:
        assert db.execute("SELECT version_num FROM alembic_version").fetchone() == (
            "0001_foundation",
        )
        assert db.execute(
            "SELECT count(*) FROM sqlite_master WHERE name IN ('authors', 'projects')"
        ).fetchone() == (0,)


def test_real_loopback_http_authentication(synthetic: Harness) -> None:
    app = create_acceptance_app(synthetic.file)
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=0,
        access_log=False,
        proxy_headers=False,
        log_level="error",
        lifespan="on",
        ws="none",
    )
    server = uvicorn.Server(config)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        worker = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        worker.start()
        try:
            deadline = monotonic() + 8
            while not server.started and worker.is_alive() and monotonic() < deadline:
                sleep(0.02)
            assert server.started
            token = app.state.acceptance_sessions.issue(
                Principal(synthetic.author, frozenset({Grant(Command.CREATE_PROJECT)}))
            )
            body = {"command_id": str(uuid4()), "name": "Synthetic HTTP"}
            auth = {"Authorization": f"Bearer {token}"}
            with httpx.Client(
                base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=3
            ) as client:
                assert client.get("/api/v1/health").status_code == 200
                assert client.post(PREFIX, json=body).status_code == 401
                assert (
                    client.post(PREFIX, json=body, headers={**auth, "Origin": "null"}).status_code
                    == 403
                )
                assert client.post(PREFIX, json=body, headers=auth).status_code == 201
        finally:
            server.should_exit = True
            worker.join(timeout=8)
            assert not worker.is_alive()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(1)
        assert probe.connect_ex(("127.0.0.1", port)) != 0
