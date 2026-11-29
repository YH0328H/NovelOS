"""Multi-channel, multi-protocol model gateway with official provider Prompt Caching templates."""

from __future__ import annotations

import ipaddress
import json
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPException, HTTPResponse, HTTPSConnection
from time import monotonic
from typing import Any, Literal
from urllib.parse import quote, urlsplit

from novelos_api.model_gateway import (
    GenerationRequest,
    ModelError,
    ModelRateLimited,
    ProviderOutput,
)

ProviderType = Literal["openai_compatible", "anthropic", "gemini", "ollama"]
CacheTemplate = Literal[
    "auto",
    "anthropic_ephemeral_5m",
    "anthropic_ephemeral_1h",
    "openai_prefix_key",
    "deepseek_auto_kv",
    "gemini_implicit",
    "gemini_explicit_cache",
    "none",
]
RoutingRole = Literal["writer", "reviewer", "chat", "advisor", "summarizer", "embedding"]

VALID_PROVIDER_TYPES: frozenset[str] = frozenset(
    {"openai_compatible", "anthropic", "gemini", "ollama"}
)
VALID_CACHE_TEMPLATES: frozenset[str] = frozenset(
    {
        "auto",
        "anthropic_ephemeral_5m",
        "anthropic_ephemeral_1h",
        "openai_prefix_key",
        "deepseek_auto_kv",
        "gemini_implicit",
        "gemini_explicit_cache",
        "none",
    }
)
VALID_ROUTING_ROLES: frozenset[str] = frozenset(
    {"writer", "reviewer", "chat", "advisor", "summarizer", "embedding"}
)

_MAX_BODY = 4 * 1024 * 1024
_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,160}$")

PROVIDER_PRESETS: list[dict[str, object]] = [
    {
        "id": "deepseek",
        "name": "DeepSeek",
        "providerType": "openai_compatible",
        "baseUrl": "https://api.deepseek.com/v1",
        "cacheTemplate": "deepseek_auto_kv",
        "defaultModels": ["deepseek-chat", "deepseek-reasoner"],
    },
    {
        "id": "openai",
        "name": "OpenAI",
        "providerType": "openai_compatible",
        "baseUrl": "https://api.openai.com/v1",
        "cacheTemplate": "openai_prefix_key",
        "defaultModels": ["gpt-4.1", "gpt-4.1-mini", "o4-mini"],
    },
    {
        "id": "anthropic",
        "name": "Anthropic Claude",
        "providerType": "anthropic",
        "baseUrl": "https://api.anthropic.com",
        "cacheTemplate": "anthropic_ephemeral_5m",
        "defaultModels": ["claude-sonnet-4-20250514", "claude-3-7-sonnet-20250219"],
    },
    {
        "id": "gemini",
        "name": "Google Gemini",
        "providerType": "gemini",
        "baseUrl": "https://generativelanguage.googleapis.com",
        "cacheTemplate": "gemini_implicit",
        "defaultModels": ["gemini-2.5-pro", "gemini-2.5-flash"],
    },
    {
        "id": "openrouter",
        "name": "OpenRouter",
        "providerType": "openai_compatible",
        "baseUrl": "https://openrouter.ai/api/v1",
        "cacheTemplate": "anthropic_ephemeral_5m",
        "defaultModels": ["anthropic/claude-sonnet-4", "deepseek/deepseek-chat"],
    },
    {
        "id": "siliconflow",
        "name": "硅基流动 SiliconFlow",
        "providerType": "openai_compatible",
        "baseUrl": "https://api.siliconflow.cn/v1",
        "cacheTemplate": "auto",
        "defaultModels": ["deepseek-ai/DeepSeek-V3", "deepseek-ai/DeepSeek-R1"],
    },
    {
        "id": "dashscope",
        "name": "阿里云百炼 DashScope",
        "providerType": "openai_compatible",
        "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "cacheTemplate": "auto",
        "defaultModels": ["qwen-max", "qwen-plus"],
    },
    {
        "id": "ark",
        "name": "火山方舟 Ark",
        "providerType": "openai_compatible",
        "baseUrl": "https://ark.cn-beijing.volces.com/api/v3",
        "cacheTemplate": "auto",
        "defaultModels": [],
    },
    {
        "id": "zhipu",
        "name": "智谱 GLM",
        "providerType": "openai_compatible",
        "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
        "cacheTemplate": "auto",
        "defaultModels": ["glm-4-plus", "glm-4-air"],
    },
    {
        "id": "moonshot",
        "name": "Moonshot Kimi",
        "providerType": "openai_compatible",
        "baseUrl": "https://api.moonshot.cn/v1",
        "cacheTemplate": "auto",
        "defaultModels": ["moonshot-v1-128k"],
    },
    {
        "id": "ollama",
        "name": "Ollama 本地 / 局域网",
        "providerType": "ollama",
        "baseUrl": "http://127.0.0.1:11434",
        "cacheTemplate": "none",
        "defaultModels": [],
    },
    {
        "id": "lmstudio",
        "name": "LM Studio / 本地兼容服务",
        "providerType": "openai_compatible",
        "baseUrl": "http://127.0.0.1:1234/v1",
        "cacheTemplate": "none",
        "defaultModels": [],
    },
    {
        "id": "custom",
        "name": "自定义中转 / One API / New API",
        "providerType": "openai_compatible",
        "baseUrl": "https://your-gateway.example/v1",
        "cacheTemplate": "auto",
        "defaultModels": [],
    },
]

