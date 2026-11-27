"""Tests for multi-channel model storage, URL validation, Prompt Caching templates, and usage normalization."""

from pathlib import Path
from typing import Any

import pytest

from novelos_api.desktop_identity import DesktopSessions, Profile
from novelos_api.model_channels import (
    build_cached_payload,
    normalize_usage,
    resolve_cache_template,
    validate_channel_url,
)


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
