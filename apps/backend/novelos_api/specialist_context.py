"""Compile the versioned inputs for an author-requested specialist task."""

from collections.abc import Sequence
from dataclasses import asdict
from hashlib import sha256
from json import dumps
from typing import Any
from uuid import UUID

from sqlalchemy import text

from novelos_api.capabilities import AgentRegistry, SkillRegistry
from novelos_api.knowledge_packs import specialist_sources
from novelos_api.model_gateway import ModelError
from novelos_api.project_domain.model import Command, Conflict, Grant, Principal
from novelos_api.research_notes import Assessment, ResearchNote, verified_references
from novelos_api.story_agents import SPECIALISTS, ResearchSource
from novelos_api.story_storage import StoryStorage


def linked_story_context(
    story: StoryStorage, actor: Principal, grant: Grant, identifier: UUID, version: int
) -> tuple[dict, ...]:
    links = story.connections(actor, grant, identifier, None, include_excerpts=True)
    if links["version"] != version:
        raise Conflict()
    return tuple(
        {**edge, "direction": direction}
        for direction in ("outgoing", "incoming")
        for edge in links[direction][:6]
    )


def specialist_snapshot(db, actor, grant, identifier: UUID, version: int, request: dict) -> dict:
    role = request["specialist"]["role"]
    story_grant = Grant(Command.READ_STORY_DRAFT, grant.project_id, grant.branch_id)
    reader = Principal(actor.author_id, frozenset({story_grant}))
    story = StoryStorage(db)
    record = story.head(reader, story_grant, identifier)
    if record["version"] != version:
        raise Conflict()
    kinds, _ = SPECIALISTS[role]
    if kinds is not None and record["kind"] not in kinds:
        raise ValueError("Incompatible specialist and story object")

    consult = Grant(Command.CONSULT_SPECIALIST, grant.project_id, grant.branch_id)
    specialist = Principal(actor.author_id, frozenset({consult}))
    definition = None
    if ref := request["specialist"].get("agent"):
        definition = AgentRegistry(db, specialist, consult).resolve(
            UUID(ref["id"]), ref["version"], for_start=True
        )
        if definition["role"] != role:
            raise ValueError("Agent definition does not match the requested role")
    skill = None
    if ref := request.get("skill"):
        skill = SkillRegistry(db, specialist, consult).bind_specialist(
            UUID(ref["id"]), ref["version"]
        )
    linked_story = (
        linked_story_context(story, reader, story_grant, identifier, version)
        if request["specialist"].get("localStoryContext")
        else ()
    )

    scope = {
        "author": str(actor.author_id),
        "project": str(grant.project_id),
        "branch": str(grant.branch_id),
    }
    research: tuple[ResearchSource, ...] = ()
    selected_pack: dict[str, Any] | None = None
    if role != "memory":
        hint = f"{record['title']}\n{request['brief']}\n{record['notes']}"
        with db.session() as session, session.begin():
            session.execute(text("BEGIN"))
            sources: Sequence[
                tuple[str, int, str, ResearchNote, Assessment, str | None, int | None]
            ]
            if ref := request.get("knowledgePack"):
                selected_pack, sources = specialist_sources(
                    session, scope, UUID(ref["id"]), ref["version"], hint
                )
                if not sources:
                    raise ModelError("WORKFLOW_KNOWLEDGE_PACK_EMPTY")
            else:
                sources = verified_references(session, scope, hint)
            research = tuple(
                ResearchSource(
                    key,
                    revision,
                    note.title,
                    note.source,
                    note.excerpt[:1200],
                    assessment.confidence,
                    pack,
                    pack_version,
                )
                for key, revision, _, note, assessment, pack, pack_version in sources
            )

    payload = {
        "record": record,
        "definition": definition,
        "research": [asdict(item) for item in research],
        "selectedPack": selected_pack,
        "role": role,
        **({"skill": skill} if skill is not None else {}),
        **({"linkedStory": linked_story} if linked_story else {}),
    }
    checksum = sha256(
        dumps(payload, ensure_ascii=False, default=str, sort_keys=True).encode()
    ).hexdigest()
    return {
        **payload,
        "manifest": {
            "kind": "specialist",
            "project_id": scope["project"],
            "branch_id": scope["branch"],
            "checksum": checksum,
            "targetId": str(identifier),
            "targetVersion": version,
            "targetTitle": record["title"],
        },
        "components": [
            {"source_id": item.id, "source_version": item.version, "title": item.title}
            for item in research
        ],
    }