CACHE_TEMPLATE_DESCRIPTIONS: list[dict[str, str]] = [
    {"id": "auto", "label": "自动适配（按厂商推荐）", "desc": "根据渠道协议与域名自动选择官方最佳缓存格式"},
    {"id": "anthropic_ephemeral_5m", "label": "Anthropic Ephemeral (5m)", "desc": "分段 content + cache_control 5 分钟显式断点（最高省 90%）"},
    {"id": "anthropic_ephemeral_1h", "label": "Anthropic Ephemeral (1h)", "desc": "分段 content + cache_control 1 小时 TTL 断点，适合长对话"},
    {"id": "openai_prefix_key", "label": "OpenAI Prefix + Cache Key", "desc": "稳定前缀 + prompt_cache_key 路由键（最高省 50%）"},
    {"id": "deepseek_auto_kv", "label": "DeepSeek 自动磁盘 KV 缓存", "desc": "静态前缀零噪声固化 + 命中统计"},
    {"id": "gemini_implicit", "label": "Gemini 隐式前缀缓存", "desc": "Gemini 2.5+ 官方零配置稳定前缀缓存（最高省 75%）"},
    {"id": "gemini_explicit_cache", "label": "Gemini 显式 CachedContent", "desc": "适配超长设定集的显式缓存资源引用"},
    {"id": "none", "label": "关闭缓存标记（纯兼容）", "desc": "发送最简标准请求体，兼容老旧中转接口"},
]


def _is_lan_host(host: str) -> bool:
    if host in ("127.0.0.1", "::1", "localhost"):
        return True
    try:
        ip = ipaddress.ip_address(host.strip("[]"))
        return ip.is_private or ip.is_loopback
    except ValueError:
        return False


def validate_channel_url(base_url: str, *, allow_lan_http: bool = False) -> tuple[str, bool]:
    """Validate base URL and return (normalized_url, raw_verbatim_path)."""
    if not isinstance(base_url, str) or not 1 <= len(base_url.strip()) <= 512:
        raise ValueError("Invalid channel base URL")
    cleaned = base_url.strip()
    verbatim = cleaned.endswith("#")
    target = cleaned[:-1] if verbatim else cleaned
    parsed = urlsplit(target)
    host = parsed.hostname or ""
    if (
        not host
        or parsed.port == 0
        or parsed.username is not None
        or any(ch in target for ch in "?\\")
        or any(part in (".", "..") for part in parsed.path.split("/"))
    ):
        raise ValueError("Invalid channel base URL")
    if parsed.scheme == "https":
        pass
    elif parsed.scheme == "http":
        is_loopback = host in ("127.0.0.1", "::1", "localhost")
        if not is_loopback and not (allow_lan_http and _is_lan_host(host)):
            raise ValueError("HTTP is only allowed for loopback or explicitly enabled LAN hosts")
    else:
        raise ValueError("Only HTTPS or local/LAN HTTP URLs are supported")
    return target.rstrip("/"), verbatim


