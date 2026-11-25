"""Budgeted chapter planning context; draft sources never imply Canon authority."""

from collections import OrderedDict
from collections.abc import Hashable, Iterable
from copy import deepcopy
from dataclasses import asdict, dataclass
from hashlib import sha256
from json import dumps
from os import getenv
from threading import Lock
from typing import TypedDict
from uuid import UUID

from novelos_api.story_domain import MEDIA_REFERENCE, StoryDraft


class RequiredContextTooLarge(ValueError):
    pass


class ChapterContext(TypedDict):
    components: list[dict[str, object]]
    manifest: dict[str, object]


class VersionConflict(TypedDict):
    kind: str
    entity_id: str
    canon_version: int
    draft_version: int


def version_conflicts_for_sources(
    context: ChapterContext, sources: list[dict[str, object]]
) -> list[dict]:
    raw_conflicts = context["manifest"].get("conflicts")
    conflicts = raw_conflicts if isinstance(raw_conflicts, list) else []
    by_entity = {item["entity_id"]: item for item in conflicts if isinstance(item, dict)}
    return [
        {
            "source": index,
            "canon_version": conflict["canon_version"],
            "draft_version": conflict["draft_version"],
        }
        for index, source in enumerate(sources)
        if source["authority"] == "applied_canon"
        and (conflict := by_entity.get(source.get("entity_id"))) is not None
    ]


@dataclass(frozen=True, slots=True)
class ChapterSource:
    id: UUID
    version: int
    updated_at: str
    draft: StoryDraft
    layer: str
    reason: str
    unknown_to_viewpoint: bool = False


@dataclass(frozen=True, slots=True)
class CanonSource:
    id: UUID
    version: int
    updated_at: str
    text: str
    entity_id: UUID | None = None
    title: str = ""
    unknown_to_viewpoint: bool = False


@dataclass(frozen=True, slots=True)
class HistoricalSource:
    id: UUID
    version: int
    updated_at: str
    chapter_version: int
    title: str
    excerpt: str
    truncated: bool
    canonical: bool = False


@dataclass(frozen=True, slots=True)
class ResearchSource:
    id: UUID
    version: int
    updated_at: str
    title: str
    citation: str
    excerpt: str
    confidence: int | None
    pack_id: str | None = None
    pack_version: int | None = None


@dataclass(frozen=True, slots=True)
class MemorySource:
    id: UUID
    version: int
    updated_at: str
    text: str


@dataclass(frozen=True, slots=True)
class StyleSource:
    id: UUID
    version: int
    updated_at: str
    profile: str
    text: str


@dataclass(frozen=True, slots=True)
class BlueprintSource:
    id: UUID
    version: int
    updated_at: str
    text: str


type WritingSource = (
    ChapterSource
    | CanonSource
    | HistoricalSource
    | ResearchSource
    | MemorySource
    | StyleSource
    | BlueprintSource
)


