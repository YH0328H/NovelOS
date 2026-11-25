"""Creative planning rules; no provider, persistence or Canon mutation dependencies."""

from dataclasses import dataclass, replace
from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID, uuid4


class Classification(StrEnum):
    EXPLICIT = "EXPLICIT"
    INFERRED = "INFERRED"
    OPEN = "OPEN"
    CONSTRAINT = "CONSTRAINT"


class BlueprintStatus(StrEnum):
    DRAFT = "DRAFT"
    PROPOSED = "PROPOSED"
    CONFIRMED = "CONFIRMED"
    SUPERSEDED = "SUPERSEDED"
    ARCHIVED = "ARCHIVED"


class Disposition(StrEnum):
    AVAILABLE = "AVAILABLE"
    PARKED = "PARKED"
    REJECTED = "REJECTED"


def _text(value: str, limit: int = 8192) -> str:
    if not value.strip() or len(value) > limit or "\0" in value:
        raise ValueError("Expected bounded nonempty creative text")
    return value


@dataclass(frozen=True, slots=True)
class IntentInput:
    content: str
    classification: Classification
    source_text: str
    confidence: float

    def __post_init__(self) -> None:
        _text(self.content)
        _text(self.source_text)
        if not isinstance(self.classification, Classification) or not 0 <= self.confidence <= 1:
            raise ValueError("Invalid intent classification or confidence")
        if (
            self.classification in (Classification.EXPLICIT, Classification.CONSTRAINT)
            and self.content != self.source_text
        ):
            raise ValueError("Author statements must retain their verbatim wording")


@dataclass(frozen=True, slots=True)
class IntentItem:
    id: UUID
    input: IntentInput
    created_at: datetime


@dataclass(frozen=True, slots=True)
class DirectionInput:
    title: str
    premise: str
    potential: str
    risks: tuple[str, ...]
    questions: tuple[str, ...]
    intent_ids: tuple[UUID, ...]

    def __post_init__(self) -> None:
        _text(self.title, 160)
        _text(self.premise)
        _text(self.potential)
        if len(self.risks) > 12 or len(self.questions) > 12 or not self.risks:
            raise ValueError("Invalid direction risks or questions")
        for item in (*self.risks, *self.questions):
            _text(item, 1024)
        if not self.intent_ids or len(set(self.intent_ids)) != len(self.intent_ids):
            raise ValueError("Direction must reference distinct intent items")


@dataclass(frozen=True, slots=True)
class Direction:
    id: UUID
    input: DirectionInput
    generation: int
    disposition: Disposition = Disposition.AVAILABLE


@dataclass(frozen=True, slots=True)
class IntentAnchor:
    id: UUID
    intent_id: UUID
    direction_ids: tuple[UUID, ...]


@dataclass(frozen=True, slots=True)
class BlueprintReplacement:
    id: UUID
    version: int


