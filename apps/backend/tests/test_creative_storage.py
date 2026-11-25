from json import dumps, loads
from pathlib import Path
from threading import Event
from time import monotonic, sleep
from typing import Any
from uuid import uuid4

import pytest

from novelos_api import desktop_identity, desktop_workspace
from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.model_gateway import GenerationRequest, ModelGateway, ProviderOutput
from novelos_api.ollama_provider import OllamaProvider
from novelos_api.project_domain.recovery import backup, restore
from novelos_api.workspace_selection import generation_path


def test_blueprint_commands_restart_scope_and_recovery(tmp_path: Path, monkeypatch) -> None:
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    token, _ = sessions.issue("main", None)
    generation = None

    def rpc(op: str, *, mutation: bool = False, **values: object) -> dict[str, Any]:
        if mutation:
            values.setdefault("commandId", str(uuid4()))
        response = _request(
            sessions,
            {
                "op": "workspace",
                "window": "main",
                "credential": token,
                "request": {"op": op, **values},
            },
            generation,
        )
        result: dict[str, Any] = loads(dumps(response, default=str))
        return result

    project = rpc("project.create", mutation=True, name="Harbor")["data"]
    other = rpc("project.create", mutation=True, name="Other")["data"]
    scope = {"projectId": project["project_id"], "branchId": project["branch_id"]}
    other_scope = {"projectId": other["project_id"], "branchId": other["branch_id"]}
    source = "雾港。禁止魔法。"
    create = {**scope, "sourceText": source, "commandId": str(uuid4())}
    made = rpc("blueprint.create", **create)
    assert made["ok"], made
    assert rpc("blueprint.create", **create) == made
    assert rpc("blueprint.create", **{**create, **other_scope})["error"] == "CONFLICT"
    target = {**scope, "blueprintId": made["data"]["id"]}
    assert rpc("blueprint.read", **{**target, **other_scope})["error"] == "NOT_FOUND"
    fork = rpc(
        "branch.create", mutation=True, projectId=scope["projectId"], expected=1, name="Fork"
    )["data"]
    assert (
        rpc("blueprint.read", **{**target, "branchId": fork["branch_id"]})["error"] == "NOT_FOUND"
    )
    analyzed = rpc(
        "blueprint.analyze",
        mutation=True,
        **target,
        expected=1,
        intents=[
            {
                "content": "走私悬疑",
                "classification": "INFERRED",
                "source_text": "雾港。",
                "confidence": 0.5,
            },
            {
                "content": "禁止魔法。",
                "classification": "CONSTRAINT",
                "source_text": "禁止魔法。",
                "confidence": 1,
            },
        ],
    )["data"]
    proposed = rpc(
        "blueprint.propose",
        mutation=True,
        **target,
        expected=2,
        directions=[
            {
                "title": title,
                "premise": "Harbor premise",
                "potential": "Tension",
                "risks": ["Pacing"],
                "questions": [],
                "intent_ids": [analyzed["intents"][0]["id"]],
            }
            for title in ("First", "Second")
        ],
    )["data"]
    confirm = {**target, "selected": [proposed["directions"][0]["id"]], "text": "作者确认方向"}
    assert (
        rpc("blueprint.confirm", mutation=True, **confirm, expected=2, confirmed=True)["error"]
        == "CONFLICT"
    )
    assert (
        rpc("blueprint.confirm", mutation=True, **confirm, expected=3, confirmed=False)["error"]
        == "INVALID_REQUEST"
    )
    final = rpc("blueprint.confirm", mutation=True, **confirm, expected=3, confirmed=True)["data"]
    assert final["status"] == "CONFIRMED" and final["version"] == 4
    assert (
        len(final["anchors"]) == 2 and final["intents"][0]["input"]["classification"] == "INFERRED"
    )
    second = rpc("blueprint.create", mutation=True, **scope, sourceText=source)["data"]
    other = rpc("blueprint.create", mutation=True, **other_scope, sourceText=source)["data"]
    writer_sources = []

    class Provider:
        name = "fixture"
        model = "blueprint"

        def generate(self, request):
            sources = loads(request.input_text)["sources"]
            if "findings" in request.schema["properties"]:
                assert not any(item["authority"] == "author_plan" for item in sources)
                return ProviderOutput('{"findings":[]}', 20, 10)
            writer_sources.extend(sources)
            return ProviderOutput('{"text":"Harbor."}', 20, 10)

    monkeypatch.setattr(desktop_identity, "_configured_gateway", lambda: ModelGateway(Provider()))
    monkeypatch.setattr(desktop_workspace, "_configured_gateway", lambda: ModelGateway(Provider()))
    chapter = rpc(
        "story.save",
        mutation=True,
        **scope,
        id=None,
        expected=0,
        draft={
            "kind": "chapter",
            "title": "Harbor",
            "notes": "",
            "order": 1,
            "references": {},
        },
    )["data"]
    workflow = {
        **scope,
        "id": chapter["id"],
        "version": 1,
        "brief": "Write",
        "tokens": 32000,
        "seconds": 20,
    }
    ref = {"id": final["id"], "version": 4}
    assert (
        rpc("workflow.start", mutation=True, **workflow, blueprint={**ref, "version": 3})["error"]
        == "CONFLICT"
    )
    assert (
        rpc(
            "workflow.start", mutation=True, **workflow, blueprint={"id": other["id"], "version": 1}
        )["error"]
        == "NOT_FOUND"
    )
    run_id = rpc("workflow.start", mutation=True, **workflow, blueprint=ref)["data"]["id"]
    until = monotonic() + 4
    while monotonic() < until:
        run = rpc("workflow.read", **scope, runId=run_id)["data"]
        if run["state"] in ("Reviewing", "Failed"):
            break
        sleep(0.02)
    assert run["state"] == "Reviewing", run
    assert run["request"]["blueprint"] == ref
    [used] = [item for item in writer_sources if item["authority"] == "author_plan"]
    assert used["source_id"] == ref["id"] and used["source_version"] == 4
    assert used["content"]["text"] == final["confirmed_text"]
    writer_target = {**scope, "id": chapter["id"], "version": 1}
    job = rpc("story.writerStart", **writer_target, brief="Write", blueprint=ref)["data"]
    assert rpc("story.writerPoll", **writer_target, **job)["error"] == "NOT_FOUND"
    until = monotonic() + 4
    while monotonic() < until:
        result = rpc("story.writerPoll", **writer_target, **job, blueprint=ref)["data"]
        if result["status"] == "ready":
            break
        sleep(0.02)
    assert result["status"] == "ready"
    assert result["preview"]["context"]["components"][-1] == used
    save = {**writer_target, "content": "Harbor.", "expected": 0}
    assert rpc("story.manuscriptSave", **save, blueprint=ref)["error"] == "INVALID_REQUEST"
    assert rpc("story.manuscriptSave", **save, writerJobId=job["jobId"])["error"] == "NOT_FOUND"
    stored = rpc("story.manuscriptSave", **save, writerJobId=job["jobId"], blueprint=ref)["data"]
    assert stored["revision"] == 1
    assert stored["provenance"]["sources"][-1] == {
        key: value for key, value in used.items() if key != "content"
    }
    replace = {
        **target,
        "commandId": str(uuid4()),
        "expected": 4,
        "confirmed": True,
        "replacementId": second["id"],
        "replacementVersion": 1,
    }
    assert rpc("blueprint.supersede", **replace)["error"] == "INVALID_REQUEST"
    assert (
        rpc("blueprint.supersede", **{**replace, "replacementId": other["id"]})["error"]
        == "NOT_FOUND"
    )
    second_target = {**scope, "blueprintId": second["id"]}
    reviewed = rpc(
        "blueprint.analyze",
        mutation=True,
        **second_target,
        expected=1,
        intents=[item["input"] for item in analyzed["intents"]],
    )["data"]
    choices = rpc(
        "blueprint.propose",
        mutation=True,
        **second_target,
        expected=2,
        directions=[
            {**item["input"], "intent_ids": [reviewed["intents"][0]["id"]]}
            for item in proposed["directions"]
        ],
    )["data"]
    successor = rpc(
        "blueprint.confirm",
        mutation=True,
        **second_target,
        expected=3,
        confirmed=True,
        selected=[choices["directions"][0]["id"]],
        text="替代蓝图正文",
    )["data"]
    assert rpc("blueprint.supersede", **replace)["error"] == "CONFLICT"
    replace["replacementVersion"] = successor["version"]
    assert (
        rpc("blueprint.supersede", **{**replace, "confirmed": False})["error"] == "INVALID_REQUEST"
    )
    assert (
        rpc("blueprint.supersede", **{**replace, "replacementId": target["blueprintId"]})["error"]
        == "INVALID_REQUEST"
    )
    superseded = rpc("blueprint.supersede", **replace)["data"]
    assert superseded["status"] == "SUPERSEDED" and superseded["version"] == 5
    assert superseded["replacement"] == {"id": successor["id"], "version": successor["version"]}
    assert superseded["anchors"] == final["anchors"]
    assert rpc("story.writerPoll", **writer_target, **job, blueprint=ref)["error"] == "CONFLICT"
    assert (
        rpc("workflow.control", mutation=True, **scope, runId=run_id, action="accept")["error"]
        == "WORKFLOW_SOURCE_CHANGED"
    )
    assert rpc("blueprint.supersede", **replace)["data"] == superseded
    assert rpc("blueprint.read", **second_target)["data"] == successor
    archive = {**target, "commandId": str(uuid4()), "expected": 5, "confirmed": True}
    assert rpc("blueprint.archive", **{**archive, "confirmed": False})["error"] == "INVALID_REQUEST"
    assert rpc("blueprint.archive", **{**archive, "expected": 3})["error"] == "CONFLICT"
    assert (
        rpc("blueprint.archive", **{**archive, "branchId": fork["branch_id"]})["error"]
        == "NOT_FOUND"
    )
    assert rpc("blueprint.archive", **{**archive, **other_scope})["error"] == "NOT_FOUND"
    archived = rpc("blueprint.archive", **archive)["data"]
    assert archived["status"] == "ARCHIVED" and archived["version"] == 6
    assert archived["replacement"] == superseded["replacement"]
    assert archived["confirmed_text"] == final["confirmed_text"]
    assert archived["anchors"] == final["anchors"]
    assert rpc("blueprint.archive", **archive)["data"] == archived
    assert rpc("blueprint.readRevision", **target, version=1)["data"] == made["data"]
    assert rpc("blueprint.readRevision", **target, version=4)["data"] == final
    assert rpc("blueprint.readRevision", **target, version=7)["error"] == "NOT_FOUND"
    assert rpc("blueprint.readRevision", **target, version=0)["error"] == "INVALID_REQUEST"
    assert (
        rpc("blueprint.readRevision", **(target | {"branchId": fork["branch_id"]}), version=1)[
            "error"
        ]
        == "NOT_FOUND"
    )
    assert (
        rpc("blueprint.readRevision", **(target | other_scope), version=1)["error"] == "NOT_FOUND"
    )
    assert rpc(
        "project.archive", mutation=True, projectId=scope["projectId"], expected=1, confirmed=True
    )["ok"]
    assert (
        rpc("blueprint.create", mutation=True, **scope, sourceText=source)["error"] == "FORBIDDEN"
    )
    sessions.close()
    sessions = DesktopSessions(Profile(profile.root))
    token, _ = sessions.issue("main", None)
    assert rpc("blueprint.read", **target)["data"] == archived
    assert rpc("blueprint.readRevision", **target, version=4)["data"] == final
    assert rpc("blueprint.list", **scope)["data"][0]["status"] == "ARCHIVED"
    assert rpc("proposal.list", **scope)["data"] == []
    repository = tmp_path / "vault"
    repository.mkdir()
    live = profile.root / "authors" / str(profile.author)
    generation = uuid4()
    destination = generation_path(profile.root, profile.author, generation)
    destination.parent.mkdir()
    restore(repository, backup(live, repository).id, destination)
    assert rpc("blueprint.read", **target)["data"] == archived
    sessions.close()