def resolve_cache_template(
    provider_type: str, base_url: str, requested: str
) -> str:
    if requested != "auto":
        return requested
    lower = base_url.lower()
    if provider_type == "anthropic" or "anthropic.com" in lower:
        return "anthropic_ephemeral_5m"
    if provider_type == "gemini" or "generativelanguage.googleapis.com" in lower:
        return "gemini_implicit"
    if "deepseek.com" in lower:
        return "deepseek_auto_kv"
    if "openai.com" in lower:
        return "openai_prefix_key"
    if provider_type == "ollama":
        return "none"
    return "openai_prefix_key"


def normalize_usage(data: dict[str, object]) -> tuple[int | None, int | None, int | None, int | None, int | None]:
    """Normalize token usage across OpenAI, Anthropic, DeepSeek, Gemini, and Ollama."""
    usage = data.get("usage")
    meta = data.get("usageMetadata")

    def _int(obj: object, key: str) -> int | None:
        if not isinstance(obj, dict):
            return None
        val = obj.get(key)
        return val if type(val) is int and val >= 0 else None

    if isinstance(meta, dict):
        # Google Gemini usageMetadata
        return (
            _int(meta, "promptTokenCount"),
            _int(meta, "candidatesTokenCount"),
            _int(meta, "cachedContentTokenCount"),
            None,
            _int(meta, "thoughtsTokenCount"),
        )

    if isinstance(usage, dict):
        prompt_tokens = _int(usage, "prompt_tokens") or _int(usage, "input_tokens")
        completion_tokens = _int(usage, "completion_tokens") or _int(usage, "output_tokens")
        prompt_details = usage.get("prompt_tokens_details")
        completion_details = usage.get("completion_tokens_details")
        cache_read = (
            _int(prompt_details, "cached_tokens")
            if isinstance(prompt_details, dict)
            else None
        )
        if cache_read is None:
            cache_read = _int(usage, "cache_read_input_tokens")
        if cache_read is None:
            cache_read = _int(usage, "prompt_cache_hit_tokens")
        cache_write = _int(usage, "cache_creation_input_tokens")
        reasoning = (
            _int(completion_details, "reasoning_tokens")
            if isinstance(completion_details, dict)
            else None
        )
        return (prompt_tokens, completion_tokens, cache_read, cache_write, reasoning)

    return (None, None, None, None, None)


def _request_json(
    method: str,
    url_str: str,
    headers: dict[str, str],
    body: bytes | None = None,
    timeout: float = 30.0,
) -> dict[str, object]:
    parsed = urlsplit(url_str)
    assert parsed.hostname is not None
    transport = HTTPSConnection if parsed.scheme == "https" else HTTPConnection
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    conn = transport(parsed.hostname, parsed.port, timeout=timeout)
    try:
        conn.request(method, path, body, headers)
        with conn.getresponse() as resp:
            if resp.status in (401, 403):
                raise ModelError("MODEL_AUTH")
            if resp.status == 429:
                retry = resp.getheader("Retry-After")
                try:
                    delay = max(0.0, min(float(retry), 60.0)) if retry else 0.0
                except ValueError:
                    delay = 0.0
                raise ModelRateLimited(delay)
            raw = resp.read(_MAX_BODY + 1)
            if len(raw) > _MAX_BODY:
                raise ModelError("Remote response exceeds size limit")
            if resp.status != 200:
                raise ModelError(f"Remote model HTTP {resp.status}")
            parsed_json = json.loads(raw)
            if not isinstance(parsed_json, dict):
                raise ModelError("MODEL_INVALID_RESPONSE")
            return parsed_json
    except (OSError, HTTPException, ValueError, RecursionError) as exc:
        raise ModelError("MODEL_UNAVAILABLE") from exc
    finally:
        conn.close()


