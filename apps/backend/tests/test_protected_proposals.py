import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from subprocess import run
from uuid import uuid4

from novelos_api.connector_calls import CONNECTOR_CALLS_REVISION
from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.project_domain.recovery import DATABASE, backup, restore
from novelos_api.workspace_upgrade import prepare_upgrade


def test_upgrade_prepares_new_directory_and_preserves_previous_schema(tmp_path: Path) -> None:
    live = tmp_path.resolve() / "old"
    live.mkdir()
    args = [sys.executable, "-m", "alembic", "-x", f"db=sqlite:///{(live / DATABASE).as_posix()}"]
    run([*args, "upgrade", "0003_ordinary_storage"], check=True, timeout=20)
    repository = tmp_path / "repository"
    repository.mkdir()
    candidate = tmp_path / "candidate"
    snapshot = prepare_upgrade(live, repository.resolve(), candidate.resolve())
    recovered = tmp_path / "rollback"
    restore(repository.resolve(), snapshot.id, recovered.resolve())
    for root, revision in (
        (live, "0003_ordinary_storage"),
        (recovered, "0003_ordinary_storage"),
        (candidate, CONNECTOR_CALLS_REVISION),
    ):
        with closing(sqlite3.connect(root / DATABASE)) as db:
            assert db.execute("SELECT version_num FROM alembic_version").fetchone() == (revision,)


def test_desktop_proposals_are_scoped_fixed_and_applied_once(tmp_path: Path) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)

    def call(op: str, **fields: object):
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": token,
                "request": {"op": op, **fields},
            },
        )

    project = call("project.create", name="Synthetic", commandId=str(uuid4()))["data"]
    scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
    root = profile.root / "authors" / str(profile.author)

    def draft(target: str, content: str):
        request = {**scope, "commandId": str(uuid4()), "target": target, "content": content}
        result = call("proposal.create", **request)
        assert result == call("proposal.create", **request)
        proposal_id = result["data"]
        detail = call("proposal.read", **scope, proposalId=proposal_id)["data"]
        return {**scope, "proposalId": proposal_id, "digest": detail["proposal"]["digest"]}

    def decide(proposal: dict, action: str):
        return call(
            "proposal.decide", **proposal, action=action, note="synthetic", commandId=str(uuid4())
        )

    first = draft("canon", "first canon")
    stale = draft("canon", "stale canon")
    memory = draft("memory", "isolated memory")
    batch = call(
        "proposal.createBatch",
        **scope,
        commandId=str(uuid4()),
        canon="batch canon",
        memory="batch memory",
    )["data"]

    def queue(kind="pending", before=None, **where):
        return call("proposal.queue", **(where or scope), queue=kind, before=before)

    assert queue()["data"] == {"items": [], "next": None}
    listed = {item["id"]: (item["target"], item["state"]) for item in queue("all")["data"]["items"]}
    assert listed == {
        first["proposalId"]: ("canon", "Draft"),
        stale["proposalId"]: ("canon", "Draft"),
        memory["proposalId"]: ("memory", "Draft"),
        batch: ("batch", "Draft"),
    }
    other = call("project.create", name="Other", commandId=str(uuid4()))["data"]
    other_scope = {"projectId": str(other["project_id"]), "branchId": str(other["branch_id"])}
    assert queue("all", **other_scope)["data"]["items"] == []
    assert queue("all", before=batch, **other_scope)["error"] == "NOT_FOUND"

    def approval_count():
        return next(
            row["approvals"]
            for row in call("runtime.overview")["data"]
            if row["branchId"] == scope["branchId"]
        )

    assert approval_count() == 0
    assert call("proposal.apply", **first, commandId=str(uuid4()))["error"] == "CONFLICT"
    assert (
        call(
            "proposal.read",
            projectId=scope["projectId"],
            branchId=str(uuid4()),
            proposalId=first["proposalId"],
        )["error"]
        == "NOT_FOUND"
    )
    assert call("canon.write", **scope)["error"] == "INVALID_REQUEST"
    for proposal in (first, stale, memory):
        for action, state in (
            ("submit", "Submitted"),
            ("review", "Reviewing"),
            ("approve", "Approved"),
        ):
            assert decide(proposal, action)["data"]["state"] == state
    assert approval_count() == 3
    assert {item["id"]: item["state"] for item in queue()["data"]["items"]} == {
        item["proposalId"]: "Approved" for item in (first, stale, memory)
    }
    with closing(sqlite3.connect(root / DATABASE)) as db, db:
        assert db.execute("SELECT COUNT(*) FROM protected_revisions").fetchone() == (0,)
        db.execute(
            "CREATE TRIGGER reject_event BEFORE INSERT ON project_outbox BEGIN SELECT RAISE(ABORT,'fixture'); END"
        )
    command = str(uuid4())
    assert call("proposal.apply", **first, commandId=command)["error"] == "STORAGE_UNAVAILABLE"
    with closing(sqlite3.connect(root / DATABASE)) as db, db:
        assert db.execute("SELECT COUNT(*) FROM protected_revisions").fetchone() == (0,)
        db.execute("DROP TRIGGER reject_event")
    applied = call("proposal.apply", **first, commandId=command)
    assert applied["data"]["state"] == "Applied"
    assert call("proposal.apply", **first, commandId=command) == applied
    assert call("proposal.apply", **first, commandId=str(uuid4()))["error"] == "CONFLICT"
    assert call("proposal.apply", **stale, commandId=str(uuid4()))["data"]["note"] == "BASE_CHANGED"
    assert call("proposal.apply", **memory, commandId=str(uuid4()))["data"]["state"] == "Applied"
    assert approval_count() == 0
    assert queue()["data"]["items"] == []
    final_states = {item["id"]: item["state"] for item in queue("all")["data"]["items"]}
    assert final_states[first["proposalId"]] == "Applied" and final_states[batch] == "Draft"
    repository = tmp_path / "backups"
    repository.mkdir()
    snapshot = backup(root, repository.resolve())
    recovered = tmp_path.resolve() / "recovered"
    restore(repository.resolve(), snapshot.id, recovered)
    with closing(sqlite3.connect(recovered / DATABASE)) as db:
        assert db.execute(
            "SELECT target,version FROM protected_revisions ORDER BY target"
        ).fetchall() == [("canon", 1), ("memory", 1)]
        assert db.execute(
            "SELECT COUNT(*) FROM proposal_decisions WHERE state='Applied'"
        ).fetchone() == (2,)
        assert db.execute(
            "SELECT COUNT(*) FROM project_outbox WHERE event_type='proposal.applied'"
        ).fetchone() == (2,)
