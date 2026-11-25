"""Explicitly configured, local-only Ollama generation adapter."""

import json
import re
from http.client import HTTPConnection, HTTPException

from novelos_api.model_gateway import GenerationRequest, ModelError, ProviderOutput

_MAX_BODY = 1024 * 1024
_MODEL = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}")


def _local_name(name: object) -> bool:
    return isinstance(name, str) and bool(_MODEL.fullmatch(name)) and "cloud" not in name.casefold()


def _request(
    method: str,
    path: str,
    *,
    port: int,
    timeout: float,
    request: GenerationRequest | None = None,
    body: bytes | None = None,
) -> object:
    conn = HTTPConnection(
        "127.0.0.1", port, timeout=request.connection_timeout(timeout) if request else timeout
    )
    try:
        conn.request(method, path, body, {"Content-Type": "application/json"})
        with conn.getresponse() as response:
            if response.status != 200:
                raise ModelError("Local model service rejected the request")
            raw = response.read(_MAX_BODY + 1)
            if len(raw) > _MAX_BODY:
                raise ModelError("Local model response exceeds the size limit")
            return json.loads(raw)
    except (OSError, HTTPException, ValueError, RecursionError) as exc:
        if request is not None:
            request.connection_timeout(timeout)
        raise ModelError("Local model service unavailable or invalid") from exc
    finally:
        conn.close()


def installed_models(
    *, port: int = 11434, timeout: float = 2, request: GenerationRequest | None = None
) -> list[str]:
    tags = _request("GET", "/api/tags", port=port, timeout=timeout, request=request)
    models = tags.get("models") if isinstance(tags, dict) else None
    if not isinstance(models, list):
        raise ModelError("Invalid local model catalog")
    return sorted(
        {
            item["name"]
            for item in models
            if isinstance(item, dict)
            and _local_name(item.get("name"))
            and not item.get("remote_model")
            and not item.get("remote_host")
            and type(item.get("size")) is int
            and item["size"] > 0
        }
    )


class OllamaProvider:
    name = "ollama"

    def __init__(self, model: str, *, port: int = 11434, timeout: float = 30) -> None:
        if not _local_name(model):
            raise ValueError("Invalid local model name")
        if not (1 <= port <= 65535 and 0 < timeout <= 120):
            raise ValueError("Expected a local model and bounded connection settings")
        # The operator must run a trusted Ollama server with cloud disabled.
        self.model = model
        self._port = port
        self._timeout = timeout

    def generate(self, request: GenerationRequest) -> ProviderOutput:
        if self.model not in installed_models(
            port=self._port, timeout=self._timeout, request=request
        ):
            raise ModelError("MODEL_LOCAL_NOT_INSTALLED")
        payload = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": request.instruction},
                {"role": "user", "content": request.input_text},
            ],
            "stream": False,
            "format": request.schema,
            "options": {"num_predict": request.max_output_tokens},
        }
        data = _request(
            "POST",
            "/api/chat",
            port=self._port,
            timeout=self._timeout,
            request=request,
            body=json.dumps(payload).encode(),
        )
        if isinstance(data, dict) and data.get("done_reason") == "length":
            raise ModelError("MODEL_OUTPUT_TRUNCATED")
        if (
            not isinstance(data, dict)
            or data.get("model") != self.model
            or data.get("done") is not True
            or data.get("done_reason") != "stop"
            or not isinstance(message := data.get("message"), dict)
            or message.get("role") != "assistant"
            or message.get("tool_calls")
            or not isinstance(content := message.get("content"), str)
        ):
            raise ModelError("Local model returned an incomplete or unexpected response")

        def tokens(key: str) -> int | None:
            count = data.get(key)
            return count if type(count) is int and count >= 0 else None

        return ProviderOutput(content, tokens("prompt_eval_count"), tokens("eval_count"))
