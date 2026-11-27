"""Provider-independent contract for bounded structured generation."""

import re
from dataclasses import asdict, dataclass
from json import dumps
from time import monotonic
from typing import Protocol
from uuid import UUID, uuid4

_JSON_FENCE = re.compile(r"^```(?:json)?[ \t]*\r?\n(.*?)\r?\n```$", re.DOTALL | re.IGNORECASE)


def strip_json_fence(raw: str) -> str:
    """Strip a single outer Markdown JSON code fence without extracting from surrounding prose."""
    match = _JSON_FENCE.fullmatch(raw.strip())
    return match.group(1).strip() if match is not None else raw


class ModelError(RuntimeError):
    pass


class ModelRateLimited(ModelError):
    def __init__(self, retry_after: float = 0) -> None:
        super().__init__("MODEL_RATE_LIMIT")
        self.retry_after = retry_after


type JsonObject = dict[str, object]


@dataclass(frozen=True, slots=True)
class GenerationRequest:
    instruction: str
    input_text: str
    schema: JsonObject
    max_output_tokens: int = 4096
    deadline: float | None = None

    def __post_init__(self) -> None:
        if not self.instruction or not self.input_text or not 1 <= self.max_output_tokens <= 16_384:
            raise ValueError("Invalid generation request")
        if len(self.instruction) > 8192 or len(self.input_text) > 65_536:
            raise ValueError("Generation request exceeds the input limit")

    def connection_timeout(self, limit: float) -> float:
        if self.deadline is None:
            return limit
        remaining = self.deadline - monotonic()
        if remaining <= 0:
            raise ModelError("WORKFLOW_BUDGET")
        return min(limit, remaining)


@dataclass(frozen=True, slots=True)
class ProviderOutput:
    text: str
    input_tokens: int | None = None
    output_tokens: int | None = None
    cache_read_tokens: int | None = None
    cache_write_tokens: int | None = None
    reasoning_tokens: int | None = None


def reservation_tokens(request: GenerationRequest) -> int:
    payload = asdict(request)
    del payload["deadline"]
    encoded = dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str).encode()
    return len(encoded) + 512 + request.max_output_tokens


class ModelProvider(Protocol):
    name: str
    model: str

    def generate(self, request: GenerationRequest) -> ProviderOutput: ...


@dataclass(frozen=True, slots=True)
class ModelTrace:
    id: UUID
    provider: str
    model: str
    input_tokens: int | None
    output_tokens: int | None
    elapsed_ms: int
    cache_read_tokens: int | None = None
    cache_write_tokens: int | None = None
    reasoning_tokens: int | None = None


class ModelGateway:
    def __init__(self, provider: ModelProvider) -> None:
        self._provider = provider

    def uses_provider(self, provider_type: type) -> bool:
        return type(self._provider) is provider_type

    def generate(self, request: GenerationRequest) -> tuple[str, ModelTrace]:
        call_id, started = uuid4(), monotonic()
        output = self._provider.generate(request)
        if len(output.text) > 131_072:
            raise ModelError("MODEL_INVALID_RESPONSE")
        text = strip_json_fence(output.text)
        if not text.strip():
            raise ModelError("MODEL_INVALID_RESPONSE")
        return text, ModelTrace(
            call_id,
            self._provider.name,
            self._provider.model,
            output.input_tokens,
            output.output_tokens,
            int((monotonic() - started) * 1000),
            output.cache_read_tokens,
            output.cache_write_tokens,
            output.reasoning_tokens,
        )