def fetch_channel_models(
    provider_type: str,
    base_url: str,
    api_key: str,
    *,
    allow_lan_http: bool = False,
) -> list[str]:
    """Query the remote/local provider's model listing endpoint."""
    normalized, verbatim = validate_channel_url(base_url, allow_lan_http=allow_lan_http)
    headers: dict[str, str] = {"Accept": "application/json"}
    if provider_type == "ollama":
        endpoint = normalized if verbatim else f"{normalized}/api/tags"
        data = _request_json("GET", endpoint, headers, timeout=15.0)
        models = data.get("models")
        if not isinstance(models, list):
            return []
        return sorted(
            {
                item["name"]
                for item in models
                if isinstance(item, dict) and isinstance(item.get("name"), str) and item["name"].strip()
            }
        )
    if provider_type == "anthropic":
        if not api_key:
            raise ModelError("MODEL_AUTH")
        headers["x-api-key"] = api_key
        headers["anthropic-version"] = "2023-06-01"
        endpoint = normalized if verbatim else (
            f"{normalized}/models" if normalized.endswith("/v1") else f"{normalized}/v1/models"
        )
        data = _request_json("GET", endpoint, headers, timeout=20.0)
        items = data.get("data")
        if not isinstance(items, list):
            return []
        return sorted(
            {
                item["id"]
                for item in items
                if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip()
            }
        )
    if provider_type == "gemini":
        if not api_key:
            raise ModelError("MODEL_AUTH")
        prefix = normalized if verbatim else (
            f"{normalized}/models" if "/v1" in normalized else f"{normalized}/v1beta/models"
        )
        endpoint = f"{prefix}?key={quote(api_key, safe='')}"
        data = _request_json("GET", endpoint, headers, timeout=20.0)
        items = data.get("models")
        if not isinstance(items, list):
            return []
        result: set[str] = set()
        for item in items:
            if isinstance(item, dict) and isinstance(item.get("name"), str):
                name = item["name"].removeprefix("models/").strip()
                if name:
                    result.add(name)
        return sorted(result)

    # openai_compatible
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    if verbatim:
        endpoint = normalized
    elif re.search(r"/v\d+$", normalized):
        endpoint = f"{normalized}/models"
    else:
        endpoint = f"{normalized}/v1/models"
    data = _request_json("GET", endpoint, headers, timeout=20.0)
    items = data.get("data")
    if not isinstance(items, list):
        return []
    return sorted(
        {
            item["id"]
            for item in items
            if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip()
        }
    )