def test_desktop_model_preview_is_scoped_and_does_not_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    token, _ = sessions.issue("main", None)
    second, _ = sessions.issue("second", None)
    readonly, _ = sessions.issue("readonly", None, can_write=False)
    release = Event()

    def rpc(
        op: str, window: str = "main", credential: str | None = None, /, **request: object
    ) -> dict[str, Any]:
        result: dict[str, Any] = _request(
            sessions,
            {
                "op": "workspace",
                "window": window,
                "credential": credential or token,
                "request": {"op": op, **request},
            },
        )
        return result

    def generated(_: OllamaProvider, request: GenerationRequest) -> ProviderOutput:
        assert request.input_text == "An isolated port."
        assert release.wait(5)
        return ProviderOutput(
            '{"intents":[{"content":"An isolated port.","classification":"EXPLICIT","source_text":"An isolated port.","confidence":1}]}'
        )

    monkeypatch.setenv("NOVELOS_LOCAL_OLLAMA_MODEL", "fixture:latest")
    monkeypatch.setattr(OllamaProvider, "generate", generated)
    try:
        project = rpc("project.create", commandId=str(uuid4()), name="Harbor")["data"]
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
        draft = rpc(
            "blueprint.create", **scope, commandId=str(uuid4()), sourceText="An isolated port."
        )["data"]
        target = {**scope, "blueprintId": str(draft["id"])}
        preview = {**target, "expected": 1}
        assert (
            rpc("blueprint.previewStart", "readonly", readonly, **preview, kind="intents")["error"]
            == "FORBIDDEN"
        )
        job = rpc("blueprint.previewStart", **preview, kind="intents")["data"]["jobId"]
        poll = {**preview, "jobId": str(job)}
        assert rpc("blueprint.previewPoll", "second", second, **poll)["error"] == "NOT_FOUND"
        assert rpc("blueprint.previewPoll", **poll)["data"] == {"status": "running"}
        assert rpc("blueprint.list", **scope)["ok"]
        assert rpc("blueprint.previewStart", **preview, kind="intents")["error"] == "MODEL_BUSY"
        token, _ = sessions.issue("main", token)
        release.set()
        deadline = monotonic() + 5
        while monotonic() < deadline:
            result = rpc("blueprint.previewPoll", **poll)["data"]
            if result["status"] == "ready":
                break
            sleep(0.01)
        assert result["preview"]["items"][0]["classification"] == "EXPLICIT"
        assert rpc("blueprint.read", **target)["data"] == draft
        assert rpc("blueprint.previewPoll", **poll)["error"] == "NOT_FOUND"
        assert rpc(
            "workflow.restrictionsSave",
            **scope,
            level="branch",
            expected=0,
            denied=["intents", "directions"],
        )["ok"]
        tokens_before = rpc("budget.global.read")["data"]["usedToday"]
        reviewed = rpc(
            "blueprint.analyze",
            **target,
            expected=1,
            commandId=str(uuid4()),
            intents=[
                {
                    "content": "An isolated port.",
                    "classification": "EXPLICIT",
                    "source_text": "An isolated port.",
                    "confidence": 1,
                }
            ],
        )
        assert reviewed["ok"], reviewed
        for kind in ("intents", "directions"):
            current = {**preview, "expected": reviewed["data"]["version"]}
            restricted = rpc("blueprint.previewStart", **current, kind=kind)["data"]["jobId"]
            deadline = monotonic() + 5
            while monotonic() < deadline:
                blocked = rpc("blueprint.previewPoll", **current, jobId=str(restricted))
                if not blocked["ok"] or blocked["data"]["status"] != "running":
                    break
                sleep(0.01)
            assert blocked["error"] == "WORKFLOW_CAPABILITY_RESTRICTED"
        assert rpc("budget.global.read")["data"]["usedToday"] == tokens_before
    finally:
        release.set()
        sessions.close()
