from base64 import b64encode
from contextlib import closing
from json import dumps, loads
from pathlib import Path
from sqlite3 import connect
from time import monotonic, sleep
from typing import Any
from uuid import uuid4

import pytest

from novelos_api import preview_jobs
from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.model_gateway import GenerationRequest, ProviderOutput
from novelos_api.ollama_provider import OllamaProvider
from novelos_api.project_domain.recovery import DATABASE, backup, restore
from novelos_api.workspace_selection import generation_path


def test_story_kind_pagination(tmp_path: Path) -> None:
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    token, _ = sessions.issue("main", None)

    def rpc(op: str, **fields: object) -> dict[str, Any]:
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": token,
                "request": {"op": op, **fields},
            },
            None,
        )

    project = rpc("project.create", name="Timeline", commandId=str(uuid4()))["data"]
    scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
    fork = rpc(
        "branch.create",
        projectId=scope["projectId"],
        expected=1,
        name="Alternate",
        commandId=str(uuid4()),
    )["data"]
    other_scope = {**scope, "branchId": str(fork["branch_id"])}

    def save(
        kind: str, order: int | None, index: int, identifier: str | None = None
    ) -> dict[str, Any]:
        return rpc(
            "story.save",
            **scope,
            commandId=str(uuid4()),
            id=identifier,
            expected=int(identifier is not None),
            draft={
                "kind": kind,
                "title": f"Entry {index}",
                "notes": "",
                "order": order,
                "references": {},
            },
        )["data"]

    entries = []
    for index in range(23):
        entries.append(save("narrative_event", 100 if index < 22 else 0, index))
        save("character", None, index)
    expected = sorted(entries, key=lambda row: (row["order"], row["id"]))
    first = rpc("story.listKind", **scope, kind="narrative_event", after=None)["data"]
    assert first["items"] == expected[:20]
    anchor = first["items"][-1]
    assert first["next"] == f"{anchor['id']}:1"
    save("narrative_event", 1, 99, anchor["id"])
    second = rpc("story.listKind", **scope, kind="narrative_event", after=first["next"])["data"]
    assert second == {"items": expected[20:], "next": None}
    refreshed = rpc("story.listKind", **scope, kind="narrative_event", after=None)["data"]
    assert refreshed["items"][1]["id"] == anchor["id"]
    assert refreshed["items"][1]["version"] == 2
    assert rpc("story.listKind", **other_scope, kind="narrative_event", after=None)["data"] == {
        "items": [],
        "next": None,
    }
    assert (
        rpc("story.listKind", **other_scope, kind="narrative_event", after=first["next"])["error"]
        == "NOT_FOUND"
    )
    assert (
        rpc("story.listKind", **scope, kind="character", after=first["next"])["error"]
        == "INVALID_REQUEST"
    )
    assert (
        rpc("story.listKind", **scope, kind="narrative_event", after=f"{anchor['id']}:999")["error"]
        == "NOT_FOUND"
    )
    assert (
        rpc("story.listKind", **scope, kind="narrative_event", after=f"{anchor['id']}:01")["error"]
        == "INVALID_REQUEST"
    )