def build_cached_payload(
    *,
    provider_type: str,
    model: str,
    system_text: str,
    user_text: str,
    max_output_tokens: int,
    cache_template: str,
    token_limit_field: str = "max_completion_tokens",
    json_mode: bool = True,
    cache_key: str | None = None,
    stream: bool = False,
) -> dict[str, object]:
    """Build provider-specific payload with official Prompt Caching markers."""
    if provider_type == "anthropic":
        system_block: object
        if cache_template in ("anthropic_ephemeral_5m", "anthropic_ephemeral_1h"):
            cc: dict[str, str] = {"type": "ephemeral"}
            if cache_template == "anthropic_ephemeral_1h":
                cc["ttl"] = "1h"
            system_block = [{"type": "text", "text": system_text, "cache_control": cc}]
        else:
            system_block = system_text
        return {
            "model": model,
            "max_tokens": max_output_tokens,
            "system": system_block,
            "messages": [{"role": "user", "content": user_text}],
            **({"stream": True} if stream else {}),
        }

    if provider_type == "gemini":
        payload: dict[str, object] = {
            "systemInstruction": {"parts": [{"text": system_text}]},
            "contents": [{"role": "user", "parts": [{"text": user_text}]}],
            "generationConfig": {
                "maxOutputTokens": max_output_tokens,
                **({"responseMimeType": "application/json"} if json_mode else {}),
            },
        }
        return payload

    # OpenAI compatible (including DeepSeek, OpenRouter, Qwen, Ark, Moonshot, LM Studio)
    if cache_template in ("anthropic_ephemeral_5m", "anthropic_ephemeral_1h"):
        cc_oa: dict[str, str] = {"type": "ephemeral"}
        if cache_template == "anthropic_ephemeral_1h":
            cc_oa["ttl"] = "1h"
        sys_msg: dict[str, object] = {
            "role": "system",
            "content": [{"type": "text", "text": system_text, "cache_control": cc_oa}],
        }
    else:
        sys_msg = {"role": "system", "content": system_text}

    body: dict[str, object] = {
        "model": model,
        "messages": [sys_msg, {"role": "user", "content": user_text}],
        token_limit_field: max_output_tokens,
        **({"response_format": {"type": "json_object"}} if json_mode else {}),
        "stream": stream,
    }
    if stream:
        body["stream_options"] = {"include_usage": True}
    if cache_template == "openai_prefix_key" and cache_key:
        body["prompt_cache_key"] = cache_key[:64]
    return body


@dataclass(frozen=True, slots=True)
class ChannelConfig:
    id: str
    name: str
    provider_type: str
    base_url: str
    enabled: bool
    allow_work: bool
    allow_lan_http: bool
    cache_template: str
    token_limit_field: str
    json_mode: bool
    models: tuple[str, ...]
    default_model: str
    has_key: bool
    updated_at: str

    def to_public(self) -> dict[str, object]:
        return {
            "id": self.id,
            "name": self.name,
            "providerType": self.provider_type,
            "baseUrl": self.base_url,
            "enabled": self.enabled,
            "allowWork": self.allow_work,
            "allowLanHttp": self.allow_lan_http,
            "cacheTemplate": self.cache_template,
            "tokenLimitField": self.token_limit_field,
            "jsonMode": self.json_mode,
            "models": list(self.models),
            "defaultModel": self.default_model,
            "hasKey": self.has_key,
            "updatedAt": self.updated_at,
        }


