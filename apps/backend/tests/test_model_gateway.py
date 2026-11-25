import json
import sqlite3
from collections.abc import Iterator
from dataclasses import dataclass, replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from time import monotonic, sleep
from typing import Any
from uuid import uuid4

import pytest

from novelos_api import desktop_identity
from novelos_api.creative_engine import Blueprint, Classification
from novelos_api.creative_suggestions import CreativeSuggestions
from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.model_gateway import (
    GenerationRequest,
    ModelError,
    ModelGateway,
    ProviderOutput,
)
from novelos_api.ollama_provider import OllamaProvider, installed_models


@pytest.fixture
def local_model() -> Iterator[tuple[int, list[object]]]:
    requests: list[object] = []

    class Handler(BaseHTTPRequestHandler):
        def reply(self, data: object) -> None:
            body = json.dumps(data).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            requests.append(self.path)
            self.reply(
                {
                    "models": [
                        {"name": "local:latest", "size": 123},
                        {"name": "review:latest", "size": 123},
                        {"name": "proxy:latest", "size": 123, "remote_host": "example"},
                    ]
                }
            )

        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append((self.path, body))
            fields = body["format"].get("properties", {})
            if "text" in fields:
                content = '{"text":"The harbor woke."}'
            elif "analysis" in fields:
                content = '{"summary":"Effects","analysis":"Supply changes.","source_quote":"Harbor","caveats":[]}'
            elif "items" in fields:
                rubric = json.loads(body["messages"][1]["content"])["rubric"]
                content = json.dumps(
                    {
                        "items": [
                            {
                                "dimension": key,
                                "judgment": "supported",
                                "rationale": "Grounded in the candidate",
                                "quote": "Supply changes.",
                            }
                            for key in rubric
                        ]
                    }
                )
            elif "findings" in fields:
                content = '{"findings":[]}'
            else:
                content = '{"example": 1}'
            self.reply(
                {
                    "model": body["model"],
                    "done": True,
                    "done_reason": "stop",
                    "message": {"role": "assistant", "content": content},
                    "prompt_eval_count": 17,
                    "eval_count": 4,
                }
            )

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield server.server_address[1], requests
        finally:
            server.shutdown()
            thread.join()


def test_local_protocol_token_trace_and_no_cloud_send(
    local_model: tuple[int, list[object]],
) -> None:
    port, requests = local_model
    request = GenerationRequest("Return JSON", "Synthetic port story", {"type": "object"}, 128)
    output, trace = ModelGateway(OllamaProvider("local:latest", port=port)).generate(request)
    assert json.loads(output) == {"example": 1}
    assert (trace.provider, trace.model, trace.input_tokens, trace.output_tokens) == (
        "ollama",
        "local:latest",
        17,
        4,
    )
    assert requests == [
        "/api/tags",
        (
            "/api/chat",
            {
                "model": "local:latest",
                "messages": [
                    {"role": "system", "content": "Return JSON"},
                    {"role": "user", "content": "Synthetic port story"},
                ],
                "format": {"type": "object"},
                "stream": False,
                "options": {"num_predict": 128},
            },
        ),
    ]
    with pytest.raises(ModelError, match="MODEL_LOCAL_NOT_INSTALLED"):
        ModelGateway(OllamaProvider("proxy:latest", port=port)).generate(request)
    assert len(requests) == 3 and requests[-1] == "/api/tags"
    with pytest.raises(ModelError, match="WORKFLOW_BUDGET"):
        ModelGateway(OllamaProvider("local:latest", port=port)).generate(
            replace(request, deadline=0)
        )
    assert len(requests) == 3


def test_existing_local_model_preference_is_preserved(tmp_path: Path) -> None:
    with sqlite3.connect(tmp_path / "desktop-identity.sqlite3") as db:
        db.execute(
            "CREATE TABLE local_model_preference (slot INTEGER PRIMARY KEY, version INTEGER, model TEXT)"
        )
        db.execute("INSERT INTO local_model_preference VALUES (1, 3, 'local:latest')")
    assert Profile(tmp_path.resolve()).local_model() == (3, "local:latest", None)


