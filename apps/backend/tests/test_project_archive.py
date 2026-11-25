import sqlite3
from contextlib import closing
from json import dumps, loads
from pathlib import Path
from uuid import uuid4

from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.project_domain.recovery import DATABASE, backup, restore


def test_archive_is_reversible_and_blocks_new_branch_writes(tmp_path: Path, monkeypatch) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    author, _ = sessions.issue("main", None)
    reader, _ = sessions.issue("reader", None, can_write=False)

    def call(op: str, *, readonly: bool = False, **params: object):
        response = _request(
            sessions,
            {
                "window": "reader" if readonly else "main",
                "op": "workspace",
                "credential": reader if readonly else author,
                "request": {"op": op, **params},
            },
        )
        return loads(dumps(response, default=str))

    created = call("project.create", name="Archive fixture", commandId=str(uuid4()))["data"]
    project = {"projectId": created["project_id"]}
    branch = {**project, "branchId": created["branch_id"]}
    endpoints = []
    catalog = {
        "server": "Local",
        "protocol": "2025-06-18",
        "version": "1",
        "tools": [],
        "truncated": False,
    }

    def discover(endpoint):
        endpoints.append(endpoint)
        return catalog

    monkeypatch.setattr("novelos_api.desktop_workspace.discover_catalog", discover)
    endpoint = "http://127.0.0.1:8765/mcp"
    connector = {**branch, "endpoint": endpoint}
    assert call("connector.discover", readonly=True, **connector)["error"] == "FORBIDDEN"
    assert (
        call("connector.discover", **(connector | {"branchId": str(uuid4())}))["error"]
        == "NOT_FOUND"
    )
    assert call("connector.discover", **connector)["data"] == catalog
    assert endpoints == [endpoint]
    calls = []

    def invoke(*args):
        calls.append(args)
        return {"isError": False, "text": [], "structuredContent": None}

    monkeypatch.setattr("novelos_api.connector_calls.call_tool", invoke)
    tool = {
        **connector,
        "commandId": str(uuid4()),
        "name": "search",
        "revision": "a" * 64,
        "arguments": {"q": "harbor"},
        "confirmed": True,
    }
    assert call("connector.call", readonly=True, **tool)["error"] == "FORBIDDEN"
    assert call("connector.call", **(tool | {"branchId": str(uuid4())}))["error"] == "NOT_FOUND"
    assert call("connector.call", **(tool | {"confirmed": False}))["error"] == "FORBIDDEN"
    assert call("connector.call", **tool)["ok"]
    assert call("connector.call", **tool)["error"] == "CONNECTOR_ALREADY_SUBMITTED"
    assert calls == [(endpoint, "search", "a" * 64, {"q": "harbor"})]
    history = call("connector.history", readonly=True, **branch)["data"]
    assert [(row["id"], row["name"], row["state"]) for row in history] == [
        (tool["commandId"], "search", "Completed")
    ]
    assert set(history[0]) == {"id", "name", "revision", "state", "started_at", "finished_at"}
    assert (
        call("connector.history", **(branch | {"branchId": str(uuid4())}))["error"] == "NOT_FOUND"
    )
    saved = {**branch, "expected": 0, "content": "Draft retained", "commandId": str(uuid4())}
    initial = call("draft.save", **saved)
    assert initial["ok"], initial
    proposal = call(
        "proposal.create",
        **branch,
        commandId=str(uuid4()),
        target="canon",
        content="Protected change",
    )["data"]
    review = call("proposal.read", **branch, proposalId=proposal)["data"]
    archive = {**project, "expected": 1, "commandId": str(uuid4()), "confirmed": True}
    assert call("project.archive", readonly=True, **archive)["error"] == "FORBIDDEN"
    assert not call("project.archive", **{**archive, "confirmed": False})["ok"]
    assert call("project.archive", **{**archive, "projectId": str(uuid4())})["error"] == "NOT_FOUND"
    assert call("project.archive", **{**archive, "expected": 2})["error"] == "CONFLICT"
    receipt = call("project.archive", **archive)
    assert receipt["data"]["version"] == 2
    assert call("project.archive", **archive) == receipt
    assert call("project.list")["data"][0]["archived"] is True
    assert call("connector.discover", **connector)["error"] == "FORBIDDEN"
    assert endpoints == [endpoint]
    assert call("connector.call", **tool)["error"] == "FORBIDDEN"
    assert len(calls) == 1
    assert call("draft.current", **branch)["data"] == {"version": 1, "content": "Draft retained"}
    assert call("draft.save", **saved)["ok"]  # receipt replay is not a new write
    assert (
        call("draft.save", **{**saved, "expected": 1, "commandId": str(uuid4())})["error"]
        == "FORBIDDEN"
    )
    assert (
        call("branch.create", **project, expected=2, commandId=str(uuid4()), name="Blocked")[
            "error"
        ]
        == "FORBIDDEN"
    )
    assert (
        call("asset.import", **branch, commandId=str(uuid4()), base64="iVBORw0KGgo=")["error"]
        == "FORBIDDEN"
    )
    assert (
        call(
            "proposal.decide",
            **branch,
            commandId=str(uuid4()),
            proposalId=proposal,
            action="submit",
            digest=review["digest"],
            note="",
        )["error"]
        == "FORBIDDEN"
    )

    root = profile.root / "authors" / str(profile.author)
    repo = tmp_path / "archive-backup"
    repo.mkdir()
    candidate = tmp_path / "archive-restored"
    restore(repo, backup(root, repo).id, candidate)
    with closing(sqlite3.connect(candidate / DATABASE)) as connection:
        assert connection.execute("SELECT archived,version FROM projects").fetchall() == [(1, 2)]
        assert connection.execute("SELECT id,state FROM connector_calls").fetchall() == [
            (tool["commandId"], "Completed")
        ]

    assert (
        call("project.unarchive", **{**archive, "expected": 2, "commandId": str(uuid4())})["data"][
            "version"
        ]
        == 3
    )
    assert call("project.list")["data"][0]["archived"] is False
    assert (
        call("draft.save", **{**saved, "expected": 1, "commandId": str(uuid4())})["data"]["version"]
        == 2
    )
    with closing(sqlite3.connect(root / DATABASE)) as connection:
        assert connection.execute(
            "SELECT event_type FROM project_outbox WHERE event_type IN ('project.archived','project.unarchived') ORDER BY aggregate_version"
        ).fetchall() == [("project.archived",), ("project.unarchived",)]