def test_story_draft_scope_versions_and_restore(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)
    other, _ = sessions.issue("other", None)
    generation = None

    def rpc(
        op: str, *, readonly: Any = False, other_window: Any = False, **fields: Any
    ) -> dict[str, Any]:
        result: dict[str, Any] = loads(
            dumps(
                _request(
                    sessions,
                    {
                        "op": "workspace",
                        "window": "other" if other_window else ("viewer" if readonly else "main"),
                        "credential": other if other_window else (viewer if readonly else token),
                        "request": {"op": op, **fields},
                    },
                    generation,
                ),
                default=str,
            )
        )
        return result

    def project(name: str) -> dict[str, str]:
        item = rpc("project.create", name=name, commandId=str(uuid4()))["data"]
        return {"projectId": item["project_id"], "branchId": item["branch_id"]}

    def save(
        scope: dict[str, str],
        kind: str,
        title: str,
        *,
        notes: str = "",
        order: int | None = None,
        **references: list[str],
    ) -> dict[str, Any]:
        return rpc(
            "story.save",
            **scope,
            commandId=str(uuid4()),
            id=None,
            expected=0,
            draft={
                "kind": kind,
                "title": title,
                "notes": notes,
                "order": order,
                "references": references,
            },
        )

    try:
        scope, foreign = project("Harbor"), project("Elsewhere")
        first = save(scope, "character", "Navigator")["data"]
        second = save(scope, "character", "Pilot")["data"]
        outsider = save(foreign, "character", "Visitor")["data"]
        assert rpc("story.head", **scope, id=first["id"])["data"] == first
        assert rpc("story.head", **scope, id=outsider["id"])["error"] == "NOT_FOUND"
        place = save(scope, "world_entity", "Harbor")["data"]
        assert (
            save(
                scope,
                "character_relationship",
                "Colleagues",
                characters=[first["id"], outsider["id"]],
            )["error"]
            == "NOT_FOUND"
        )
        assert (
            save(
                scope, "character_relationship", "Colleagues", characters=[first["id"], place["id"]]
            )["error"]
            == "INVALID_REQUEST"
        )
        relation = save(
            scope, "character_relationship", "Colleagues", characters=[first["id"], second["id"]]
        )["data"]
        assert relation["version"] == 1
        incoming = rpc("story.connections", **scope, id=first["id"], after=None, readonly=True)[
            "data"
        ]
        assert incoming["outgoing"] == []
        assert incoming["incoming"] == [
            {
                "id": relation["id"],
                "version": 1,
                "title": "Colleagues",
                "kind": "character_relationship",
                "role": "characters",
            }
        ]
        assert (
            rpc("story.connections", **foreign, id=first["id"], after=None)["error"] == "NOT_FOUND"
        )
        write = {
            **scope,
            "id": first["id"],
            "commandId": str(uuid4()),
            "expected": 1,
            "draft": {
                "kind": "character",
                "title": "Senior Navigator",
                "notes": "",
                "order": None,
                "references": {},
            },
        }
        assert rpc("story.save", readonly=True, **write)["error"] == "FORBIDDEN"
        saved = rpc("story.save", **write)["data"]
        assert saved["version"] == 2 and rpc("story.save", **write)["data"] == saved
        outgoing = rpc("story.connections", **scope, id=relation["id"], after=None)["data"][
            "outgoing"
        ]
        assert [(edge["id"], edge["version"], edge["title"]) for edge in outgoing] == [
            (first["id"], 2, "Senior Navigator"),
            (second["id"], 1, "Pilot"),
        ]
        event = save(
            scope,
            "narrative_event",
            "Mooring",
            order=0,
            location=[place["id"]],
            participants=[second["id"]],
        )["data"]
        linked = save(scope, "chapter", "Unloading", order=0, events=[event["id"]])["data"]
        graph_context = rpc(
            "story.chapterContext", **scope, id=linked["id"], version=1, byteBudget=8192
        )["data"]["components"]
        assert [(entry["source_id"], entry["reason"]) for entry in graph_context] == [
            (linked["id"], "target_chapter"),
            (event["id"], "chapter_event"),
            (place["id"], "event_location"),
            (second["id"], "event_participant"),
        ]
        assert rpc("story.save", **{**write, "commandId": str(uuid4())})["error"] == "CONFLICT"
        assert rpc("story.read", **scope, id=first["id"], version=1)["data"] == first
        assert rpc("story.read", **foreign, id=first["id"], version=1)["error"] == "NOT_FOUND"
        arc = save(scope, "story_arc", "Return", notes="港" * 400, characters=[first["id"]])["data"]
        chapter = save(scope, "chapter", "Departure", order=1, arc=[arc["id"]])["data"]
        manuscript = {"id": chapter["id"], "version": 1}
        assert rpc("story.manuscriptRead", **scope, **manuscript, revision=None)["data"] == {
            "revision": 0,
            "content": "",
        }
        write_prose = {**manuscript, "expected": 0, "content": "雾港开航。"}
        assert (
            rpc("story.manuscriptSave", readonly=True, **scope, **write_prose)["error"]
            == "FORBIDDEN"
        )
        first_prose = rpc("story.manuscriptSave", **scope, **write_prose)["data"]
        assert first_prose == {"revision": 1, "content": "雾港开航。"}
        assert rpc("story.manuscriptSave", **scope, **write_prose)["data"] == first_prose
        assert (
            rpc("story.manuscriptSave", **scope, **{**write_prose, "content": "旧基线"})["error"]
            == "CONFLICT"
        )
        second_prose = rpc(
            "story.manuscriptSave",
            **scope,
            **{**write_prose, "expected": 1, "content": "潮水转向。"},
        )["data"]
        assert second_prose["revision"] == 2
        assert rpc("story.manuscriptRead", **scope, **manuscript, revision=1)["data"] == first_prose
        assert (
            rpc("story.manuscriptRead", **foreign, **manuscript, revision=None)["error"]
            == "NOT_FOUND"
        )
        context = {"id": chapter["id"], "version": 1, "byteBudget": 4096}
        package = rpc("story.chapterContext", **scope, **context)["data"]
        assert [item["source_id"] for item in package["components"]] == [
            chapter["id"],
            arc["id"],
            first["id"],
        ]
        assert [item["source_version"] for item in package["components"]] == [1, 1, 2]
        assert all(item["authority"] == "branch_draft" for item in package["components"])
        assert package == rpc("story.chapterContext", **scope, **context)["data"]
        smaller = rpc("story.chapterContext", **scope, **{**context, "byteBudget": 1024})["data"]
        assert smaller["manifest"]["bytes_used"] <= 1024
        assert smaller["manifest"]["bytes_used"] == len(
            dumps(smaller["components"], ensure_ascii=False, separators=(",", ":")).encode()
        )
        assert [item["source_id"] for item in smaller["manifest"]["omitted"]] == [arc["id"]]
        assert (
            rpc("story.chapterContext", **scope, **{**context, "version": 2})["error"] == "CONFLICT"
        )
        assert rpc("story.chapterContext", **foreign, **context)["error"] == "NOT_FOUND"
        writer = {"id": chapter["id"], "version": 1}
        monkeypatch.delenv("NOVELOS_LOCAL_OLLAMA_MODEL", raising=False)
        assert (
            rpc("story.writerStart", **scope, **writer, brief="Write a departure")["error"]
            == "MODEL_UNAVAILABLE"
        )
        monkeypatch.setenv("NOVELOS_LOCAL_OLLAMA_MODEL", "fixture:latest")

        def generate(_: OllamaProvider, request: GenerationRequest) -> ProviderOutput:
            submitted = loads(request.input_text)
            assert request.schema["type"] == "object"
            assert submitted["brief"] == "Write a departure"
            assert [item["source_id"] for item in submitted["sources"]] == [
                chapter["id"],
                arc["id"],
                first["id"],
            ]
            return ProviderOutput('{"text":"The tide turned before dawn."}', 201, 12)

        monkeypatch.setattr(OllamaProvider, "generate", generate)
        assert (
            rpc("story.writerStart", readonly=True, **scope, **writer, brief="Write a departure")[
                "error"
            ]
            == "FORBIDDEN"
        )
        job = rpc("story.writerStart", **scope, **writer, brief="Write a departure")["data"]
        assert rpc("runtime.previewRuns", **foreign)["data"] == []
        assert rpc("runtime.previewRuns", readonly=True, **scope)["data"] == []
        assert rpc("runtime.previewRuns", **{**scope, "branchId": foreign["branchId"]}) == {
            "ok": False,
            "error": "NOT_FOUND",
        }
        (run,) = rpc("runtime.previewRuns", **scope)["data"]
        assert run["id"] == job["jobId"]
        assert run["kind"] == "writer"
        assert run["status"] in {"running", "succeeded"}
        assert "preview" not in run
        status = {**writer, "jobId": job["jobId"]}
        assert rpc("story.writerPoll", **foreign, **status)["error"] == "NOT_FOUND"
        deadline = monotonic() + 5
        while True:
            reply = rpc("story.writerPoll", **scope, **status)["data"]
            if reply["status"] == "ready":
                break
            assert monotonic() < deadline
            sleep(0.01)
        result = reply["preview"]
        assert result["text"] == "The tide turned before dawn."
        assert result["context"]["components"] == package["components"]
        assert result["trace"]["input_tokens"] == 201
        assert rpc("story.read", **scope, **writer)["data"] == chapter
        adoption = {
            **writer,
            "expected": 2,
            "content": result["text"] + " Edited.",
            "writerJobId": job["jobId"],
        }
        assert (
            rpc("story.manuscriptSave", other_window=True, **scope, **adoption)["error"]
            == "NOT_FOUND"
        )
        assert rpc("story.manuscriptSave", **foreign, **adoption)["error"] == "NOT_FOUND"
        with monkeypatch.context() as expired:
            expired.setattr(preview_jobs, "monotonic", lambda: monotonic() + 181)
            assert rpc("story.manuscriptSave", **scope, **adoption)["error"] == "NOT_FOUND"
        live = generation_path(profile.root, profile.author, None)
        with closing(connect(live / DATABASE, autocommit=True)) as fault:
            fault.execute("""CREATE TRIGGER fail_writer_audit BEFORE INSERT ON storage_audit
                BEGIN SELECT RAISE(ABORT, 'synthetic audit write failure'); END""")
            try:
                assert (
                    rpc("story.manuscriptSave", **scope, **adoption)["error"]
                    == "STORAGE_UNAVAILABLE"
                )
                assert (
                    rpc("story.manuscriptRead", **scope, **manuscript, revision=None)["data"]
                    == second_prose
                )
            finally:
                fault.execute("DROP TRIGGER fail_writer_audit")
        adopted = rpc("story.manuscriptSave", **scope, **adoption)["data"]
        assert adopted["revision"] == 3
        assert adopted["provenance"]["trace"] == result["trace"]
        assert adopted["provenance"]["manifest"] == result["context"]["manifest"]
        assert adopted["provenance"]["edited"] is True
        assert rpc("story.manuscriptSave", **scope, **adoption)["data"] == adopted
        stale_job = rpc("story.writerStart", **scope, **writer, brief="Write a departure")["data"]
        changed = rpc(
            "story.save",
            **scope,
            id=first["id"],
            expected=2,
            commandId=str(uuid4()),
            draft=write["draft"],
        )["data"]
        assert changed["version"] == 3
        assert (
            rpc("story.manuscriptSave", **scope, **{**adoption, "expected": 3})["error"]
            == "NOT_FOUND"
        )
        assert (
            rpc("story.writerPoll", **scope, **writer, jobId=stale_job["jobId"])["error"]
            == "NOT_FOUND"
        )
        package = rpc("story.chapterContext", **scope, **context)["data"]
        fork = rpc(
            "branch.create",
            projectId=scope["projectId"],
            expected=1,
            name="Fork",
            commandId=str(uuid4()),
        )["data"]
        assert (
            rpc("story.list", **{**scope, "branchId": fork["branch_id"]}, after=None)["data"] == []
        )
        assert rpc("proposal.list", **scope)["data"] == []
        assert (
            rpc("story.chapterContext", **{**scope, "branchId": fork["branch_id"]}, **context)[
                "error"
            ]
            == "NOT_FOUND"
        )

        def approved(target: str, content: str) -> dict[str, str]:
            proposal = rpc(
                "proposal.create", **scope, target=target, content=content, commandId=str(uuid4())
            )["data"]
            detail = rpc("proposal.read", **scope, proposalId=proposal)["data"]
            args = {"proposalId": proposal, "digest": detail["proposal"]["digest"]}
            for action, expected in (
                ("submit", "Submitted"),
                ("review", "Reviewing"),
                ("approve", "Approved"),
            ):
                reply = rpc(
                    "proposal.decide",
                    **scope,
                    **args,
                    action=action,
                    note="Synthetic fixture",
                    commandId=str(uuid4()),
                )
                assert reply["data"]["state"] == expected
            return args

        memory = approved("memory", "Private notes are not chapter core.")
        assert rpc("memory.read", **scope, version=None)["data"] is None
        assert (
            rpc("proposal.apply", **scope, **memory, commandId=str(uuid4()))["data"]["state"]
            == "Applied"
        )
        canon_text = "Only the harbor pilot knows the eastern passage. " * 24
        canon = approved("canon", canon_text)
        memory_view = rpc("memory.read", **scope, version=1)["data"]
        assert memory_view["content"] == "Private notes are not chapter core."
        assert (
            rpc("memory.read", **{**scope, "branchId": fork["branch_id"]}, version=None)["data"]
            is None
        )
        with_memory = rpc("story.chapterContext", **scope, **context)["data"]["components"]
        assert [item for item in with_memory if item["authority"] != "applied_memory"] == package[
            "components"
        ]
        assert with_memory[-1]["source_id"] == memory["proposalId"]
        pending = rpc("story.writerStart", **scope, **writer, brief="Write a departure")["data"]
        assert (
            rpc("proposal.apply", **scope, **canon, commandId=str(uuid4()))["data"]["state"]
            == "Applied"
        )
        assert rpc("story.writerPoll", **scope, **writer, **pending)["error"] == "NOT_FOUND"
        package = rpc("story.chapterContext", readonly=True, **scope, **context)["data"]
        official, *drafts = package["components"]
        assert (official["source_id"], official["source_version"]) == (canon["proposalId"], 1)
        assert (official["layer"], official["authority"], official["content"]) == (
            "L1",
            "applied_canon",
            {"text": canon_text},
        )
        assert all(source["authority"] in ("branch_draft", "applied_memory") for source in drafts)
        assert (
            rpc("story.chapterContext", **scope, **{**context, "byteBudget": 1024})["error"]
            == "INVALID_REQUEST"
        )

        fork_scope = {**scope, "branchId": fork["branch_id"]}
        fork_chapter = save(fork_scope, "chapter", "Independent branch", order=1)["data"]
        fork_context = rpc(
            "story.chapterContext", **fork_scope, id=fork_chapter["id"], version=1, byteBudget=4096
        )["data"]
        assert [source["source_id"] for source in fork_context["components"]] == [
            fork_chapter["id"]
        ]
        earlier = save(scope, "chapter", "Before dawn", order=0, arc=[arc["id"]])["data"]
        later = save(scope, "chapter", "After dawn", order=2, arc=[arc["id"]])["data"]
        unrelated = save(scope, "chapter", "Another route", order=0)["data"]

        def save_body(item: dict[str, Any], body: str, expected: int = 0) -> dict[str, Any]:
            return rpc(
                "story.manuscriptSave",
                **scope,
                id=item["id"],
                version=item["version"],
                expected=expected,
                content=body,
            )["data"]

        original = "港" * 600 + "尾声"
        assert save_body(earlier, original)["revision"] == 1
        assert save_body(later, "An unrevealed event")["revision"] == 1
        assert save_body(unrelated, "Unrelated draft")["revision"] == 1
        tight = rpc("story.chapterContext", **scope, **context)["data"]
        assert [
            item["source_id"]
            for item in tight["manifest"]["omitted"]
            if item["reason"] == "prior_manuscript"
        ] == [earlier["id"]]
        context = {**context, "byteBudget": 8192}
        with_history = rpc("story.chapterContext", **scope, **context)["data"]
        historical = [item for item in with_history["components"] if item["layer"] == "L4"]
        assert len(historical) == 1
        item = historical[0]
        assert (item["source_id"], item["chapter_version"], item["source_version"]) == (
            earlier["id"],
            1,
            1,
        )
        assert item["authority"] == "branch_draft"
        excerpt = item["content"]["excerpt"]
        assert item["content"]["truncated"] and len(excerpt.encode()) <= 1600
        assert original.endswith(excerpt) and "�" not in excerpt

        def generate_with_history(_: OllamaProvider, request: GenerationRequest) -> ProviderOutput:
            submitted = loads(request.input_text)["sources"]
            assert [entry for entry in submitted if entry["layer"] == "L4"] == historical
            return ProviderOutput('{"text":"A continuation from the harbor."}')

        monkeypatch.setattr(OllamaProvider, "generate", generate_with_history)
        receipt = rpc("story.writerStart", **scope, **writer, brief="Continue the scene")["data"]
        deadline = monotonic() + 5
        while True:
            preview = rpc("story.writerPoll", **scope, **writer, **receipt)["data"]
            if preview["status"] == "ready":
                break
            assert monotonic() < deadline
            sleep(0.01)
        assert save_body(earlier, "Revised ending", 1)["revision"] == 2
        assert (
            rpc(
                "story.manuscriptSave",
                **scope,
                **writer,
                expected=3,
                content=preview["preview"]["text"],
                writerJobId=receipt["jobId"],
            )["error"]
            == "NOT_FOUND"
        )
        package = rpc("story.chapterContext", **scope, **context)["data"]
        assert (
            package["manifest"]["version_fingerprint"]
            != with_history["manifest"]["version_fingerprint"]
        )
        revised = next(
            item for item in package["components"] if item["reason"] == "prior_manuscript"
        )
        assert revised["source_version"] == 2
        assert revised["content"]["excerpt"] == "Revised ending"
        repository = tmp_path / "repo"
        repository.mkdir()
        generation = uuid4()
        candidate = generation_path(profile.root, profile.author, generation)
        candidate.parent.mkdir()
        restore(repository, backup(live, repository).id, candidate)
        assert rpc("story.read", **scope, id=relation["id"], version=1)["data"] == relation
        assert len(rpc("story.list", **scope, after=None)["data"]) == 11
        restored_event = rpc("story.connections", **scope, id=event["id"], after=None)["data"]
        assert {edge["id"] for edge in restored_event["incoming"]} == {linked["id"]}
        assert rpc("story.chapterContext", **scope, **context)["data"] == package
        assert rpc("story.manuscriptRead", **scope, **manuscript, revision=None)["data"] == adopted
        assert rpc("story.manuscriptRead", **scope, **manuscript, revision=3)["data"] == adopted
        chapter_update = {
            key: chapter[key] for key in ("kind", "title", "notes", "order", "references")
        }
        assert (
            rpc(
                "story.save",
                **scope,
                id=chapter["id"],
                expected=1,
                commandId=str(uuid4()),
                draft=chapter_update | {"title": "Departure revised"},
            )["data"]["version"]
            == 2
        )
        assert rpc("story.manuscriptRead", **scope, **manuscript, revision=1)["data"] == first_prose
        assert (
            rpc("story.manuscriptRead", **scope, **manuscript, revision=None)["error"] == "CONFLICT"
        )
        assert (
            rpc("story.manuscriptRead", **fork_scope, **manuscript, revision=1)["error"]
            == "NOT_FOUND"
        )

        photo = str(uuid4())
        encoded = b64encode(b"\x89PNG\r\n\x1a\nfixture").decode()
        upload = {"commandId": photo, "base64": encoded, "name": "harbor.png"}
        assert (
            rpc("asset.import", **scope, **(upload | {"name": "folder/harbor.png"}))["error"]
            == "INVALID_REQUEST"
        )
        assert rpc("asset.import", **scope, **upload)["ok"]
        assert rpc("asset.import", **scope, **upload)["ok"]
        assert (
            rpc("asset.import", **scope, **(upload | {"name": "other.png"}))["error"] == "CONFLICT"
        )
        assert rpc("asset.list", **scope)["data"][0]["name"] == "harbor.png"
        assert (
            save(fork_scope, "world_entity", "Foreign attachment", media=[photo])["error"]
            == "NOT_FOUND"
        )
        assert (
            save(scope, "world_entity", "Not a media object", media=[place["id"]])["error"]
            == "NOT_FOUND"
        )
        assert (
            save(scope, "world_entity", "Duplicate links", media=[photo, photo])["error"]
            == "INVALID_REQUEST"
        )
        linked = save(scope, "chapter", "Illustrated chapter", order=50, media=[photo])["data"]
        assert linked["references"] == {"media": [photo]}
        filtered = rpc(
            "story.chapterContext", **scope, id=linked["id"], version=1, byteBudget=8192
        )["data"]
        assert photo not in dumps(filtered)
        revised = rpc(
            "story.save",
            **scope,
            id=linked["id"],
            expected=1,
            commandId=str(uuid4()),
            draft={
                "kind": "chapter",
                "title": linked["title"],
                "notes": "",
                "order": 50,
                "references": {},
            },
        )["data"]
        assert revised["references"] == {} and revised["version"] == 2
        assert rpc("story.read", **scope, id=linked["id"], version=1)["data"] == linked
        assert rpc("asset.read", **scope, assetId=photo, version=1)["data"]["base64"] == encoded
    finally:
        sessions.close()