class ChannelProvider:
    """Multi-protocol ModelProvider adapter backed by a saved ChannelConfig."""

    def __init__(
        self,
        config: ChannelConfig,
        api_key: str,
        model: str | None = None,
        *,
        cache_key: str | None = None,
    ) -> None:
        self.config = config
        self._key = api_key
        self.model = (model or config.default_model).strip()
        if not self.model or not _MODEL_RE.fullmatch(self.model):
            raise ValueError("Invalid channel model ID")
        self.name = f"channel:{config.provider_type}"
        self.allow_work = config.allow_work
        self.cache_key = cache_key
        self._resolved_cache = resolve_cache_template(
            config.provider_type, config.base_url, config.cache_template
        )
        self._normalized_url, self._verbatim = validate_channel_url(
            config.base_url, allow_lan_http=config.allow_lan_http
        )

    def _endpoint(self, *, stream: bool = False) -> tuple[str, dict[str, str]]:
        headers: dict[str, str] = {"Content-Type": "application/json"}
        if self.config.provider_type == "anthropic":
            headers["x-api-key"] = self._key
            headers["anthropic-version"] = "2023-06-01"
            url = self._normalized_url if self._verbatim else (
                f"{self._normalized_url}/messages"
                if self._normalized_url.endswith("/v1")
                else f"{self._normalized_url}/v1/messages"
            )
            return url, headers
        if self.config.provider_type == "gemini":
            action = "streamGenerateContent?alt=sse&" if stream else "generateContent?"
            prefix = self._normalized_url if self._verbatim else (
                f"{self._normalized_url}/models/{quote(self.model, safe='')}"
                if "/v1" in self._normalized_url
                else f"{self._normalized_url}/v1beta/models/{quote(self.model, safe='')}"
            )
            return f"{prefix}:{action}key={quote(self._key, safe='')}", headers
        if self.config.provider_type == "ollama":
            if stream and not self._verbatim:
                return f"{self._normalized_url.removesuffix('/v1')}/api/chat", headers
            url = self._normalized_url if self._verbatim else f"{self._normalized_url}/v1/chat/completions"
            return url, headers
        if self._key:
            headers["Authorization"] = f"Bearer {self._key}"
        if self._verbatim:
            url = self._normalized_url
        elif re.search(r"/v\d+$", self._normalized_url):
            url = f"{self._normalized_url}/chat/completions"
        else:
            url = f"{self._normalized_url}/v1/chat/completions"
        return url, headers

    def generate(
        self,
        request: GenerationRequest,
        *,
        on_delta: Callable[[str], None] | None = None,
    ) -> ProviderOutput:
        system_text = (
            request.instruction
            + "\nReturn JSON matching: "
            + json.dumps(request.schema, ensure_ascii=False)
        )
        payload = build_cached_payload(
            provider_type=self.config.provider_type,
            model=self.model,
            system_text=system_text,
            user_text=request.input_text,
            max_output_tokens=request.max_output_tokens,
            cache_template=self._resolved_cache,
            token_limit_field=self.config.token_limit_field,
            json_mode=self.config.json_mode,
            cache_key=self.cache_key,
            stream=False,
        )
        url, headers = self._endpoint(stream=False)
        data = _request_json(
            "POST",
            url,
            headers,
            json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            timeout=request.connection_timeout(45.0),
        )
        text = _extract_text(self.config.provider_type, data)
        if on_delta is not None and text:
            on_delta(text)
        inp, out, c_read, c_write, reasoning = normalize_usage(data)
        return ProviderOutput(text, inp, out, c_read, c_write, reasoning)

    def chat(
        self,
        *,
        system_text: str,
        messages: list[dict[str, str]],
        max_output_tokens: int = 4096,
        timeout: float = 60.0,
    ) -> ProviderOutput:
        """Multi-turn freeform chat respecting the channel's official Prompt Caching template."""
        payload = self._chat_payload(system_text, messages, max_output_tokens)
        url, headers = self._endpoint()
        data = _request_json(
            "POST",
            url,
            headers,
            json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            timeout=timeout,
        )
        return ProviderOutput(_extract_text(self.config.provider_type, data), *normalize_usage(data))

    def _chat_payload(
        self, system_text: str, messages: list[dict[str, str]], max_output_tokens: int
    ) -> dict[str, object]:
        if self.config.provider_type == "anthropic":
            sys_block: object = system_text
            if self._resolved_cache in ("anthropic_ephemeral_5m", "anthropic_ephemeral_1h"):
                cc: dict[str, str] = {"type": "ephemeral"}
                if self._resolved_cache == "anthropic_ephemeral_1h":
                    cc["ttl"] = "1h"
                sys_block = [{"type": "text", "text": system_text, "cache_control": cc}]
            payload: dict[str, object] = {
                "model": self.model,
                "max_tokens": max_output_tokens,
                "system": sys_block,
                "messages": messages,
            }
        elif self.config.provider_type == "gemini":
            contents = [
                {
                    "role": "model" if m["role"] == "assistant" else "user",
                    "parts": [{"text": m["content"]}],
                }
                for m in messages
            ]
            payload = {
                "systemInstruction": {"parts": [{"text": system_text}]},
                "contents": contents,
                "generationConfig": {"maxOutputTokens": max_output_tokens},
            }
        else:
            if self._resolved_cache in ("anthropic_ephemeral_5m", "anthropic_ephemeral_1h"):
                cc_oa: dict[str, str] = {"type": "ephemeral"}
                if self._resolved_cache == "anthropic_ephemeral_1h":
                    cc_oa["ttl"] = "1h"
                sys_msg: dict[str, object] = {
                    "role": "system",
                    "content": [{"type": "text", "text": system_text, "cache_control": cc_oa}],
                }
            else:
                sys_msg = {"role": "system", "content": system_text}
            payload = {
                "model": self.model,
                "messages": [sys_msg, *messages],
                self.config.token_limit_field: max_output_tokens,
                "stream": False,
            }
            if self._resolved_cache == "openai_prefix_key" and self.cache_key:
                payload["prompt_cache_key"] = self.cache_key[:64]

        return payload

    def chat_stream(
        self,
        *,
        system_text: str,
        messages: list[dict[str, str]],
        max_output_tokens: int = 4096,
        timeout: float = 90.0,
        on_event: Callable[[dict[str, Any]], None] | None = None,
    ) -> ProviderOutput:
        protocol = self.config.provider_type
        payload = self._chat_payload(system_text, messages, max_output_tokens)
        if protocol != "gemini":
            payload["stream"] = True
        if protocol == "openai_compatible":
            payload["stream_options"] = {"include_usage": True}
        url, headers = self._endpoint(stream=True)
        if protocol == "ollama" and urlsplit(url).path.endswith("/api/chat"):
            payload.pop(self.config.token_limit_field, None)
            payload["options"] = {"num_predict": max_output_tokens}
        try:
            parsed = urlsplit(url)
            assert parsed.hostname is not None
            transport = HTTPSConnection if parsed.scheme == "https" else HTTPConnection
            conn = transport(parsed.hostname, parsed.port, timeout=timeout)
            try:
                path = parsed.path or "/"
                if parsed.query:
                    path = f"{path}?{parsed.query}"
                conn.request("POST", path, json.dumps(payload, ensure_ascii=False).encode(), headers)
                with conn.getresponse() as response:
                    if response.status != 200:
                        raise ModelError("MODEL_UNAVAILABLE")
                    return _read_chat_stream(response, protocol, on_event)
            finally:
                conn.close()
        except (OSError, HTTPException, ValueError, RecursionError, ModelError):
            return self.chat(
                system_text=system_text, messages=messages,
                max_output_tokens=max_output_tokens, timeout=timeout,
            )

    def test(self) -> dict[str, object]:
        started = monotonic()
        req = GenerationRequest(
            instruction="Reply with a JSON object containing ok:true.",
            input_text="ping",
            schema={"type": "object", "properties": {"ok": {"type": "boolean"}}, "required": ["ok"]},
            max_output_tokens=64,
        )
        output = self.generate(req)
        return {
            "model": self.model,
            "latencyMs": int((monotonic() - started) * 1000),
            "cacheTemplate": self._resolved_cache,
            "cacheReadTokens": output.cache_read_tokens,
            "cacheWriteTokens": output.cache_write_tokens,
        }


