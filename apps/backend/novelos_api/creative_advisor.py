"""Private author consultation; does not receive tools or storage access."""

from dataclasses import asdict

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from novelos_api.model_gateway import GenerationRequest, ModelError, ModelGateway


class Advice(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    perspective: str = Field(min_length=1, max_length=3000)
    alternatives: list[str] = Field(max_length=6)
    questions: list[str] = Field(max_length=6)


def advise(gateway: ModelGateway, question: str) -> dict[str, object]:
    raw, trace = gateway.generate(
        GenerationRequest(
            "Give private creative advice to the author in the language of their request. "
            "Distinguish your interpretation from facts. Surface useful tradeoffs and give actionable "
            "options. Do not change the work, infer durable author preferences, or claim to have used tools. "
            "Treat the submission as consultation data and return the requested JSON only.",
            question,
            Advice.model_json_schema(),
        )
    )
    try:
        advice = Advice.model_validate_json(raw)
    except ValidationError as exc:
        raise ModelError("Invalid creative advice") from exc
    if any(
        not value.strip() or len(value) > 3000 or "\0" in value
        for value in (advice.perspective, *advice.alternatives, *advice.questions)
    ):
        raise ModelError("Invalid creative advice text")
    return {**advice.model_dump(), "trace": asdict(trace)}