@dataclass(frozen=True, slots=True)
class Blueprint:
    id: UUID
    author_id: UUID
    project_id: UUID
    branch_id: UUID
    source_text: str
    created_at: datetime
    updated_at: datetime
    version: int = 1
    status: BlueprintStatus = BlueprintStatus.DRAFT
    intents: tuple[IntentItem, ...] = ()
    directions: tuple[Direction, ...] = ()
    generation: int = 0
    selected: tuple[UUID, ...] = ()
    confirmed_text: str | None = None
    confirmed_at: datetime | None = None
    anchors: tuple[IntentAnchor, ...] = ()
    replacement: BlueprintReplacement | None = None

    @classmethod
    def create(cls, author: UUID, project: UUID, branch: UUID, text: str) -> "Blueprint":
        now = datetime.now(UTC)
        return cls(uuid4(), author, project, branch, _text(text, 32_768), now, now)

    def _check(self, actor: UUID, expected: int) -> None:
        if actor != self.author_id:
            raise PermissionError("Blueprint belongs to another author")
        if expected != self.version:
            raise ValueError("Stale blueprint revision")

    def analyze(self, actor: UUID, expected: int, inputs: tuple[IntentInput, ...]) -> "Blueprint":
        self._check(actor, expected)
        if self.status is not BlueprintStatus.DRAFT or not 1 <= len(inputs) <= 64:
            raise ValueError("Expected a draft blueprint and bounded intent analysis")
        now = datetime.now(UTC)
        if any(item.source_text not in self.source_text for item in inputs):
            raise ValueError("Intent source must match original author input")
        return replace(
            self,
            intents=tuple(IntentItem(uuid4(), item, now) for item in inputs),
            version=self.version + 1,
            updated_at=now,
        )

    def propose(
        self, actor: UUID, expected: int, inputs: tuple[DirectionInput, ...]
    ) -> "Blueprint":
        self._check(actor, expected)
        if self.status not in (BlueprintStatus.DRAFT, BlueprintStatus.PROPOSED):
            raise ValueError("Blueprint cannot accept directions in its current state")
        known = {item.id for item in self.intents}
        if not 2 <= len(inputs) <= 4 or any(not set(item.intent_ids) <= known for item in inputs):
            raise ValueError("Expected two to four directions grounded in this blueprint")
        generation = self.generation + 1
        directions = tuple(Direction(uuid4(), item, generation) for item in inputs)
        return replace(
            self,
            status=BlueprintStatus.PROPOSED,
            generation=generation,
            directions=(*self.directions, *directions),
            version=self.version + 1,
            updated_at=datetime.now(UTC),
        )

    def dispose(
        self, actor: UUID, expected: int, direction: UUID, action: Disposition
    ) -> "Blueprint":
        self._check(actor, expected)
        item = next((entry for entry in self.directions if entry.id == direction), None)
        if (
            self.status is not BlueprintStatus.PROPOSED
            or item is None
            or item.generation != self.generation
            or item.disposition is Disposition.REJECTED
            or not isinstance(action, Disposition)
            or item.disposition is action
        ):
            raise ValueError("Invalid direction disposition")
        return replace(
            self,
            directions=tuple(
                replace(entry, disposition=action) if entry.id == direction else entry
                for entry in self.directions
            ),
            version=self.version + 1,
            updated_at=datetime.now(UTC),
        )

    def confirm(
        self, actor: UUID, expected: int, selected: tuple[UUID, ...], text: str
    ) -> "Blueprint":
        self._check(actor, expected)
        if (
            self.status is not BlueprintStatus.PROPOSED
            or not selected
            or len(set(selected)) != len(selected)
        ):
            raise ValueError("Expected distinct proposed directions")
        allowed = {
            entry.id: entry
            for entry in self.directions
            if entry.generation == self.generation and entry.disposition is Disposition.AVAILABLE
        }
        if not set(selected) <= allowed.keys():
            raise ValueError("Selected direction is unavailable")
        now = datetime.now(UTC)
        anchors = []
        for intent in self.intents:
            sources = tuple(key for key in selected if intent.id in allowed[key].input.intent_ids)
            if sources or intent.input.classification is Classification.CONSTRAINT:
                anchors.append(IntentAnchor(uuid4(), intent.id, sources))
        return replace(
            self,
            status=BlueprintStatus.CONFIRMED,
            selected=selected,
            confirmed_text=_text(text, 32_768),
            confirmed_at=now,
            anchors=tuple(anchors),
            version=self.version + 1,
            updated_at=now,
        )

    def archive(self, actor: UUID, expected: int) -> "Blueprint":
        self._check(actor, expected)
        if self.status is BlueprintStatus.ARCHIVED:
            raise ValueError("Blueprint is already archived")
        return replace(
            self,
            status=BlueprintStatus.ARCHIVED,
            version=self.version + 1,
            updated_at=datetime.now(UTC),
        )

    def supersede(self, actor: UUID, expected: int, successor: "Blueprint") -> "Blueprint":
        self._check(actor, expected)
        if (
            self.status is not BlueprintStatus.CONFIRMED
            or successor.status is not BlueprintStatus.CONFIRMED
            or self.id == successor.id
            or (self.author_id, self.project_id, self.branch_id)
            != (successor.author_id, successor.project_id, successor.branch_id)
        ):
            raise ValueError("Expected distinct confirmed blueprints in the same branch")
        return replace(
            self,
            status=BlueprintStatus.SUPERSEDED,
            replacement=BlueprintReplacement(successor.id, successor.version),
            version=self.version + 1,
            updated_at=datetime.now(UTC),
        )