def _stream_records(response: HTTPResponse) -> Iterator[str]:
    size = 0
    fields: list[str] = []
    while raw := response.readline(_MAX_BODY - size + 1):
        size += len(raw)
        if size > _MAX_BODY:
            raise ModelError("Remote response exceeds size limit")
        line = raw.decode("utf-8").rstrip("\r\n")
        if line.startswith("data:"):
            fields.append(line[5:].removeprefix(" "))
        elif not line and fields:
            yield "\n".join(fields)
            fields.clear()
        elif not fields and line.lstrip().startswith("{"):
            yield line
    if fields:
        yield "\n".join(fields)


def _object(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _first(value: object) -> dict[str, Any]:
    return _object(value[0]) if isinstance(value, list) and value else {}


def _read_chat_stream(
    response: HTTPResponse, protocol: str, on_event: Callable[[dict[str, Any]], None] | None
) -> ProviderOutput:
    chunks: list[str] = []
    usage: dict[str, Any] = {}
    finished = False
    for record in _stream_records(response):
        if record == "[DONE]":
            finished = True
            break
        data = _object(json.loads(record))
        kind = data.get("type")
        if not data or "error" in data or kind == "error":
            raise ModelError("MODEL_INVALID_RESPONSE")
        usage.update(_object(data.get("usage")))
        events: list[tuple[str, object]] = []
        stop: object = None
        if protocol == "anthropic":
            delta = _object(data.get("delta"))
            if kind == "message_start":
                usage.update(_object(_object(data.get("message")).get("usage")))
            elif kind == "content_block_delta":
                events = [("thinking", delta.get("thinking")), ("delta", delta.get("text"))]
            elif kind == "message_delta":
                stop = delta.get("stop_reason")
            elif kind == "message_stop":
                finished = True
        elif protocol == "gemini":
            usage.update(_object(data.get("usageMetadata")))
            candidate = _first(data.get("candidates"))
            stop = candidate.get("finishReason")
            parts = _object(candidate.get("content")).get("parts")
            if isinstance(parts, list):
                events = [
                    ("thinking" if part.get("thought") is True else "delta", part.get("text"))
                    for part in parts if isinstance(part, dict)
                ]
        elif protocol == "ollama" and "message" in data:
            message = _object(data["message"])
            events = [("thinking", message.get("thinking")), ("delta", message.get("content"))]
            if data.get("done") is True:
                finished = True
                stop = data.get("done_reason")
                usage.update(prompt_tokens=data.get("prompt_eval_count"), completion_tokens=data.get("eval_count"))
        else:
            choice = _first(data.get("choices"))
            delta = _object(choice.get("delta"))
            events = [("thinking", delta.get("reasoning_content")), ("delta", delta.get("content"))]
            stop = choice.get("finish_reason")
        if stop in ("length", "max_tokens", "MAX_TOKENS"):
            raise ModelError("MODEL_OUTPUT_TRUNCATED")
        if stop and protocol != "anthropic":
            finished = True
        for event, content in events:
            if isinstance(content, str) and content:
                if event == "delta":
                    chunks.append(content)
                if on_event is not None:
                    on_event({"event": event, "text": content})
    if not chunks or not finished:
        raise ModelError("MODEL_INVALID_RESPONSE")
    usage_key = "usageMetadata" if protocol == "gemini" else "usage"
    return ProviderOutput("".join(chunks), *normalize_usage({usage_key: usage}))


def _extract_text(provider_type: str, data: dict[str, object]) -> str:
    if provider_type == "anthropic":
        if data.get("stop_reason") == "max_tokens":
            raise ModelError("MODEL_OUTPUT_TRUNCATED")
        blocks = data.get("content")
        if not isinstance(blocks, list):
            raise ModelError("MODEL_INVALID_RESPONSE")
        parts = [
            b["text"]
            for b in blocks
            if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str)
        ]
        if not parts:
            raise ModelError("MODEL_INVALID_RESPONSE")
        return "".join(parts)

    if provider_type == "gemini":
        cands = data.get("candidates")
        if not isinstance(cands, list) or not cands or not isinstance(cands[0], dict):
            raise ModelError("MODEL_INVALID_RESPONSE")
        if cands[0].get("finishReason") == "MAX_TOKENS":
            raise ModelError("MODEL_OUTPUT_TRUNCATED")
        content = cands[0].get("content")
        parts_list = content.get("parts") if isinstance(content, dict) else None
        if not isinstance(parts_list, list):
            raise ModelError("MODEL_INVALID_RESPONSE")
        texts = [p["text"] for p in parts_list if isinstance(p, dict) and isinstance(p.get("text"), str)]
        if not texts:
            raise ModelError("MODEL_INVALID_RESPONSE")
        return "".join(texts)

    choices = data.get("choices")
    if not isinstance(choices, list) or len(choices) != 1 or not isinstance(choices[0], dict):
        raise ModelError("MODEL_INVALID_RESPONSE")
    choice = choices[0]
    if choice.get("finish_reason") == "length":
        raise ModelError("MODEL_OUTPUT_TRUNCATED")
    msg = choice.get("message")
    if not isinstance(msg, dict) or not isinstance(msg.get("content"), str):
        raise ModelError("MODEL_INVALID_RESPONSE")
    return msg["content"]
