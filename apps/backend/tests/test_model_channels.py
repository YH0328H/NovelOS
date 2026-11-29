"""Tests for multi-channel model storage, URL validation, Prompt Caching templates, and usage normalization."""

import json
from io import BytesIO
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from novelos_api.desktop_identity import DesktopSessions, Profile, _request
from novelos_api.model_channels import (
    ChannelProvider,
    build_cached_payload,
    normalize_usage,
    resolve_cache_template,
    validate_channel_url,
)
from novelos_api.model_gateway import ProviderOutput


@pytest.mark.parametrize(
    ("protocol", "frames"),
    [
        ("openai_compatible", [
            {"choices": [{"delta": {"reasoning_content": "想"}}]},
            {"choices": [{"delta": {"content": "你"}}]},
            {"choices": [{"delta": {"content": "好"}}]},
            "[DONE]",
        ]),
        ("anthropic", [
            {"type": "content_block_delta", "delta": {"type": "thinking_delta", "thinking": "想"}},
            {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "你"}},
            {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "好"}},
            {"type": "message_stop"},
        ]),
        ("gemini", [
            {"candidates": [{"content": {"parts": [{"thought": True, "text": "想"}, {"text": "你"}]}}]},
            {"candidates": [{"content": {"parts": [{"text": "好"}]}, "finishReason": "STOP"}]},
        ]),
        ("ollama", [
            {"message": {"thinking": "想", "content": "你"}, "done": False},
            {"message": {"content": "好"}, "done": True},
        ]),
    ],
)
def test_chat_stream_emits_before_reading_next_frame(
    protocol: str, frames: list[Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    profile = Profile(tmp_path.resolve())
    config = profile.save_channel({
        "name": "Stream", "providerType": protocol, "baseUrl": "https://example.com",
        "models": ["example"], "defaultModel": "example",
    })
    events: list[dict[str, Any]] = []
    wire = "".join(
        ("" if protocol == "ollama" else "data: ")
        + (frame if isinstance(frame, str) else json.dumps(frame, ensure_ascii=False))
        + ("\n" if protocol == "ollama" else "\n\n")
        for frame in frames
    )

    class Response(BytesIO):
        status = 200

        def readline(self, size: int = -1) -> bytes:
            line = super().readline(size)
            if "好".encode() in line:
                assert events == [{"event": "thinking", "text": "想"}, {"event": "delta", "text": "你"}]
            return line

    class Transport:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        def request(self, method: str, path: str, body: bytes, headers: dict[str, str]) -> None:
            if protocol == "gemini":
                assert ":streamGenerateContent?alt=sse&" in path
            else:
                assert json.loads(body)["stream"] is True

        def getresponse(self) -> Response:
            return Response(wire.encode())

        def close(self) -> None:
            pass

    monkeypatch.setattr("novelos_api.model_channels.HTTPSConnection", Transport)
    output = ChannelProvider(config, "").chat_stream(system_text="", messages=[], on_event=events.append)
    assert output.text == "你好"
    assert events[-1] == {"event": "delta", "text": "好"}


@pytest.mark.parametrize("partial", [False, True], ids=["connection-error", "incomplete-stream"])
def test_chat_stream_falls_back_when_transport_fails(
    partial: bool, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    config = Profile(tmp_path.resolve()).save_channel({
        "name": "Stream", "providerType": "openai_compatible", "baseUrl": "https://example.com",
        "models": ["example"], "defaultModel": "example",
    })

    def unavailable(*args: Any, **kwargs: Any) -> None:
        raise OSError("stream unavailable")

    class IncompleteResponse(BytesIO):
        status = 200

    class IncompleteTransport:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        def request(self, *args: Any) -> None:
            pass

        def getresponse(self) -> IncompleteResponse:
            return IncompleteResponse(b'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')

        def close(self) -> None:
            pass

    monkeypatch.setattr(
        "novelos_api.model_channels.HTTPSConnection", IncompleteTransport if partial else unavailable
    )
    monkeypatch.setattr("novelos_api.model_channels._request_json", lambda *args, **kwargs: {
        "choices": [{"message": {"content": "完整回答"}}],
    })
    events: list[dict[str, Any]] = []
    output = ChannelProvider(config, "").chat_stream(system_text="", messages=[], on_event=events.append)
    assert output.text == "完整回答"
    assert events == ([{"event": "delta", "text": "partial"}] if partial else [])


def test_desktop_streams_parsed_expert_cards_before_dispatch_returns(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str],
) -> None:
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    frames: list[dict[str, Any]] = []
    token, _ = sessions.issue("main", None)
    card = {
        "agentRole": "world", "targetModule": "lorebook", "title": "长安",
        "summary": "城市设定", "payload": {"title": "长安"},
    }

    def fake_stream(self: ChannelProvider, **kwargs: Any) -> ProviderOutput:
        callback = kwargs["on_event"]
        callback({"event": "thinking", "text": "梳理设定"})
        prefix = '{"directorNote":"设定","tasks":[' + json.dumps(card, ensure_ascii=False)
        callback({"event": "delta", "text": prefix[:-1]})
        assert [frame["event"] for frame in frames] == ["thinking"]
        callback({"event": "delta", "text": prefix[-1]})
        assert [frame["event"] for frame in frames] == ["thinking", "agent_progress", "delta"]
        return ProviderOutput(prefix + "]}")

    def rpc(op: str, *, stream: bool = False, **request: object) -> dict[str, Any]:
        return _request(
            sessions,
            {"op": "workspace", "window": "main", "credential": token, "request": {"op": op, **request}},
            emit_stream=frames.append if stream else None,
        )

    config = sessions.profile.save_channel({
        "name": "Stream", "providerType": "openai_compatible", "baseUrl": "https://example.com",
        "models": ["example"], "defaultModel": "example",
    })
    monkeypatch.setattr(sessions, "channel_provider", lambda _role: ChannelProvider(config, ""))
    monkeypatch.setattr(ChannelProvider, "chat_stream", fake_stream)
    try:
        project = rpc("project.create", commandId=str(uuid4()), name="StreamTest")["data"]
        scope = {"projectId": str(project["project_id"]), "branchId": str(project["branch_id"])}
        forbidden = rpc("director.dispatch", stream=True, **{**scope, "branchId": str(uuid4())}, brief="设定")
        assert forbidden == {"ok": False, "error": "NOT_FOUND"}
        other = rpc("project.create", commandId=str(uuid4()), name="OtherBook")["data"]
        thread = rpc(
            "chat.threadCreate", projectId=str(other["project_id"]), branchId=str(other["branch_id"]),
            title="Private thread", agentRole="world",
        )["data"]
        assert rpc("director.dispatch", stream=True, **scope, threadId=thread["id"], brief="设定") == {
            "ok": False, "error": "NOT_FOUND",
        }
        assert frames == []
        result = rpc("director.dispatch", stream=True, **scope, brief="设定")
        assert result["ok"] is True
        assert len(result["data"]["tasks"]) == 1
        assert frames[1] == {
            "stream": True, "op": "director.dispatch", "event": "agent_progress",
            "agentRole": "world", "agentName": "世界设定官", "step": 1, "total": 5,
        }
        assert frames[-1] == {"stream": True, "op": "director.dispatch", "event": "done"}
        assert capsys.readouterr().out == ""
    finally:
        sessions.close()


def test_validate_channel_url_blocks_lan_http_unless_explicitly_enabled() -> None:
    assert validate_channel_url("https://api.deepseek.com/v1/") == ("https://api.deepseek.com/v1", False)
    assert validate_channel_url("http://127.0.0.1:11434") == ("http://127.0.0.1:11434", False)
    assert validate_channel_url("https://relay.example.com/custom#") == (
        "https://relay.example.com/custom",
        True,
    )
    with pytest.raises(ValueError):
        validate_channel_url("http://192.168.1.50:8000/v1", allow_lan_http=False)
    assert validate_channel_url("http://192.168.1.50:8000/v1", allow_lan_http=True) == (
        "http://192.168.1.50:8000/v1",
        False,
    )
    with pytest.raises(ValueError):
        validate_channel_url("http://example.com/v1", allow_lan_http=True)


def test_prompt_cache_templates_match_official_provider_schemas() -> None:
    assert resolve_cache_template("anthropic", "https://api.anthropic.com", "auto") == "anthropic_ephemeral_5m"
    assert resolve_cache_template("openai_compatible", "https://api.deepseek.com/v1", "auto") == "deepseek_auto_kv"
    assert resolve_cache_template("gemini", "https://generativelanguage.googleapis.com", "auto") == "gemini_implicit"

    anth: dict[str, Any] = build_cached_payload(
        provider_type="anthropic",
        model="claude-sonnet-4-20250514",
        system_text="Canon rules",
        user_text="Write chapter 1",
        max_output_tokens=2048,
        cache_template="anthropic_ephemeral_1h",
    )
    assert anth["system"] == [
        {"type": "text", "text": "Canon rules", "cache_control": {"type": "ephemeral", "ttl": "1h"}}
    ]

    oa: dict[str, Any] = build_cached_payload(
        provider_type="openai_compatible",
        model="gpt-4.1",
        system_text="Canon rules",
        user_text="Write chapter 1",
        max_output_tokens=2048,
        cache_template="openai_prefix_key",
        cache_key="novelos:writer",
    )
    assert oa["prompt_cache_key"] == "novelos:writer"

    gem: dict[str, Any] = build_cached_payload(
        provider_type="gemini",
        model="gemini-2.5-pro",
        system_text="Canon rules",
        user_text="Write chapter 1",
        max_output_tokens=2048,
        cache_template="gemini_implicit",
    )
    assert gem["systemInstruction"] == {"parts": [{"text": "Canon rules"}]}


def test_normalize_usage_extracts_cache_and_reasoning_tokens() -> None:
    assert normalize_usage(
        {
            "usage": {
                "prompt_tokens": 2000,
                "completion_tokens": 400,
                "prompt_tokens_details": {"cached_tokens": 1500},
                "completion_tokens_details": {"reasoning_tokens": 120},
            }
        }
    ) == (2000, 400, 1500, None, 120)

    assert normalize_usage(
        {
            "usage": {
                "input_tokens": 1800,
                "output_tokens": 300,
                "cache_read_input_tokens": 1200,
                "cache_creation_input_tokens": 600,
            }
        }
    ) == (1800, 300, 1200, 600, None)

    assert normalize_usage(
        {
            "usage": {
                "prompt_tokens": 1000,
                "completion_tokens": 200,
                "prompt_cache_hit_tokens": 800,
            }
        }
    ) == (1000, 200, 800, None, None)

    assert normalize_usage(
        {
            "usageMetadata": {
                "promptTokenCount": 3000,
                "candidatesTokenCount": 500,
                "cachedContentTokenCount": 2500,
                "thoughtsTokenCount": 180,
            }
        }
    ) == (3000, 500, 2500, None, 180)


def test_multi_channel_persists_secret_across_edits_and_restarts(tmp_path: Path) -> None:
    profile = Profile(tmp_path.resolve())
    saved = profile.save_channel(
        {
            "name": "DeepSeek Main",
            "providerType": "openai_compatible",
            "baseUrl": "https://api.deepseek.com/v1",
            "key": "sk-secret-value-123",
            "enabled": True,
            "allowWork": True,
            "cacheTemplate": "deepseek_auto_kv",
            "models": ["deepseek-chat", "deepseek-reasoner"],
            "defaultModel": "deepseek-chat",
        }
    )
    assert saved.has_key is True
    assert profile.channel_secret(saved.id) == "sk-secret-value-123"

    # Update models & cache template WITHOUT re-entering API key
    updated = profile.save_channel(
        {
            "id": saved.id,
            "name": "DeepSeek Main",
            "providerType": "openai_compatible",
            "baseUrl": "https://api.deepseek.com/v1",
            "enabled": True,
            "allowWork": True,
            "cacheTemplate": "openai_prefix_key",
            "models": ["deepseek-reasoner"],
            "defaultModel": "deepseek-reasoner",
        }
    )
    assert updated.has_key is True
    assert updated.default_model == "deepseek-reasoner"
    assert profile.channel_secret(saved.id) == "sk-secret-value-123"

    routing = profile.save_routing("writer", saved.id, "deepseek-reasoner")
    assert routing["writer"] == {"channelId": saved.id, "model": "deepseek-reasoner"}

    # Simulate restart: new DesktopSessions automatically resolves routed gateway
    sessions = DesktopSessions(Profile(tmp_path.resolve()))
    token, _ = sessions.issue("main", None)
    lease = sessions.preview_lease("main", token)
    gateway = sessions.selected_gateway(lease, review=False)
    assert gateway is not None
    assert gateway._provider.model == "deepseek-reasoner"
    sessions.close()
