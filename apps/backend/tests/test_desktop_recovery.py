import sqlite3
from contextlib import closing
from pathlib import Path
from uuid import uuid4

import pytest

from novelos_api.desktop_identity import DesktopSessions, IdentityRejected, Profile, _request
from novelos_api.project_domain.recovery import DATABASE
from novelos_api.workspace_selection import generation_path, selected, workspace_guard


def test_desktop_restore_switches_atomically_and_retains_the_previous_library(
    tmp_path: Path,
) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)

    with workspace_guard(profile.root) as guard:

        def call(op, *, read_only=False, **args):
            return _request(
                sessions,
                {
                    "op": "workspace",
                    "window": "viewer" if read_only else "main",
                    "credential": viewer if read_only else token,
                    "request": {"op": op, **args},
                },
                selected(guard, profile.author),
                selection=guard,
            )

        def create(name):
            assert call("project.create", name=name, commandId=str(uuid4()))["ok"]

        create("Original")
        saved = str(call("backup.create")["data"]["id"])
        create("After backup")
        assert (
            call("backup.restore", read_only=True, id=saved, confirmed=True)["error"] == "FORBIDDEN"
        )
        assert call("backup.restore", id=saved, confirmed=False)["error"] == "INVALID_REQUEST"
        assert call("backup.restore", id=str(uuid4()), confirmed=True)["error"] == "NOT_FOUND"
        assert selected(guard, profile.author) is None

        response = call("backup.restore", id=saved, confirmed=True)
        safety = str(response["data"]["safetyBackupId"])
        with pytest.raises(IdentityRejected):
            call("project.list", read_only=True)
        with pytest.raises(IdentityRejected):
            call("project.list")
        token, _ = sessions.issue("main", None)
        assert [row["name"] for row in call("project.list")["data"]] == ["Original"]
        assert {item["id"] for item in call("backup.list")["data"]} == {saved, safety}
        first_recovery = selected(guard, profile.author)
        assert first_recovery is not None

    with workspace_guard(profile.root) as guard:
        assert selected(guard, profile.author) == first_recovery
        assert call("backup.restore", id=safety, confirmed=True)["ok"]
        token, _ = sessions.issue("main", None)
        assert {row["name"] for row in call("project.list")["data"]} == {"Original", "After backup"}
    sessions.close()


def test_existing_workspace_is_upgraded_in_a_copy_by_writer_only(tmp_path: Path) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)
    file = generation_path(profile.root, profile.author, None) / DATABASE
    with workspace_guard(profile.root) as guard:

        def call(window, credential, op, **args):
            return _request(
                sessions,
                {
                    "op": "workspace",
                    "window": window,
                    "credential": credential,
                    "request": {"op": op, **args},
                },
                selected(guard, profile.author),
                selection=guard,
            )

        assert call("main", token, "project.create", name="Keep", commandId=str(uuid4()))["ok"]
        with closing(sqlite3.connect(file)) as db, db:
            db.execute("DROP TABLE agent_policy")
            db.execute("DROP TABLE public_model_calls")
            db.execute("DROP TABLE public_preview_runs")
            db.execute("DROP TABLE scoped_workflow_policy")
            db.execute("DROP TABLE workflow_restrictions")
            db.execute("DROP TABLE agent_definitions")
            db.execute("DROP TABLE direct_model_usage")
            db.execute("DROP TABLE workflow_budgets")
            db.execute("DROP TABLE workflow_packs")
            db.execute("DROP TABLE knowledge_pack_members")
            db.execute("DROP TABLE knowledge_packs")
            db.execute("DROP TABLE analysis_outcomes")
            db.execute("DROP TABLE capability_revisions")
            db.execute("DROP TABLE style_revisions")
            db.execute("DROP TABLE workflow_actions")
            db.execute("DROP TABLE workflow_nodes")
            db.execute("DROP TABLE workflow_runs")
            db.execute("DROP TABLE entity_canon_revisions")
            db.execute("ALTER TABLE protected_proposals DROP COLUMN subject_json")
            db.execute("DROP TRIGGER research_search_insert")
            db.execute("DROP TABLE research_search")
            db.execute("UPDATE alembic_version SET version_num='0010_research_notes'")
        assert call("viewer", viewer, "project.list")["ok"]
        assert selected(guard, profile.author) is None
        assert [row["name"] for row in call("main", token, "project.list")["data"]] == ["Keep"]
        assert selected(guard, profile.author) is not None
        with closing(sqlite3.connect(file)) as db:
            assert db.execute("SELECT version_num FROM alembic_version").fetchone() == (
                "0010_research_notes",
            )
    sessions.close()
