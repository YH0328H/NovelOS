import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path
from uuid import uuid4

import pytest

from novelos_api import desktop_identity
from novelos_api.chapter_context import ContextCache
from novelos_api.desktop_identity import DesktopSessions, IdentityRejected, Profile, _request
from novelos_api.project_domain.model import Command, Forbidden, Grant, NotFound


def test_cache_preference_is_authorized_and_restored(tmp_path: Path, monkeypatch) -> None:
    cache = ContextCache(1)
    monkeypatch.setattr(desktop_identity, "context_cache", cache)
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    author, _ = sessions.issue("author", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)

    def call(op, readonly=False, **fields):
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "viewer" if readonly else "author",
                "credential": viewer if readonly else author,
                "request": {"op": op, **fields},
            },
        )

    assert call("runtime.cacheRead", True)["data"]["version"] == 0
    assert call("runtime.cacheSave", True, expected=0, capacity=0)["error"] == "FORBIDDEN"
    assert call("runtime.cacheSave", expected=0, capacity=129)["error"] == "INVALID_REQUEST"
    assert call("runtime.cacheSave", expected=0, capacity=0)["data"] == {
        "version": 1,
        "capacity": 0,
    }
    assert call("runtime.cacheSave", expected=0, capacity=1)["error"] == "CONFLICT"
    assert cache.stats(uuid4(), uuid4(), uuid4())["capacity"] == 0
    sessions.close()
    cache.configure(128)
    reopened = DesktopSessions(Profile(tmp_path.resolve()))
    try:
        assert reopened.profile.cache_preference() == (1, 0)
        assert cache.stats(uuid4(), uuid4(), uuid4())["capacity"] == 0
    finally:
        reopened.close()


def test_window_lifecycle_and_policy(tmp_path: Path) -> None:
    now = 0.0
    root = tmp_path.resolve()
    profile = Profile(root)
    sessions = DesktopSessions(profile, clock=lambda: now)
    token, ttl = sessions.issue("main", None)
    assert ttl == 900
    other, _ = sessions.issue("workspace-b", None)
    assert token != other
    for window, secret in (("main", ""), ("main", "x" * 43), ("workspace-b", token)):
        with pytest.raises(IdentityRejected):
            sessions.status(window, secret)
    project, branch = uuid4(), uuid4()
    read = Grant(Command.READ_BRANCH, project, branch)
    assert sessions.authorize("main", token, read, frozenset({read})).author_id == profile.author
    with pytest.raises(Forbidden):
        sessions.authorize(
            "main", token, Grant(Command.RENAME_BRANCH, project, branch), frozenset({read})
        )
    for target in (
        Grant(Command.READ_BRANCH, uuid4(), branch),
        Grant(Command.READ_BRANCH, project, uuid4()),
    ):
        with pytest.raises(NotFound):
            sessions.authorize("main", token, target, frozenset({read}))
    now = 600
    renewed, _ = sessions.issue("main", token)
    with pytest.raises(IdentityRejected):
        sessions.status("main", token)
    sessions.revoke("main", renewed)
    with pytest.raises(IdentityRejected):
        sessions.status("main", renewed)
    now = 901
    with pytest.raises(IdentityRejected):
        sessions.status("workspace-b", other)
    sessions.close()
    restart = DesktopSessions(Profile(root))
    assert restart.profile.author == profile.author
    with pytest.raises(IdentityRejected):
        restart.status("main", token)
    with closing(sqlite3.connect(root / "desktop-identity.sqlite3")) as db:
        events = {row[0] for row in db.execute("SELECT event FROM session_audit")}
        assert {
            "started",
            "issued",
            "renewed",
            "revoked",
            "expired",
            "authorization_denied",
            "closed",
        } <= events
        assert token.encode() not in (root / "desktop-identity.sqlite3").read_bytes()


def test_pipe_rejects_untrusted_fields_and_abnormal_exit(tmp_path: Path) -> None:
    root = str(tmp_path.resolve())
    args = [sys.executable, "-m", "novelos_api.desktop_identity", root]
    message = json.dumps({"op": "begin", "window": "main", "author": str(uuid4())})
    bad = subprocess.run(
        args, input=message + "\n", text=True, capture_output=True, timeout=10, check=False
    )
    assert bad.returncode == 0 and json.loads(bad.stdout) == {"ok": False}
    bad = subprocess.run(
        args, input="x" * 4097, text=True, capture_output=True, timeout=10, check=False
    )
    assert bad.returncode == 2 and not bad.stdout and not bad.stderr
    with subprocess.Popen(
        args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True
    ) as process:
        assert process.stdin is not None and process.stdout is not None
        process.stdin.write('{"op":"begin","window":"main"}\n')
        process.stdin.flush()
        token = json.loads(process.stdout.readline())["credential"]
        process.kill()
        process.wait(timeout=10)
    request = json.dumps({"op": "status", "window": "main", "credential": token})
    result = subprocess.run(
        args, input=request + "\n", text=True, capture_output=True, timeout=10, check=False
    )
    assert result.returncode == 0 and json.loads(result.stdout) == {"ok": False}