def _encode(value: object) -> bytes:
    return dumps(
        value, default=str, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode()


def _source_key(source: WritingSource) -> Hashable:
    if not isinstance(source, ChapterSource):
        return source
    draft = source.draft
    return (
        source.id,
        source.version,
        source.updated_at,
        source.layer,
        source.reason,
        source.unknown_to_viewpoint,
        draft.kind,
        draft.title,
        draft.notes,
        draft.order,
        tuple(draft.references.items()),
    )


type CacheScope = tuple[UUID, UUID, UUID]


class ContextCache:
    """Bounded process-local memoization, after authorization and source selection."""

    def __init__(self, capacity: int = 32) -> None:
        if not 0 <= capacity <= 128:
            raise ValueError("Context cache capacity must be between 0 and 128")
        self._capacity = capacity
        self._lock = Lock()
        self._generation = 0
        self._items: OrderedDict[tuple, ChapterContext] = OrderedDict()
        self._counts: OrderedDict[CacheScope, dict[str, int]] = OrderedDict()

    def clear(self) -> None:
        with self._lock:
            self._items.clear()
            self._counts.clear()
            self._generation += 1

    def configure(self, capacity: int) -> None:
        if type(capacity) is not int or not 0 <= capacity <= 128:
            raise ValueError("Context cache capacity must be between 0 and 128")
        with self._lock:
            if self._capacity == capacity:
                return
            self._capacity = capacity
            self._generation += 1
            while len(self._items) > capacity:
                self._items.popitem(last=False)

    def invalidate(self, author: UUID, project: UUID, branch: UUID) -> None:
        with self._lock:
            for key in tuple(self._items):
                if key[:3] == (author, project, branch):
                    del self._items[key]
            self._generation += 1

    def stats(self, author: UUID, project: UUID, branch: UUID) -> dict[str, int]:
        scope = (author, project, branch)
        with self._lock:
            return {
                "capacity": self._capacity,
                "entries": sum(key[:3] == scope for key in self._items),
                "hits": 0,
                "misses": 0,
                "bypasses": 0,
                "disabledBypasses": 0,
                "oversizeBypasses": 0,
                "evictions": 0,
                **self._counts.get(scope, {}),
            }

    def _record(self, scope: CacheScope, event: str) -> None:
        counts = self._counts.setdefault(scope, {})
        counts[event] = counts.get(event, 0) + 1
        self._counts.move_to_end(scope)
        if len(self._counts) > 128:
            self._counts.popitem(last=False)

    def compile(
        self,
        author: UUID,
        project: UUID,
        branch: UUID,
        sources: Iterable[WritingSource],
        byte_budget: int,
        conflicts: Iterable[VersionConflict],
        *,
        for_review: bool,
        withheld_facts: int | None = None,
    ) -> ChapterContext:
        selected, differences = tuple(sources), tuple(conflicts)
        scope = (author, project, branch)
        # Large candidate sets can be compiled without retaining their source text in the cache.
        if len(selected) > 64 or sum(_text_size(source) for source in selected) > 128 * 1024:
            with self._lock:
                self._record(scope, "bypasses")
                self._record(scope, "oversizeBypasses" if self._capacity else "disabledBypasses")
            return compile_context(
                project, branch, selected, byte_budget, differences, withheld_facts=withheld_facts
            )
        key = (
            author,
            project,
            branch,
            byte_budget,
            for_review,
            withheld_facts,
            tuple(_source_key(source) for source in selected),
            tuple(tuple(entry.items()) for entry in differences),
        )
        with self._lock:
            generation = self._generation
            enabled = self._capacity > 0
            cached = self._items.get(key) if enabled else None
            self._record(
                scope, "bypasses" if not enabled else "hits" if cached is not None else "misses"
            )
            if not enabled:
                self._record(scope, "disabledBypasses")
            if cached is not None:
                self._items.move_to_end(key)
        if cached is not None:
            return deepcopy(cached)
        result = compile_context(
            project, branch, selected, byte_budget, differences, withheld_facts=withheld_facts
        )
        if not enabled:
            return result
        snapshot = deepcopy(result)
        with self._lock:
            if generation == self._generation:
                self._items[key] = snapshot
                self._items.move_to_end(key)
                if len(self._items) > self._capacity:
                    evicted, _ = self._items.popitem(last=False)
                    self._record(evicted[:3], "evictions")
        return result


def _text_size(source: WritingSource) -> int:
    if isinstance(source, ChapterSource):
        return len(source.draft.title) + len(source.draft.notes)
    if isinstance(source, ResearchSource):
        return len(source.title) + len(source.citation) + len(source.excerpt)
    if isinstance(source, HistoricalSource):
        return len(source.title) + len(source.excerpt)
    return len(source.text)


def default_cache_capacity() -> int:
    try:
        return min(128, max(0, int(getenv("NOVELOS_CONTEXT_CACHE_CAPACITY", "32"))))
    except ValueError:
        return 32


context_cache = ContextCache(default_cache_capacity())


def compile_context(
    project: UUID,
    branch: UUID,
    sources: Iterable[WritingSource],
    byte_budget: int,
    conflicts: Iterable[VersionConflict] = (),
    *,
    withheld_facts: int | None = None,
) -> ChapterContext:
    components: list[dict[str, object]] = []
    omitted: list[dict[str, object]] = []
    used = 2  # JSON array delimiters
    for source in sources:
        content: dict[str, object]
        if isinstance(source, CanonSource):
            layer, authority, reason = "L1", "applied_canon", "project_core"
            content = {"text": source.text}
            required = source.entity_id is None
            if source.entity_id is not None:
                reason = "entity_canon"
                content["title"] = source.title
        elif isinstance(source, HistoricalSource):
            layer, authority, reason = "L4", "branch_draft", "prior_manuscript"
            if source.canonical:
                authority, reason = "applied_canon", "prior_canon"
            content = {
                "title": source.title,
                "excerpt": source.excerpt,
                "truncated": source.truncated,
            }
            required = False
        elif isinstance(source, StyleSource):
            layer, authority, reason = "L2", "author_style", "style_profile"
            content = {"text": source.text, "profile": source.profile}
            required = True
        elif isinstance(source, BlueprintSource):
            layer, authority, reason = "L2", "author_plan", "confirmed_blueprint"
            content = {"text": source.text}
            required = True
        elif isinstance(source, MemorySource):
            layer, authority, reason = "L2", "applied_memory", "branch_memory"
            content = {"text": source.text}
            required = False
        elif isinstance(source, ResearchSource):
            layer, authority, reason = "L4", "verified_research", "related_research"
            content = {
                "title": source.title,
                "citation": source.citation,
                "excerpt": source.excerpt,
                "confidence": source.confidence,
            }
            required = False
        else:
            layer, authority, reason = source.layer, "branch_draft", source.reason
            content = _source_content(source.draft)
            required = reason == "target_chapter"
        reference: dict[str, object] = {
            "source_id": str(source.id),
            "source_version": source.version,
            "updated_at": source.updated_at,
            "layer": layer,
            "authority": authority,
            "reason": reason,
        }
        if isinstance(source, HistoricalSource):
            reference["chapter_version"] = source.chapter_version
        if isinstance(source, ResearchSource) and source.pack_id is not None:
            reference.update(pack_id=source.pack_id, pack_version=source.pack_version)
        if isinstance(source, CanonSource) and source.entity_id is not None:
            reference["entity_id"] = str(source.entity_id)
        if isinstance(source, (CanonSource, ChapterSource)) and source.unknown_to_viewpoint:
            reference["unknown_to_viewpoint"] = True
        component = {**reference, "content": content}
        size = len(_encode(component)) + bool(components)
        if used + size > byte_budget:
            if required:
                raise RequiredContextTooLarge(
                    "Required Canon and chapter exceed the context budget"
                )
            omitted.append({**reference, "omission": "budget"})
        else:
            components.append(component)
            used += size
    fingerprint: list = [project, branch, components, omitted]
    differences = list(conflicts)
    if differences:
        fingerprint.append(differences)
    manifest = {
        "project_id": str(project),
        "branch_id": str(branch),
        "byte_budget": byte_budget,
        "bytes_used": used,
        "omitted": omitted,
    }
    if differences:
        manifest["conflicts"] = differences
    if withheld_facts is not None:
        manifest["viewpoint"] = {"withheld_facts": withheld_facts}
        fingerprint.append(manifest["viewpoint"])
    manifest["version_fingerprint"] = sha256(_encode(fingerprint)).hexdigest()
    return {"components": components, "manifest": manifest}


def _source_content(draft: StoryDraft) -> dict[str, object]:
    content = asdict(draft)
    content["references"] = {
        key: [str(item) for item in ids]
        for key, ids in draft.references.items()
        if key != MEDIA_REFERENCE
    }
    return content
