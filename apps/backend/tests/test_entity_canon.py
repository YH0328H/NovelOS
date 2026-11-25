import sqlite3
from contextlib import closing
from json import dumps, loads
from pathlib import Path
from typing import Any
from uuid import uuid4

from novelos_api.chapter_continuity import check_chapter
from novelos_api.chapter_writer import draft_chapter
from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.model_gateway import ModelGateway, ProviderOutput
from novelos_api.project_domain.recovery import DATABASE


def test_entity_canon_is_independent_versioned_and_author_approved(tmp_path: Path) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)

    def call(op: str, *, read_only: Any = False, **fields: Any) -> Any:
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "viewer" if read_only else "main",
                "credential": viewer if read_only else token,
                "request": {"op": op, **fields},
            },
        )

    try:
        project = call("project.create", name="Harbor", commandId=str(uuid4()))["data"]
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}

        def create(kind, title, order, references=None):
            return call(
                "story.save",
                **scope,
                id=None,
                expected=0,
                commandId=str(uuid4()),
                draft={
                    "kind": kind,
                    "title": title,
                    "notes": "Fixture",
                    "order": order,
                    "references": references or {},
                },
            )["data"]

        arc = create("story_arc", "Crossing", None)
        chapter = create("chapter", "Arrival", 1, {"arc": [arc["id"]]})
        later = create("chapter", "Departure", 2, {"arc": [arc["id"]]})
        other = create("world_entity", "Harbor", None)
        target = {**scope, "id": chapter["id"]}
        setting = {**scope, "id": other["id"]}
        assert call("story.manuscriptSave", **target, version=1, expected=0, content="First.")["ok"]

        def propose(target, base, revision):
            args = {
                **target,
                "base": base,
                "version": 1,
                "revision": revision,
                "commandId": str(uuid4()),
            }
            assert call("proposal.createEntity", read_only=True, **args)["error"] == "FORBIDDEN"
            reply = call("proposal.createEntity", **args)
            assert reply["ok"], reply
            assert call("proposal.createEntity", **args) == reply
            return reply["data"]

        def decision(proposal, action, *, read_only=False):
            detail = call("proposal.read", **scope, proposalId=proposal)["data"]
            args = {
                **scope,
                "proposalId": proposal,
                "digest": detail["digest"],
                "commandId": str(uuid4()),
            }
            return (
                call("proposal.apply", read_only=read_only, **args)
                if action == "apply"
                else call("proposal.decide", read_only=read_only, **args, action=action, note="")
            )

        def approve(proposal):
            for action, state in (
                ("submit", "Submitted"),
                ("review", "Reviewing"),
                ("approve", "Approved"),
            ):
                assert decision(proposal, action)["data"]["state"] == state

        def history(target):
            return call("canon.entityHistory", **target, before=None)["data"]

        first, stale, separate = (
            propose(target, 0, 1),
            propose(target, 0, 1),
            propose(setting, 0, None),
        )
        assert decision(first, "apply")["error"] == "CONFLICT"
        assert decision(first, "submit", read_only=True)["error"] == "FORBIDDEN"
        approve(first)
        approve(stale)
        approve(separate)
        assert history(target) == []
        assert call("story.manuscriptSave", **target, version=1, expected=1, content="Second.")[
            "ok"
        ]
        assert decision(first, "apply")["data"]["state"] == "Applied"
        assert decision(stale, "apply")["data"]["state"] == "Failed"
        assert decision(separate, "apply")["data"]["state"] == "Applied"
        assert call("canon.entityRead", **target, version=1)["data"] == "First."
        assert history(setting)[0]["subject"]["title"] == "Harbor"
        assert (
            call("story.manuscriptRead", **target, revision=None, version=1)["data"]["content"]
            == "Second."
        )

        second = propose(target, 1, 2)
        approve(second)
        assert decision(second, "apply")["data"]["state"] == "Applied"
        restored = call(
            "proposal.restoreEntity", **target, base=2, source=1, commandId=str(uuid4())
        )["data"]
        approve(restored)
        assert decision(restored, "apply")["data"]["state"] == "Applied"
        assert [item["version"] for item in history(target)] == [3, 2, 1]
        assert call("canon.entityRead", **target, version=2)["data"] == "Second."
        assert call("canon.entityRead", **target, version=3)["data"] == "First."
        context = call("story.chapterContext", **scope, id=later["id"], version=1, byteBudget=8192)[
            "data"
        ]
        prior = next(item for item in context["components"] if item["reason"] == "prior_canon")
        assert prior["authority"] == "applied_canon" and prior["source_version"] == 3
        assert prior["content"]["excerpt"] == "First."

        pilot = create("character", "Pilot", None)
        secret = create("story_fact", "Hidden tide gate", None)
        known = create("story_fact", "Falling tide", None, {"known_by": [pilot["id"]]})
        clue = create(
            "foreshadowing",
            "The worn key",
            None,
            {"planted": [chapter["id"]], "payoff": [later["id"]]},
        )
        assert [str(item) for item in clue["references"]["payoff"]] == [later["id"]]
        seen_from_pilot = create(
            "chapter",
            "Pilot watches",
            3,
            {"viewpoint": [pilot["id"]], "facts": [secret["id"], known["id"]]},
        )
        projected = call(
            "story.chapterContext", **scope, id=seen_from_pilot["id"], version=1, byteBudget=8192
        )["data"]
        assert [
            part["source_id"]
            for part in projected["components"]
            if part["reason"] == "chapter_fact"
        ] == [known["id"]]
        assert "Hidden tide gate" not in str(projected) and "The worn key" not in str(projected)
        base_fact = propose({**scope, "id": secret["id"]}, 0, None)
        approve(base_fact)
        assert decision(base_fact, "apply")["data"]["state"] == "Applied"
        assert call(
            "story.save",
            **scope,
            id=secret["id"],
            expected=1,
            commandId=str(uuid4()),
            draft={
                "kind": "story_fact",
                "title": "Hidden tide gate",
                "notes": "Fixture",
                "order": None,
                "references": {"known_by": [pilot["id"]]},
            },
        )["ok"]
        after_draft = call(
            "story.chapterContext", **scope, id=seen_from_pilot["id"], version=1, byteBudget=8192
        )["data"]
        assert "Hidden tide gate" not in str(after_draft)
        assert secret["id"] not in str(after_draft)
        applied_fact = propose({**scope, "id": known["id"]}, 0, None)
        approve(applied_fact)
        assert decision(applied_fact, "apply")["data"]["state"] == "Applied"
        assert call(
            "story.save",
            **scope,
            id=known["id"],
            expected=1,
            commandId=str(uuid4()),
            draft={
                "kind": "story_fact",
                "title": "Rising tide",
                "notes": "Unapproved change",
                "order": None,
                "references": {"known_by": [pilot["id"]]},
            },
        )["ok"]
        difference = call(
            "story.chapterContext", **scope, id=seen_from_pilot["id"], version=1, byteBudget=8192
        )["data"]
        assert difference["manifest"]["conflicts"] == [
            {
                "kind": "version_conflict",
                "entity_id": known["id"],
                "canon_version": 1,
                "draft_version": 2,
            }
        ]
        assert "Falling tide" in str(difference) and "Rising tide" not in str(difference)

        class Provider:
            name = "fixture"
            model = "context-versions"

            def generate(self, request):
                payload = loads(request.input_text)
                assert (
                    secret["id"] not in request.input_text
                    and "Rising tide" not in request.input_text
                )
                assert payload["version_conflicts"] == [
                    {"source": 1, "canon_version": 1, "draft_version": 2}
                ]
                assert payload["sources"][1]["entity_id"] == known["id"]
                if "brief" in payload:
                    assert payload["viewpoint_only"] is True
                    return ProviderOutput('{"text":"The pilot watches the tide."}', 10, 10)
                return ProviderOutput(
                    dumps(
                        {
                            "findings": [
                                {
                                    "detail": "Compare the tide",
                                    "manuscript_quote": "The tide rose",
                                    "source": 1,
                                    "source_quote": "Falling tide",
                                    "category": "version_conflict",
                                },
                                {
                                    "detail": "Not a versioned source",
                                    "manuscript_quote": "The tide rose",
                                    "source": 0,
                                    "source_quote": pilot["id"],
                                    "category": "version_conflict",
                                },
                            ]
                        }
                    ),
                    10,
                    10,
                )

        gateway = ModelGateway(Provider())
        assert (
            draft_chapter(gateway, difference, "Write the pilot's view")["text"]
            == "The pilot watches the tide."
        )
        review = check_chapter(gateway, "The tide rose.", 1, difference)
        findings = review["findings"]
        assert isinstance(findings, list)
        assert [finding["category"] for finding in findings] == [
            "version_conflict",
            "author_decision",
        ]

        fork = call(
            "branch.create",
            projectId=scope["projectId"],
            name="Alternate",
            expected=1,
            commandId=str(uuid4()),
        )["data"]
        outside = {**target, "branchId": str(fork["branch_id"])}
        assert call("canon.entityRead", **outside, version=1)["error"] == "NOT_FOUND"
        assert (
            call(
                "proposal.createEntity",
                **outside,
                base=0,
                version=1,
                revision=1,
                commandId=str(uuid4()),
            )["error"]
            == "NOT_FOUND"
        )
        root = profile.root / "authors" / str(profile.author)
        with closing(sqlite3.connect(root / DATABASE)) as db:
            assert db.execute("SELECT COUNT(*) FROM protected_revisions").fetchone() == (0,)
            assert db.execute(
                "SELECT COUNT(*) FROM project_outbox WHERE event_type='canon.entity.applied'"
            ).fetchone() == (6,)
        assert call("backup.create")["ok"]
    finally:
        sessions.close()
