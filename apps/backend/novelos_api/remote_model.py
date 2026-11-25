"""Author-selected Chat Completions provider; credentials never leave the pipe service."""

import json
import re
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from urllib.parse import urlsplit

from novelos_api.model_gateway import (
    GenerationRequest,
    ModelError,
    ModelGateway,
    ModelRateLimited,
    ProviderOutput,
)

_MAX_BODY = 1024 * 1024


def _retry_after(value: str | None) -> float:
    if value is None:
        return 0
    value = value.strip()
    if re.fullmatch(r"[0-9]+", value):
        digits = value.lstrip("0")
        return float(digits or "0") if len(digits) <= 9 else float("inf")
    try:
        date = parsedate_to_datetime(value)
        if date.tzinfo is None:
            date = date.replace(tzinfo=UTC)
        return max(0, (date - datetime.now(UTC)).total_seconds())
    except (ValueError, OverflowError):
        return 0


class RemoteProvider:
    name = "chat-completions"

    def __init__(
        self,
        base_url: str,
        key: str,
        model: str,
        allow_work: bool,
        *,
        token_limit_field: str = "max_completion_tokens",
        json_mode: bool = True,
        review_model: str | None = None,
    ) -> None:
        if (
            not isinstance(base_url, str)
            or not re.fullmatch(r"[!-~]{1,512}", base_url)
            or not isinstance(key, str)
            or not re.fullmatch(r"[!-~]{1,2048}", key)
            or not isinstance(model, str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}", model)
            or (
                review_model is not None
                and (
                    not isinstance(review_model, str)
                    or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}", review_model)
                )
            )
            or type(allow_work) is not bool
            or token_limit_field not in ("max_completion_tokens", "max_tokens")
            or type(json_mode) is not bool
        ):
            raise ValueError("Invalid remote model settings")
        url = urlsplit(base_url)
        loopback = url.hostname in ("127.0.0.1", "::1")
        if (
            (url.scheme != "https" and not (url.scheme == "http" and loopback))
            or not url.hostname
            or url.port == 0
            or not re.fullmatch(r"[A-Za-z0-9.:-]+", url.hostname)
            or any(char in base_url for char in "?#\\")
            or url.username is not None
            or not re.fullmatch(r"[A-Za-z0-9_./~-]*", url.path)
            or any(part in (".", "..") for part in url.path.split("/"))
        ):
            raise ValueError("Invalid model endpoint; use HTTPS or loopback HTTP")
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.allow_work = allow_work
        self.token_limit_field = token_limit_field
        self.json_mode = json_mode
        self.review_model = review_model
        self._key = key
        self._url = url

    def settings(self) -> dict:
        return {
            "baseUrl": self.base_url,
            "model": self.model,
            "allowWork": self.allow_work,
            **(
                {"tokenLimitField": self.token_limit_field}
                if self.token_limit_field != "max_completion_tokens"
                else {}
            ),
            **({"jsonMode": False} if not self.json_mode else {}),
            **({"reviewModel": self.review_model} if self.review_model is not None else {}),
        }

    def reviewer(self) -> "RemoteProvider":
        if self.review_model is None or self.review_model == self.model:
            return self
        return RemoteProvider(
            self.base_url,
            self._key,
            self.review_model,
            self.allow_work,
            token_limit_field=self.token_limit_field,
            json_mode=self.json_mode,
        )

    def generate(self, request: GenerationRequest) -> ProviderOutput:
        payload = json.dumps(
            {
                "model": self.model,
                "messages": [
                    {
                        "role": "system",
                        "content": request.instruction
                        + "\nReturn JSON matching: "
                        + json.dumps(request.schema, ensure_ascii=False),
                    },
                    {"role": "user", "content": request.input_text},
                ],
                self.token_limit_field: request.max_output_tokens,
                **({"response_format": {"type": "json_object"}} if self.json_mode else {}),
                "stream": False,
            },
            ensure_ascii=False,
        ).encode()
        url = self._url
        assert url.hostname is not None
        transport = HTTPSConnection if url.scheme == "https" else HTTPConnection
        conn = transport(url.hostname, url.port, timeout=request.connection_timeout(30))
        try:
            conn.request(
                "POST",
                url.path.rstrip("/") + "/chat/completions",
                payload,
                {
                    "Authorization": "Bearer " + self._key,
                    "Content-Type": "application/json",
                },
            )
            with conn.getresponse() as response:
                if response.status in (401, 403):
                    raise ModelError("MODEL_AUTH")
                if response.status == 429:
                    raise ModelRateLimited(_retry_after(response.getheader("Retry-After")))
                if response.status != 200:
                    raise ModelError("Remote model rejected the request")
                raw = response.read(_MAX_BODY + 1)
                if len(raw) > _MAX_BODY:
                    raise ModelError("Remote response exceeds the size limit")
                data = json.loads(raw)
        except (OSError, HTTPException, ValueError, RecursionError) as exc:
            request.connection_timeout(30)
            raise ModelError("Remote model service unavailable or invalid") from exc
        finally:
            conn.close()

        if (
            isinstance(data, dict)
            and isinstance(choices := data.get("choices"), list)
            and len(choices) == 1
            and isinstance(choice := choices[0], dict)
            and choice.get("finish_reason") == "length"
        ):
            raise ModelError("MODEL_OUTPUT_TRUNCATED")
        if (
            not isinstance(data, dict)
            or not isinstance(choices := data.get("choices"), list)
            or len(choices) != 1
            or not isinstance(choice := choices[0], dict)
            or choice.get("finish_reason") != "stop"
            or not isinstance(message := choice.get("message"), dict)
            or message.get("role") != "assistant"
            or message.get("tool_calls")
            or message.get("function_call")
            or message.get("refusal")
            or not isinstance(content := message.get("content"), str)
        ):
            raise ModelError("Remote model returned an incomplete or unexpected response")
        usage = data.get("usage")

        def tokens(key: str) -> int | None:
            value = usage.get(key) if isinstance(usage, dict) else None
            return value if type(value) is int and value >= 0 else None

        return ProviderOutput(content, tokens("prompt_tokens"), tokens("completion_tokens"))

    def test(self) -> dict[str, str]:
        raw, _ = ModelGateway(self).generate(
            GenerationRequest(
                'Output exactly {"connected":true} as JSON.',
                "Connection check. No project data is included.",
                {
                    "type": "object",
                    "properties": {"connected": {"const": True}},
                    "required": ["connected"],
                    "additionalProperties": False,
                },
                max_output_tokens=128,
            )
        )
        try:
            result = json.loads(raw)
        except (ValueError, RecursionError) as exc:
            raise ModelError("MODEL_INVALID_RESPONSE") from exc
        if (
            not isinstance(result, dict)
            or set(result) != {"connected"}
            or result["connected"] is not True
        ):
            raise ModelError("MODEL_INVALID_RESPONSE")
        return {"model": self.model}