def test_desktop_selects_installed_local_models_for_writer_and_reviewer(
    tmp_path: Path,
    local_model,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    port, requests = local_model
    monkeypatch.delenv("NOVELOS_LOCAL_OLLAMA_MODEL", raising=False)
    monkeypatch.setattr(desktop_identity, "installed_models", lambda: installed_models(port=port))
    monkeypatch.setattr(
        desktop_identity, "OllamaProvider", lambda model: OllamaProvider(model, port=port)
    )
    profile = Profile(tmp_path.resolve())
    sessions = DesktopSessions(profile)
    author, _ = sessions.issue("author", None)
    viewer, _ = sessions.issue("viewer", None, can_write=False)

    def rpc(op, readonly=False, **fields):
        return _request(
            sessions,
            {
                "op": "workspace",
                "window": "viewer" if readonly else "author",
                "credential": viewer if readonly else author,
                "request": {"op": op, **fields},
            },
        )

    try:
        assert rpc("model.localGet")["data"] == {
            "version": 0,
            "model": None,
            "reviewModel": None,
            "startupModel": None,
        }
        assert rpc("model.localDiscover", True)["data"] == {
            "models": ["local:latest", "review:latest"]
        }
        assert (
            rpc(
                "model.localSave",
                True,
                expected=0,
                model="local:latest",
                reviewModel="review:latest",
            )["error"]
            == "FORBIDDEN"
        )
        assert (
            rpc("model.localSave", expected=0, model="proxy:latest")["error"]
            == "MODEL_LOCAL_NOT_INSTALLED"
        )
        assert (
            rpc("model.localSave", expected=0, model="local:latest", reviewModel="proxy:latest")[
                "error"
            ]
            == "MODEL_LOCAL_NOT_INSTALLED"
        )
        assert (
            rpc("model.localSave", expected=0, model="local:latest", reviewModel="review:latest")[
                "data"
            ]["version"]
            == 1
        )
        assert rpc("model.localSave", expected=0, model=None)["error"] == "CONFLICT"
        project = rpc("project.create", name="Local test", commandId=str(uuid4()))["data"]
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
        chapter = rpc(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={"kind": "chapter", "title": "Harbor", "notes": "", "order": 1, "references": {}},
        )["data"]
        target = {**scope, "id": chapter["id"], "version": chapter["version"]}
        job = rpc("story.writerStart", **target, brief="Write a scene")["data"]["jobId"]
        until = monotonic() + 4
        while monotonic() < until:
            result = rpc("story.writerPoll", **target, jobId=str(job))
            if not result["ok"] or result["data"]["status"] == "ready":
                break
            sleep(0.02)
        assert result["data"]["preview"]["text"] == "The harbor woke."
        assert requests[-1][1]["model"] == "local:latest"
        seen = len(requests)
        run = rpc(
            "workflow.start",
            **target,
            commandId=str(uuid4()),
            brief="Write a scene",
            tokens=65536,
            seconds=30,
        )["data"]["id"]
        until = monotonic() + 5
        while monotonic() < until:
            detail = rpc("workflow.read", **scope, runId=run)["data"]
            if detail["state"] not in ("Queued", "Running"):
                break
            sleep(0.02)
        assert detail["state"] == "Reviewing"
        generated = [entry for entry in requests[seen:] if isinstance(entry, tuple)]
        assert [body["model"] for _, body in generated] == ["local:latest", "review:latest"]
        world = rpc(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={
                "kind": "world_entity",
                "title": "Harbor",
                "notes": "Dock plans",
                "order": None,
                "references": {},
            },
        )["data"]
        event = rpc(
            "story.save",
            **scope,
            id=None,
            expected=0,
            commandId=str(uuid4()),
            draft={
                "kind": "narrative_event",
                "title": "Tide",
                "notes": "The tide rises",
                "order": 1,
                "references": {"location": [world["id"]]},
            },
        )["data"]
        specialist = {**scope, "id": world["id"], "version": 1, "role": "impact"}
        options = {
            **specialist,
            "brief": "Review supply",
            "localStoryContext": True,
            "evaluate": True,
        }
        assert rpc(
            "model.set",
            baseUrl="http://127.0.0.1:12345/v1",
            key="test-only",
            model="remote-test",
            allowWork=True,
        )["ok"]
        assert rpc("agent.previewStart", **options)["error"] == "MODEL_LOCAL_CONTEXT_REQUIRED"
        assert rpc("model.clear")["ok"]
        seen = len(requests)
        job = rpc("agent.previewStart", **options)["data"]["jobId"]
        until = monotonic() + 4
        while monotonic() < until:
            result = rpc("agent.previewPoll", **specialist, jobId=str(job))
            if not result["ok"] or result["data"]["status"] == "ready":
                break
            sleep(0.02)
        preview = result["data"]["preview"]
        link = {
            "id": event["id"],
            "version": 1,
            "kind": "narrative_event",
            "title": "Tide",
            "role": "location",
            "direction": "incoming",
        }
        assert preview["storySources"] == [link]
        assert preview["evaluation"]["status"] == "reviewed"
        generated_bodies: list[dict[str, Any]] = [
            entry[1] for entry in requests[seen:] if isinstance(entry, tuple)
        ]
        assert [body["model"] for body in generated_bodies] == ["local:latest", "review:latest"]
        for body in generated_bodies:
            assert json.loads(body["messages"][1]["content"])["linked_story_drafts"] == [
                {**link, "excerpt": "The tide rises"},
            ]
        saved = rpc("analysis.save", **scope, id=world["id"], version=1, jobId=str(job))["data"]
        archived = rpc("analysis.read", **scope, id=saved["id"])["data"]
        assert archived["report"]["storySources"] == [link]
        assert Profile(tmp_path.resolve()).local_model() == (1, "local:latest", "review:latest")
        assert rpc("model.localSave", expected=1, model=None, reviewModel=None)["data"] == {
            "version": 2,
            "model": None,
            "reviewModel": None,
            "startupModel": None,
        }
    finally:
        sessions.close()


@dataclass
class FixtureProvider:
    payload: object
    calls: int = 0
    name: str = "fixture"
    model: str = "fixture:1"

    def generate(self, request: GenerationRequest) -> ProviderOutput:
        self.calls += 1
        return ProviderOutput(json.dumps(self.payload))


def test_blueprint_suggestions_are_read_only_and_grounded() -> None:
    draft = Blueprint.create(uuid4(), uuid4(), uuid4(), "An isolated port. No magic.")
    provider = FixtureProvider(
        {
            "intents": [
                {
                    "content": "A hidden supply route",
                    "classification": "INFERRED",
                    "source_text": "An isolated port.",
                    "confidence": 0.6,
                },
                {
                    "content": "No magic.",
                    "classification": "CONSTRAINT",
                    "source_text": "No magic.",
                    "confidence": 1,
                },
            ]
        }
    )
    service = CreativeSuggestions(ModelGateway(provider))
    with pytest.raises(PermissionError):
        service.analyze(draft, uuid4(), 1)
    with pytest.raises(ValueError):
        service.analyze(draft, draft.author_id, 2)
    assert provider.calls == 0
    intents, _ = service.analyze(draft, draft.author_id, 1)
    assert intents[0].classification is Classification.INFERRED
    assert draft.intents == () and draft.version == 1
    reviewed = draft.analyze(draft.author_id, 1, intents)
    direction = {
        "title": "Isolation",
        "premise": "A closed port",
        "potential": "Tension",
        "risks": ["Pacing"],
        "questions": [],
        "intent_indices": [0, 1],
    }
    provider.payload = {"directions": [direction, {**direction, "title": "Blockade"}]}
    suggestions, _ = service.propose(reviewed, draft.author_id, 2)
    assert suggestions[0].intent_ids == tuple(item.id for item in reviewed.intents)
    assert reviewed.directions == () and reviewed.version == 2
    provider.payload = {"directions": [direction, {**direction, "intent_indices": [-1]}]}
    with pytest.raises(ModelError, match="MODEL_EVIDENCE_MISMATCH"):
        service.propose(reviewed, draft.author_id, 2)
    provider.payload = {
        "intents": [
            {
                "content": "Fabricated",
                "source_text": "Fabricated",
                "classification": "EXPLICIT",
                "confidence": 1,
            }
        ]
    }
    with pytest.raises(ModelError, match="MODEL_EVIDENCE_MISMATCH"):
        service.analyze(draft, draft.author_id, 1)


def test_strip_json_fence_and_strict_error_codes() -> None:
    from novelos_api.chapter_continuity import check_chapter
    from novelos_api.chapter_writer import draft_chapter
    from novelos_api.model_gateway import strip_json_fence
    from novelos_api.story_agents import suggest

    assert strip_json_fence('```json\n{"ok":true}\n```') == '{"ok":true}'
    assert strip_json_fence('  ```JSON\r\n{"ok":true}\r\n```  ') == '{"ok":true}'
    assert strip_json_fence('```\n{"ok":true}\n```') == '{"ok":true}'
    mixed = 'Here is the JSON:\n```json\n{"ok":true}\n```'
    assert strip_json_fence(mixed) == mixed
    wrong_lang = '```python\n{"ok":true}\n```'
    assert strip_json_fence(wrong_lang) == wrong_lang

    class RawProvider:
        name = "raw-fixture"
        model = "fixture"

        def __init__(self, text: str) -> None:
            self.text = text

        def generate(self, request: GenerationRequest) -> ProviderOutput:
            return ProviderOutput(self.text, 10, 5)

    gateway = ModelGateway(RawProvider("```json\n\n```"))
    with pytest.raises(ModelError, match="MODEL_INVALID_RESPONSE"):
        gateway.generate(GenerationRequest("Return JSON", "Input", {"type": "object"}))

    context = {
        "components": [
            {
                "authority": "applied_canon",
                "kind": "world_entity",
                "source_id": str(uuid4()),
                "source_version": 1,
                "content": "时锁城禁止私自改动钟塔。",
            }
        ],
        "manifest": {"bytes_used": 64, "omitted": []},
    }

    # Fenced valid JSON succeeds for writer and continuity without relaxing strict validation.
    writer_ok = draft_chapter(
        ModelGateway(RawProvider('```json\n{"text":"钟塔在雾中静止。"}\n```')),
        context,  # type: ignore[arg-type]
        "写一段开场",
    )
    assert writer_ok["text"] == "钟塔在雾中静止。"

    # Prose wrapped around a JSON fence is still rejected as MODEL_INVALID_RESPONSE.
    with pytest.raises(ModelError, match="MODEL_INVALID_RESPONSE"):
        draft_chapter(
            ModelGateway(RawProvider('好的：\n```json\n{"text":"钟塔在雾中静止。"}\n```')),
            context,  # type: ignore[arg-type]
            "写一段开场",
        )

    # Continuity: fenced valid JSON with exact quote passes; fabricated quote fails with MODEL_EVIDENCE_MISMATCH.
    manuscript = "他偷偷拨动了钟塔齿轮。"
    continuity_ok = check_chapter(
        ModelGateway(
            RawProvider(
                '```json\n{"findings":[{"detail":"违背禁令","manuscript_quote":"偷偷拨动了钟塔齿轮",'
                '"source":0,"source_quote":"禁止私自改动钟塔","category":"canon_conflict"}]}\n```'
            )
        ),
        manuscript,
        1,
        context,  # type: ignore[arg-type]
    )
    assert len(continuity_ok["findings"]) == 1  # type: ignore[arg-type]

    with pytest.raises(ModelError, match="MODEL_EVIDENCE_MISMATCH"):
        check_chapter(
            ModelGateway(
                RawProvider(
                    '```json\n{"findings":[{"detail":"伪造引文","manuscript_quote":"不存在的句子",'
                    '"source":0,"source_quote":"禁止私自改动钟塔","category":"canon_conflict"}]}\n```'
                )
            ),
            manuscript,
            1,
            context,  # type: ignore[arg-type]
        )

    with pytest.raises(ModelError, match="MODEL_INVALID_RESPONSE"):
        check_chapter(
            ModelGateway(RawProvider('{"findings":"not-a-list"}')),
            manuscript,
            1,
            context,  # type: ignore[arg-type]
        )

    # Specialist: invalid JSON -> MODEL_INVALID_RESPONSE; ungrounded quote -> MODEL_EVIDENCE_MISMATCH.
    record = {
        "id": str(uuid4()),
        "version": 1,
        "kind": "world_entity",
        "title": "时锁城",
        "notes": "钟塔每日午夜校准一次。",
        "references": {},
    }
    with pytest.raises(ModelError, match="MODEL_INVALID_RESPONSE"):
        suggest(ModelGateway(RawProvider('{"summary": 123}')), "world", record, "补充机制")
    with pytest.raises(ModelError, match="MODEL_EVIDENCE_MISMATCH"):
        suggest(
            ModelGateway(
                RawProvider(
                    '```json\n{"summary":"概要","proposal":"提案","source_quote":"完全编造的引文",'
                    '"caveats":[],"research_citations":[]}\n```'
                )
            ),
            "world",
            record,
            "补充机制",
        )


def test_creative_suggestions_verbatim_subclause_and_dedup() -> None:
    @dataclass
    class _PayloadProvider:
        payload: object
        name: str = "fake"
        model: str = "fake-v3.2"

        def generate(self, request: GenerationRequest) -> ProviderOutput:
            del request
            return ProviderOutput(json.dumps(self.payload, ensure_ascii=False))

    draft = Blueprint.create(
        uuid4(),
        uuid4(),
        uuid4(),
        "我想写一部都市科幻悬疑长篇《时锁城》。不要写成轻松搞笑风。",
    )
    provider = _PayloadProvider(
        {
            "intents": [
                {
                    "content": "写一部都市科幻悬疑长篇《时锁城》",
                    "classification": "EXPLICIT",
                    "source_text": "我想写一部都市科幻悬疑长篇《时锁城》",
                    "confidence": 1.0,
                },
                {
                    "content": "不要写成轻松搞笑风",
                    "classification": "CONSTRAINT",
                    "source_text": "不要写成轻松搞笑风。",
                    "confidence": 1.0,
                },
            ]
        }
    )
    service = CreativeSuggestions(ModelGateway(provider))
    intents, _ = service.analyze(draft, draft.author_id, 1)
    assert len(intents) == 2
    assert intents[0].content == intents[0].source_text == "写一部都市科幻悬疑长篇《时锁城》"
    assert intents[1].content == intents[1].source_text == "不要写成轻松搞笑风"

    reviewed = draft.analyze(draft.author_id, 1, intents)
    direction = {
        "title": "冷峻调查",
        "premise": "以悬疑视角切入时锁城",
        "potential": "强悬念推进",
        "risks": ["节奏偏慢"],
        "questions": ["真相何时揭晓？"],
        "intent_indices": [0, 1, 0],
    }
    provider.payload = {
        "directions": [direction, {**direction, "title": "双线逃亡", "intent_indices": [1, 1]}]
    }
    suggestions, _ = service.propose(reviewed, draft.author_id, 2)
    assert suggestions[0].intent_ids == (reviewed.intents[0].id, reviewed.intents[1].id)
    assert suggestions[1].intent_ids == (reviewed.intents[1].id,)

    # Paraphrased content for EXPLICIT must still be rejected as MODEL_EVIDENCE_MISMATCH.
    provider.payload = {
        "intents": [
            {
                "content": "创作一部都市悬疑小说",
                "classification": "EXPLICIT",
                "source_text": "我想写一部都市科幻悬疑长篇《时锁城》",
                "confidence": 1.0,
            }
        ]
    }
    with pytest.raises(ModelError, match="MODEL_EVIDENCE_MISMATCH"):
        service.analyze(draft, draft.author_id, 1)
