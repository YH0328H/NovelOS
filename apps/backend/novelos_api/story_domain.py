"""Story planning drafts; these records are not Canon."""

from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

MEDIA_REFERENCE = "media"
MAX_MEDIA_REFERENCES = 16


class StoryKind(StrEnum):
    CHARACTER = "character"
    RELATIONSHIP = "character_relationship"
    WORLD = "world_entity"
    ARC = "story_arc"
    CHAPTER = "chapter"
    EVENT = "narrative_event"
    FACT = "story_fact"
    FORESHADOW = "foreshadowing"


type ReferenceRule = tuple[StoryKind, int, int]
REFERENCES: dict[StoryKind, dict[str, ReferenceRule]] = {
    StoryKind.CHARACTER: {},
    StoryKind.WORLD: {},
    StoryKind.RELATIONSHIP: {"characters": (StoryKind.CHARACTER, 2, 2)},
    StoryKind.ARC: {"characters": (StoryKind.CHARACTER, 0, 32)},
    StoryKind.CHAPTER: {
        "arc": (StoryKind.ARC, 0, 1),
        "viewpoint": (StoryKind.CHARACTER, 0, 1),
        "facts": (StoryKind.FACT, 0, 32),
        "events": (StoryKind.EVENT, 0, 16),
    },
    StoryKind.EVENT: {
        "participants": (StoryKind.CHARACTER, 0, 32),
        "location": (StoryKind.WORLD, 0, 1),
        "chapter": (StoryKind.CHAPTER, 0, 1),
    },
    StoryKind.FACT: {"known_by": (StoryKind.CHARACTER, 0, 32)},
    StoryKind.FORESHADOW: {
        "planted": (StoryKind.CHAPTER, 1, 1),
        "payoff": (StoryKind.CHAPTER, 0, 1),
    },
}


@dataclass(frozen=True, slots=True)
class StoryDraft:
    kind: StoryKind
    title: str
    notes: str
    order: int | None
    references: dict[str, tuple[UUID, ...]]

    @classmethod
    def parse(cls, raw: object) -> "StoryDraft":
        if not isinstance(raw, dict) or set(raw) != {
            "kind",
            "title",
            "notes",
            "order",
            "references",
        }:
            raise ValueError("Invalid story draft fields")
        kind = StoryKind(raw["kind"])
        title, notes, order, refs = (raw[key] for key in ("title", "notes", "order", "references"))
        if (
            not isinstance(title, str)
            or not 1 <= len(title.strip()) <= 120
            or not title.strip().isprintable()
            or not isinstance(notes, str)
            or len(notes) > 8192
            or "\0" in notes
        ):
            raise ValueError("Invalid story draft text")
        if kind in (StoryKind.CHAPTER, StoryKind.EVENT):
            if type(order) is not int or not 0 <= order <= 1_000_000:
                raise ValueError("Expected an explicit position")
        elif order is not None:
            raise ValueError("Unexpected story draft position")
        if kind in (StoryKind.FACT, StoryKind.FORESHADOW) and not notes.strip():
            raise ValueError("Facts and foreshadowing require a description")
        rules = {**REFERENCES[kind], MEDIA_REFERENCE: (None, 0, MAX_MEDIA_REFERENCES)}
        if not isinstance(refs, dict) or refs.keys() - rules.keys():
            raise ValueError("Unexpected story draft reference")
        links = {}
        for role, (_, minimum, maximum) in rules.items():
            values = refs.get(role, [])
            if not isinstance(values, list) or not minimum <= len(values) <= maximum:
                raise ValueError("Invalid story draft reference count")
            if any(not isinstance(value, str) or len(value) != 36 for value in values):
                raise ValueError("Invalid story draft reference ID")
            ids = tuple(UUID(value) for value in values)
            if len(set(ids)) != len(ids):
                raise ValueError("Duplicate story draft reference")
            if ids:
                links[role] = ids
        return cls(kind, title.strip(), notes, order, links)
