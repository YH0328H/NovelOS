"""Allowlisted workspace RPC, called only by the private desktop pipe."""

from base64 import b64decode, b64encode
from collections.abc import Callable, Sequence
from dataclasses import asdict
from datetime import UTC, datetime
from hashlib import sha256
from json import dumps, loads
from os import environ
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from uuid import UUID

from alembic import command as migration
from alembic.config import Config
from sqlalchemy import URL, text
from sqlalchemy.orm import Session

from novelos_api import connector_calls, creative_ecosystem, lorebook_engine
from novelos_api.analysis_outcomes import ANALYSIS_REVISION, AnalysisOutcomes
from novelos_api.capabilities import (
    AGENT_REVISION,
    CAPABILITY_REVISION,
    AgentRegistry,
    SkillRegistry,
)
from novelos_api.chapter_context import ChapterContext, context_cache
from novelos_api.chapter_continuity import check_chapter
from novelos_api.chapter_writer import WRITER_CONTEXT_BUDGET, draft_chapter, parse_task_style
from novelos_api.command_overview import contexts, model_calls, performance
from novelos_api.core.database import Database
from novelos_api.core.local_paths import native_path
from novelos_api.creative_advisor import advise
from novelos_api.creative_experience import RevisionPair, analyze
from novelos_api.creative_storage import CreativeStorage
from novelos_api.creative_suggestions import CreativeSuggestions
from novelos_api.knowledge_packs import KNOWLEDGE_REVISION, KnowledgePacks, specialist_sources
from novelos_api.mcp_catalog import discover_catalog
from novelos_api.model_gateway import ModelError, ModelGateway
from novelos_api.ollama_provider import OllamaProvider
from novelos_api.preview_history import PREVIEW_HISTORY_REVISION, PreviewHistory, history_page
from novelos_api.preview_jobs import PreviewJobs, PreviewScope
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
    Unavailable,
)
from novelos_api.project_domain.ordinary_storage import CorruptContent, OrdinaryStorage, Revision
from novelos_api.project_domain.proposals import ENTITY_CANON_REVISION, Target
from novelos_api.project_domain.recovery import DATABASE
from novelos_api.project_domain.service import ProjectStateManager
from novelos_api.research_notes import REVISION as RESEARCH_REVISION
from novelos_api.research_notes import (
    SEARCH_REVISION,
    Assessment,
    ResearchNote,
    ResearchStorage,
    verified_references,
)
from novelos_api.specialist_context import linked_story_context
from novelos_api.story_agents import SPECIALISTS, ResearchSource, evaluate_specialist, suggest
from novelos_api.story_domain import StoryKind
from novelos_api.story_storage import REVISION as STORY_REVISION
from novelos_api.story_storage import StoryStorage
from novelos_api.style_profiles import STYLE_REVISION, StyleProfiles
from novelos_api.workflow_budgets import (
    BUDGET_REVISION,
    MODEL_USAGE_REVISION,
    PUBLIC_CALLS_REVISION,
    DirectBudgetGateway,
    WorkflowBudgets,
)
from novelos_api.workflow_capabilities import CAPABILITIES, TOOLS
from novelos_api.workflow_packs import PACK_REVISION, WorkflowPacks
from novelos_api.workflow_plan import WORKFLOW_REVISION
from novelos_api.workflow_restrictions import (
    AGENT_POLICY_REVISION,
    PUBLIC_PREVIEW_CAPABILITIES,
    RESTRICTIONS_REVISION,
    SCOPED_POLICY_REVISION,
    WorkflowRestrictions,
)
from novelos_api.workflows import accepted_suggestion
from novelos_api.workspace_selection import generation_path

_PROJECT = {"projectId"}
_BRANCH = {*_PROJECT, "branchId"}
_WRITE = {"commandId", "expected"}
_BLUEPRINT = {*_BRANCH, "blueprintId"}
_CHAPTER = {*_BRANCH, "id", "version"}
ROUTES: dict[str, tuple[Command, set[str]]] = {
    "model.get": (Command.READ_MODEL_SETTINGS, set()),
    "model.localGet": (Command.READ_MODEL_SETTINGS, set()),
    "model.localDiscover": (Command.READ_MODEL_SETTINGS, set()),
    "model.localSave": (Command.CHANGE_MODEL_SETTINGS, {"model", "expected"}),
    "model.saved": (Command.READ_MODEL_SETTINGS, set()),
    "model.activate": (Command.CHANGE_MODEL_SETTINGS, {"allowWork"}),
    "model.forget": (Command.CHANGE_MODEL_SETTINGS, set()),
    "model.set": (Command.CHANGE_MODEL_SETTINGS, {"baseUrl", "key", "model", "allowWork"}),
    "model.clear": (Command.CHANGE_MODEL_SETTINGS, set()),
    "model.test": (Command.TEST_MODEL, {"confirmed"}),
    "model.presets": (Command.READ_MODEL_SETTINGS, set()),
    "model.channelList": (Command.READ_MODEL_SETTINGS, set()),
    "model.channelSave": (
        Command.CHANGE_MODEL_SETTINGS,
        {"name", "providerType", "baseUrl", "enabled", "allowWork", "cacheTemplate", "models"},
    ),
    "model.channelDelete": (Command.CHANGE_MODEL_SETTINGS, {"id"}),
    "model.fetchModels": (Command.READ_MODEL_SETTINGS, {"providerType", "baseUrl"}),
    "model.channelTest": (Command.TEST_MODEL, {"providerType", "baseUrl", "model"}),
    "model.routingSave": (Command.CHANGE_MODEL_SETTINGS, {"role"}),
    "chat.agents": (Command.READ_MODEL_SETTINGS, set()),
    "chat.threadList": (Command.READ_CAPABILITY, _BRANCH),
    "chat.threadCreate": (Command.CONSULT_SPECIALIST, {*_BRANCH, "title", "agentRole"}),
    "chat.threadFork": (Command.CONSULT_SPECIALIST, {*_BRANCH, "threadId", "upToSeq"}),
    "chat.threadRead": (Command.READ_CAPABILITY, {*_BRANCH, "threadId"}),
    "chat.threadDelete": (Command.CONSULT_SPECIALIST, {*_BRANCH, "threadId"}),
    "chat.send": (Command.CONSULT_SPECIALIST, {*_BRANCH, "threadId", "content"}),
    "chat.compact": (Command.CONSULT_SPECIALIST, {*_BRANCH, "threadId"}),
    "chat.checkpointEdit": (
        Command.CONSULT_SPECIALIST,
        {*_BRANCH, "threadId", "checkpointId", "summary"},
    ),
    "chat.approveAction": (
        Command.CONSULT_SPECIALIST,
        {*_BRANCH, "threadId", "turnId", "decision"},
    ),
    "lorebook.list": (Command.READ_CAPABILITY, _BRANCH),
    "lorebook.save": (Command.WRITE_CAPABILITY, {*_BRANCH, "title", "keys", "content"}),
    "lorebook.delete": (Command.WRITE_CAPABILITY, {*_BRANCH, "id"}),
    "lorebook.activate": (Command.READ_CAPABILITY, {*_BRANCH, "sampleText"}),
    "lorebook.progressions": (Command.READ_CAPABILITY, {*_BRANCH, "id"}),
    "writer.ghostComplete": (Command.READ_CAPABILITY, {*_BRANCH, "beforeCursor"}),
    "memgraph.atomsList": (Command.READ_CAPABILITY, _BRANCH),
    "memgraph.foreshadowingBoard": (Command.READ_CAPABILITY, _BRANCH),
    "memgraph.digestChapter": (Command.WRITE_CAPABILITY, {*_BRANCH, "chapterNum", "chapterTitle", "content"}),
    "memgraph.atomSave": (Command.WRITE_CAPABILITY, {*_BRANCH, "title", "content"}),
    "memgraph.edgesList": (Command.READ_CAPABILITY, _BRANCH),
    "memgraph.edgeSave": (
        Command.WRITE_CAPABILITY,
        {*_BRANCH, "sourceEntity", "relation", "targetEntity"},
    ),
    "memgraph.edgeInvalidate": (Command.WRITE_CAPABILITY, {*_BRANCH, "id", "validToChapter"}),
    "memgraph.recall": (Command.READ_CAPABILITY, {*_BRANCH, "seedEntities", "chapterNum"}),
    "rag.docList": (Command.READ_CAPABILITY, _BRANCH),
    "rag.docImport": (Command.WRITE_CAPABILITY, {*_BRANCH, "filename", "contentBase64"}),
    "rag.docDelete": (Command.WRITE_CAPABILITY, {*_BRANCH, "id"}),
    "rag.search": (Command.READ_CAPABILITY, {*_BRANCH, "query"}),
    "mcp.serverList": (Command.READ_CAPABILITY, _BRANCH),
    "mcp.serverSave": (Command.WRITE_CAPABILITY, {*_BRANCH, "name", "transport"}),
    "mcp.serverDelete": (Command.WRITE_CAPABILITY, {*_BRANCH, "id"}),
    "mcp.serverInspect": (Command.READ_CAPABILITY, {*_BRANCH, "id"}),
    "braindump.generate": (Command.CONSULT_SPECIALIST, {*_BRANCH, "rawIdea"}),
    "braindump.adopt": (Command.WRITE_CAPABILITY, {*_BRANCH, "items"}),
    "timeline.swimlane": (Command.READ_CAPABILITY, _BRANCH),
    "timeline.saveBeat": (Command.WRITE_CAPABILITY, {*_BRANCH, "title"}),
    "timeline.deleteBeat": (Command.WRITE_CAPABILITY, {*_BRANCH, "id"}),
    "cowork.listMounts": (Command.READ_CAPABILITY, _BRANCH),
    "cowork.mount": (Command.WRITE_CAPABILITY, {*_BRANCH, "directoryPath"}),
    "cowork.unmount": (Command.WRITE_CAPABILITY, {*_BRANCH, "id"}),
    "cowork.scan": (Command.READ_CAPABILITY, {*_BRANCH, "id"}),
    "cowork.export": (Command.WRITE_CAPABILITY, {*_BRANCH, "id"}),
    "cowork.import": (Command.WRITE_CAPABILITY, {*_BRANCH, "id", "filenames"}),
    "skills.list": (Command.READ_CAPABILITY, _BRANCH),
    "skills.importMarkdown": (Command.WRITE_CAPABILITY, {*_BRANCH, "markdown"}),
    "skills.exportMarkdown": (Command.READ_CAPABILITY, {*_BRANCH, "id"}),
    "skills.delete": (Command.WRITE_CAPABILITY, {*_BRANCH, "id"}),
    "director.dispatch": (Command.CONSULT_SPECIALIST, _BRANCH),
    "director.apply": (Command.WRITE_CAPABILITY, {*_BRANCH, "tasks"}),
    "backup.list": (Command.LIST_BACKUPS, set()),
    "backup.create": (Command.CREATE_BACKUP, set()),
    "backup.restore": (Command.RESTORE_BACKUP, {"id", "confirmed"}),
    "runtime.previewRuns": (Command.READ_PREVIEW_RUNS, _BRANCH),
    "runtime.previewHistory": (Command.READ_PREVIEW_RUNS, {*_BRANCH, "before"}),
    "runtime.cancelPreview": (Command.CANCEL_PREVIEW_RUN, {*_BRANCH, "jobId"}),
    "runtime.performance": (Command.READ_RUNTIME_PERFORMANCE, {*_BRANCH, "days"}),
    "runtime.modelCalls": (Command.READ_RUNTIME_PERFORMANCE, {*_BRANCH, "before"}),
    "runtime.contexts": (Command.READ_RUNTIME_PERFORMANCE, {*_BRANCH, "before"}),
    "runtime.capabilities": (Command.READ_CAPABILITY, _BRANCH),
    "connector.discover": (Command.WRITE_CAPABILITY, {*_BRANCH, "endpoint"}),
    "connector.call": (
        Command.WRITE_CAPABILITY,
        {*_BRANCH, "commandId", "endpoint", "name", "revision", "arguments", "confirmed"},
    ),
    "connector.history": (Command.READ_CAPABILITY, _BRANCH),
    "workflow.restrictionsRead": (Command.READ_WORKFLOW_RESTRICTIONS, _BRANCH),
    "workflow.definitionRestrictionsRead": (
        Command.READ_WORKFLOW_RESTRICTIONS,
        {*_BRANCH, "definition"},
    ),
    "workflow.definitionRestrictionsSave": (
        Command.WRITE_WORKFLOW_RESTRICTIONS,
        {*_BRANCH, "definition", "expected", "denied"},
    ),
    "workflow.scopedRestrictionsRead": (Command.READ_WORKFLOW_RESTRICTIONS, {*_BRANCH, "runId"}),
    "workflow.scopedRestrictionsSave": (
        Command.WRITE_WORKFLOW_RESTRICTIONS,
        {*_BRANCH, "runId", "level", "expected", "denied"},
    ),
    "workflow.restrictionsSave": (
        Command.WRITE_WORKFLOW_RESTRICTIONS,
        {*_BRANCH, "level", "expected", "denied"},
    ),
    "runtime.cacheRead": (Command.READ_CONTEXT_CACHE, set()),
    "runtime.cacheSave": (Command.WRITE_CONTEXT_CACHE, {"expected", "capacity"}),
    "runtime.overview": (Command.READ_COMMAND_OVERVIEW, set()),
    "budget.global.read": (Command.READ_GLOBAL_BUDGET, set()),
    "budget.global.save": (Command.WRITE_GLOBAL_BUDGET, {"expected", "dailyTokens"}),
    "budget.project.read": (Command.READ_PROJECT_BUDGET, _PROJECT),
    "budget.project.save": (Command.WRITE_PROJECT_BUDGET, {*_PROJECT, "expected", "dailyTokens"}),
    "skill.list": (Command.READ_CAPABILITY, {*_BRANCH, "after"}),
    "knowledge.list": (Command.READ_KNOWLEDGE_PACK, {*_BRANCH, "after"}),
    "knowledge.read": (Command.READ_KNOWLEDGE_PACK, {*_CHAPTER}),
    "knowledge.save": (
        Command.WRITE_KNOWLEDGE_PACK,
        {*_BRANCH, *_WRITE, "id", "name", "enabled", "members"},
    ),
    "skill.read": (Command.READ_CAPABILITY, {*_CHAPTER}),
    "skill.save": (
        Command.WRITE_CAPABILITY,
        {*_BRANCH, *_WRITE, "id", "name", "instruction", "enabled"},
    ),
    "style.read": (Command.READ_STYLE, {*_BRANCH, "layer", "chapterId", "version"}),
    "style.sourceRead": (Command.READ_STYLE, {*_CHAPTER, "chapterId"}),
    "experience.compare": (Command.READ_STORY_DRAFT, {*_BRANCH, "pairs"}),
    "style.save": (
        Command.WRITE_STYLE,
        {*_BRANCH, *_WRITE, "layer", "chapterId", "content", "frozen"},
    ),
    "advisor.start": (Command.CONSULT_ADVISOR, {*_BRANCH, "question"}),
    "advisor.poll": (Command.CONSULT_ADVISOR, {*_BRANCH, "jobId"}),
    "agent.previewStart": (Command.CONSULT_SPECIALIST, {*_CHAPTER, "role", "brief"}),
    "agent.previewPoll": (Command.CONSULT_SPECIALIST, {*_CHAPTER, "role", "jobId"}),
    "agent.definitionList": (Command.READ_CAPABILITY, {*_BRANCH, "after"}),
    "agent.definitionRead": (Command.READ_CAPABILITY, {*_CHAPTER}),
    "agent.definitionSave": (
        Command.WRITE_CAPABILITY,
        {*_BRANCH, *_WRITE, "id", "name", "instruction", "enabled", "role"},
    ),
    "agent.policyRead": (Command.READ_WORKFLOW_RESTRICTIONS, {*_BRANCH, "id"}),
    "agent.policySave": (
        Command.WRITE_WORKFLOW_RESTRICTIONS,
        {*_BRANCH, "id", "expected", "blockGeneration", "blockReview"},
    ),
    "analysis.list": (Command.READ_ANALYSIS, {*_BRANCH, "after"}),
    "analysis.read": (Command.READ_ANALYSIS, {*_BRANCH, "id"}),
    "analysis.save": (Command.SAVE_ANALYSIS, {*_CHAPTER, "jobId"}),
    "analysis.saveWorkflow": (Command.SAVE_ANALYSIS, {*_BRANCH, "runId"}),
    "workflow.list": (Command.READ_WORKFLOW, _BRANCH),
    "workflow.analysisList": (Command.READ_WORKFLOW, {*_BRANCH, "after"}),
    "workflow.catalog": (Command.READ_WORKFLOW, _BRANCH),
    "workflowPack.list": (Command.READ_WORKFLOW_PACK, {*_BRANCH, "after"}),
    "workflowPack.read": (Command.READ_WORKFLOW_PACK, {*_CHAPTER}),
    "workflowPack.save": (
        Command.WRITE_WORKFLOW_PACK,
        {*_BRANCH, *_WRITE, "id", "name", "enabled", "graph"},
    ),
    "workflow.read": (Command.READ_WORKFLOW, {*_BRANCH, "runId"}),
    "workflow.start": (
        Command.CONTROL_WORKFLOW,
        {*_BRANCH, "commandId", "id", "version", "brief", "tokens", "seconds"},
    ),
    "workflow.control": (Command.CONTROL_WORKFLOW, {*_BRANCH, "commandId", "runId", "action"}),
    "research.search": (Command.READ_RESEARCH, {*_BRANCH, "query", "after"}),
    "research.topicSearch": (Command.READ_RESEARCH, {*_BRANCH, "query", "after"}),
    "research.read": (Command.READ_RESEARCH, {*_BRANCH, "id", "version"}),
    "research.head": (Command.READ_RESEARCH, {*_BRANCH, "id"}),
    "research.derivatives": (Command.READ_RESEARCH, {*_BRANCH, "id", "version", "after"}),
    "research.review": (Command.READ_RESEARCH, {*_BRANCH, "id", "version"}),
    "research.reviewQueue": (Command.READ_RESEARCH, {*_BRANCH, "category", "after"}),
    "research.split": (Command.WRITE_RESEARCH, {*_BRANCH, *_WRITE, "id", "boundary", "titles"}),
    "research.merge": (
        Command.WRITE_RESEARCH,
        {*_BRANCH, *_WRITE, "id", "otherId", "otherVersion"},
    ),
    "research.retireDuplicate": (
        Command.WRITE_RESEARCH,
        {*_BRANCH, *_WRITE, "id", "retainId", "retainVersion"},
    ),
    "research.save": (Command.WRITE_RESEARCH, {*_BRANCH, *_WRITE, "id", "note"}),
    "research.importText": (
        Command.WRITE_RESEARCH,
        {*_BRANCH, "commandId", "title", "source", "content"},
    ),
    "research.assess": (Command.WRITE_RESEARCH, {*_BRANCH, *_WRITE, "id", "assessment"}),
    "research.refreshAccess": (Command.WRITE_RESEARCH, {*_BRANCH, *_WRITE, "id", "accessed"}),
    "story.list": (Command.READ_STORY_DRAFT, {*_BRANCH, "after"}),
    "story.search": (Command.READ_STORY_DRAFT, {*_BRANCH, "query", "after", "kind"}),
    "story.listKind": (Command.READ_STORY_DRAFT, {*_BRANCH, "kind", "after"}),
    "story.head": (Command.READ_STORY_DRAFT, {*_BRANCH, "id"}),
    "story.connections": (Command.READ_STORY_DRAFT, {*_BRANCH, "id", "after"}),
    "story.read": (Command.READ_STORY_DRAFT, {*_BRANCH, "id", "version"}),
    "story.chapterContext": (Command.READ_STORY_DRAFT, {*_BRANCH, "id", "version", "byteBudget"}),
    "story.writerStart": (Command.WRITE_STORY_DRAFT, {*_BRANCH, "id", "version", "brief"}),
    "story.writerPoll": (Command.WRITE_STORY_DRAFT, {*_BRANCH, "id", "version", "jobId"}),
    "story.continuityStart": (Command.WRITE_STORY_DRAFT, {*_CHAPTER, "revision"}),
    "story.continuityPoll": (Command.WRITE_STORY_DRAFT, {*_CHAPTER, "revision", "jobId"}),
    "story.manuscriptRead": (Command.READ_STORY_DRAFT, {*_CHAPTER, "revision"}),
    "story.manuscriptHistory": (Command.READ_STORY_DRAFT, {*_CHAPTER, "before"}),
    "story.manuscriptSave": (Command.WRITE_STORY_DRAFT, {*_CHAPTER, "expected", "content"}),
    "story.save": (Command.WRITE_STORY_DRAFT, {*_BRANCH, *_WRITE, "id", "draft"}),
    "blueprint.list": (Command.READ_BLUEPRINT, _BRANCH),
    "blueprint.read": (Command.READ_BLUEPRINT, _BLUEPRINT),
    "blueprint.readRevision": (Command.READ_BLUEPRINT, {*_BLUEPRINT, "version"}),
    "blueprint.create": (Command.WRITE_BLUEPRINT, {*_BRANCH, "commandId", "sourceText"}),
    "blueprint.analyze": (Command.WRITE_BLUEPRINT, {*_BLUEPRINT, *_WRITE, "intents"}),
    "blueprint.propose": (Command.WRITE_BLUEPRINT, {*_BLUEPRINT, *_WRITE, "directions"}),
    "blueprint.disposition": (
        Command.WRITE_BLUEPRINT,
        {*_BLUEPRINT, *_WRITE, "directionId", "disposition"},
    ),
    "blueprint.confirm": (
        Command.WRITE_BLUEPRINT,
        {*_BLUEPRINT, *_WRITE, "selected", "text", "confirmed"},
    ),
    "blueprint.archive": (Command.WRITE_BLUEPRINT, {*_BLUEPRINT, *_WRITE, "confirmed"}),
    "blueprint.supersede": (
        Command.WRITE_BLUEPRINT,
        {*_BLUEPRINT, *_WRITE, "replacementId", "replacementVersion", "confirmed"},
    ),
    "blueprint.previewStart": (Command.WRITE_BLUEPRINT, {*_BLUEPRINT, "expected", "kind"}),
    "blueprint.previewPoll": (Command.WRITE_BLUEPRINT, {*_BLUEPRINT, "expected", "jobId"}),
    "proposal.createBatch": (Command.CREATE_PROPOSAL, {*_BRANCH, "commandId", "canon", "memory"}),
    "proposal.list": (Command.READ_PROPOSAL, _BRANCH),
    "proposal.queue": (Command.READ_PROPOSAL, {*_BRANCH, "queue", "before"}),
    "proposal.read": (Command.READ_PROPOSAL, {*_BRANCH, "proposalId"}),
    "proposal.create": (Command.CREATE_PROPOSAL, {*_BRANCH, "commandId", "target", "content"}),
    "canon.entityHistory": (Command.READ_PROPOSAL, {*_BRANCH, "id", "before"}),
    "memory.read": (Command.READ_PROPOSAL, {*_BRANCH, "version"}),
    "canon.coreRead": (Command.READ_PROPOSAL, {*_BRANCH, "version"}),
    "canon.entityRead": (Command.READ_PROPOSAL, {*_BRANCH, "id", "version"}),
    "proposal.createEntity": (
        Command.CREATE_PROPOSAL,
        {*_BRANCH, "commandId", "id", "base", "version", "revision"},
    ),
    "proposal.restoreEntity": (
        Command.CREATE_PROPOSAL,
        {*_BRANCH, "commandId", "id", "base", "source"},
    ),
    "proposal.decide": (
        Command.TRANSITION_PROPOSAL,
        {*_BRANCH, "commandId", "proposalId", "action", "digest", "note"},
    ),
    "proposal.apply": (Command.APPLY_PROPOSAL, {*_BRANCH, "commandId", "proposalId", "digest"}),
    "project.list": (Command.LIST_PROJECTS, set()),
    "project.create": (Command.CREATE_PROJECT, {"commandId", "name"}),
    "project.rename": (Command.RENAME_PROJECT, {*_PROJECT, *_WRITE, "name"}),
    "project.archive": (Command.ARCHIVE_PROJECT, {*_PROJECT, *_WRITE, "confirmed"}),
    "project.unarchive": (Command.UNARCHIVE_PROJECT, {*_PROJECT, *_WRITE, "confirmed"}),
    "branch.list": (Command.LIST_BRANCHES, _PROJECT),
    "branch.create": (Command.CREATE_BRANCH, {*_PROJECT, *_WRITE, "name"}),
    "branch.rename": (Command.RENAME_BRANCH, {*_BRANCH, *_WRITE, "name"}),
    "draft.current": (Command.READ_ORDINARY_CONTENT, _BRANCH),
    "draft.read": (Command.READ_ORDINARY_CONTENT, {*_BRANCH, "source"}),
    "draft.history": (Command.READ_ORDINARY_CONTENT, {*_BRANCH, "before"}),
    "draft.save": (Command.SAVE_DRAFT, {*_BRANCH, *_WRITE, "content"}),
    "draft.snapshot": (Command.SNAPSHOT_DRAFT, {*_BRANCH, *_WRITE}),
    "draft.restore": (Command.RESTORE_DRAFT, {*_BRANCH, *_WRITE, "source"}),
    "asset.list": (Command.LIST_ASSETS, _BRANCH),
    "asset.read": (Command.READ_ORDINARY_CONTENT, {*_BRANCH, "assetId", "version"}),
    "asset.import": (Command.STORE_ORDINARY_CONTENT, {*_BRANCH, "commandId", "base64"}),
}
MEDIA_LIMIT = 1024 * 1024


def _media_type(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[4:8] == b"ftyp":
        return "video/mp4"
    if data.startswith(b"RIFF") and data[8:12] == b"WAVE":
        return "audio/wav"
    if data.startswith(b"OggS"):
        return "audio/ogg"
    raise ValueError("Unsupported media")


def _id(value: object) -> UUID:
    if not isinstance(value, str) or len(value) != 36:
        raise ValueError("Invalid identifier")
    return UUID(value)


def _integer(value: object, minimum: int) -> int:
    if type(value) is not int or not minimum <= value < 2**53:
        raise ValueError("Invalid version")
    return value


def _blueprint_reference(request: dict) -> tuple[UUID, int] | None:
    if "blueprint" not in request:
        return None
    reference = request["blueprint"]
    if not isinstance(reference, dict) or reference.keys() != {"id", "version"}:
        raise ValueError("Invalid blueprint reference")
    return _id(reference["id"]), _integer(reference["version"], 1)


def _agent_reference(request: dict) -> tuple[UUID, int] | None:
    if "agent" not in request:
        return None
    ref = request["agent"]
    if not isinstance(ref, dict) or ref.keys() != {"id", "version"}:
        raise ValueError("Invalid custom agent reference")
    return _id(ref["id"]), _integer(ref["version"], 1)


def _configured_gateway() -> ModelGateway:
    model = environ.get("NOVELOS_LOCAL_OLLAMA_MODEL")
    if not model:
        raise ModelError("No trusted local model configured")
    try:
        return ModelGateway(OllamaProvider(model))
    except ValueError as exc:
        raise ModelError("Invalid local model configuration") from exc


class WorkspaceCall:
    def __init__(self, request: object) -> None:
        if not isinstance(request, dict):
            raise TypeError("Invalid request")
        if not isinstance(request.get("op"), str):
            raise TypeError("Invalid request")
        self.op = request["op"]
        route = ROUTES.get(self.op)
        optional = (
            {"writerJobId", "workflowId", "blueprint"}
            if self.op == "story.manuscriptSave"
            else set()
        )
        if self.op == "model.set":
            optional = {"remember", "tokenLimitField", "jsonMode", "reviewModel"}
        if self.op == "model.test":
            optional = {"review"}
        if self.op == "model.localSave":
            optional = {"reviewModel"}
        if self.op == "model.channelSave":
            optional = {"id", "key", "allowLanHttp", "tokenLimitField", "jsonMode", "defaultModel"}
        if self.op == "model.fetchModels":
            optional = {"channelId", "key", "allowLanHttp"}
        if self.op == "model.channelTest":
            optional = {
                "channelId",
                "key",
                "allowLanHttp",
                "cacheTemplate",
                "tokenLimitField",
                "jsonMode",
            }
        if self.op == "model.routingSave":
            optional = {"channelId", "model"}
        if self.op == "chat.threadCreate":
            optional = {"permissions", "contextLimit"}
        if self.op == "chat.threadFork":
            optional = {"title"}
        if self.op == "chat.send":
            optional = {"citations"}
        if self.op == "chat.compact":
            optional = {"keepRecent"}
        if self.op == "chat.approveAction":
            optional = {"note", "editedText"}
        if self.op == "lorebook.save":
            optional = {
                "id",
                "secondaryKeys",
                "logic",
                "scanDepth",
                "recursiveEnabled",
                "priority",
                "tokenBudget",
                "enabled",
            }
        if self.op == "lorebook.activate":
            optional = {"totalBudget"}
        if self.op == "writer.ghostComplete":
            optional = {"afterCursor", "chapterTitle"}
        if self.op == "memgraph.atomsList":
            optional = {"tier"}
        if self.op == "memgraph.atomSave":
            optional = {"id", "tier", "tags", "linkedIds", "chapterNum", "status"}
        if self.op == "memgraph.edgesList":
            optional = {"chapterNum"}
        if self.op == "memgraph.edgeSave":
            optional = {"id", "validFromChapter", "validToChapter", "evidence", "status"}
        if self.op == "memgraph.recall":
            optional = {"maxHops"}
        if self.op == "rag.search":
            optional = {"topK"}
        if self.op == "mcp.serverSave":
            optional = {"id", "command", "args", "env", "endpoint", "headers", "readOnlyOnly", "enabled"}
        if self.op == "braindump.generate":
            optional = {"targets", "modelRole"}
        if self.op == "timeline.saveBeat":
            optional = {"id", "trackId", "trackName", "trackColor", "chapterIndex", "actLabel", "summary", "tension", "status"}
        if self.op == "cowork.mount":
            optional = {"label"}
        if self.op == "skills.importMarkdown":
            optional = {"id"}
        if self.op == "director.dispatch":
            optional = {"brief", "threadId"}
        if self.op == "proposal.create":
            optional = {"expected"}
        if self.op == "workflow.start":
            optional = {
                "costCapMicros",
                "rateMicros",
                "quality",
                "skill",
                "styleSkill",
                "definition",
                "taskStyle",
                "priority",
                "retryRateLimit",
                "requireVerifiedEvidence",
                "contextBytes",
                "knowledgePack",
                "blueprint",
                "initialDeniedCapabilities",
                "autoPlan",
                "autonomy",
                "manuscriptRevision",
                "requireNoStyleFindings",
                "specialist",
            }
        if self.op == "workflow.catalog":
            optional = {"after"}
        if self.op == "research.topicSearch":
            optional = {"knowledgePack", "verifiedOnly"}
        if self.op == "research.reviewQueue":
            optional = {"knowledgePack"}
        if self.op == "research.derivatives":
            optional = {"currentCandidates"}
        if self.op == "workflow.control":
            optional = {"budget"}
        if self.op == "story.writerStart":
            optional = {"taskStyle", "blueprint"}
        if self.op == "story.writerPoll":
            optional = {"blueprint"}
        if self.op == "asset.import":
            optional = {"name"}
        if self.op in ("agent.previewStart", "agent.previewPoll", "analysis.save"):
            optional = {"agent"}
        if self.op == "agent.previewStart":
            optional.update({"skill", "evaluate", "knowledgePack", "localStoryContext"})
        if self.op == "runtime.modelCalls":
            optional = {"previewId"}
        if route is None or request.keys() - optional != route[1] | {"op"}:
            raise ValueError("Unknown command or fields")
        self.project = _id(request["projectId"]) if "projectId" in request else None
        self.branch = _id(request["branchId"]) if "branchId" in request else None
        self.grant = Grant(route[0], self.project, self.branch)
        self.request = request

    @property
    def is_write(self) -> bool:
        if self.op in ("connector.discover", "connector.call"):
            return True
        if self.op in ("budget.global.save", "budget.project.save", "runtime.cacheSave"):
            return True
        if self.grant.command in (
            Command.CHANGE_MODEL_SETTINGS,
            Command.TEST_MODEL,
            Command.WRITE_WORKFLOW_RESTRICTIONS,
        ):
            return True
        return "commandId" in self.request or self.op in (
            "story.manuscriptSave",
            "analysis.save",
            "analysis.saveWorkflow",
            "runtime.cancelPreview",
            "backup.create",
            "backup.restore",
        )

    @property
    def is_preview(self) -> bool:
        return self.op in (
            "blueprint.previewStart",
            "blueprint.previewPoll",
            "story.writerStart",
            "story.writerPoll",
            "story.continuityStart",
            "story.continuityPoll",
            "advisor.start",
            "advisor.poll",
            "agent.previewStart",
            "agent.previewPoll",
        )

    def preview(
        self,
        principal: Principal,
        db: Database,
        lease: UUID,
        jobs: PreviewJobs,
        selected_gateway: ModelGateway | None = None,
        *,
        authorized: Callable[[], bool],
        review_gateway: ModelGateway | None = None,
    ) -> object:
        assert self.project is not None and self.branch is not None
        project_id, branch_id = self.project, self.branch
        r = self.request

        def budgeted_gateway(
            kind: str | None = None,
            *,
            review: bool = False,
            capability: str | None = None,
            agent_ref: tuple[UUID, int] | None = None,
        ) -> ModelGateway:
            return DirectBudgetGateway(
                (review_gateway if review else None) or selected_gateway or _configured_gateway(),
                db,
                principal.author_id,
                project_id,
                branch_id,
                kind=kind,
                capability=capability,
                agent_ref=agent_ref,
                authorized=authorized,
                review=review,
            )

        history = PreviewHistory(db, principal.author_id, project_id, branch_id)

        if self.op in ("agent.previewStart", "agent.previewPoll"):
            principal.require(self.grant)
            identifier, expected = _id(r["id"]), _integer(r["version"], 1)
            role = r["role"]
            if not isinstance(role, str) or role not in SPECIALISTS:
                raise ValueError("Unknown specialist")
            ref = _agent_reference(r)
            definition = None
            suffix = ""
            if ref is not None:
                definition = AgentRegistry(db, principal, self.grant).resolve(
                    *ref, for_start=self.op == "agent.previewStart"
                )
                if definition["role"] != role:
                    raise ValueError("Agent definition does not match the requested role")
                suffix = f":{ref[0]}:{ref[1]}"
            delegated = Grant(Command.READ_STORY_DRAFT, self.project, self.branch)
            scoped = Principal(principal.author_id, frozenset({delegated}))
            story = StoryStorage(db)
            record = story.head(scoped, delegated, identifier)
            if record["version"] != expected:
                raise Conflict()
            allowed_kinds, _ = SPECIALISTS[role]
            if allowed_kinds is not None and record["kind"] not in allowed_kinds:
                raise ValueError("Incompatible specialist and story object")
            specialist_scope = (
                lease,
                self.project,
                self.branch,
                identifier,
                expected,
                f"agent:{role}{suffix}",
            )
            if self.op == "agent.previewPoll":
                return jobs.poll(specialist_scope, _id(r["jobId"]), retain=role == "impact")
            brief = r["brief"]
            if (
                not isinstance(brief, str)
                or not brief.strip()
                or len(brief) > 2048
                or "\0" in brief
            ):
                raise ValueError("Invalid specialist request")
            evaluate = r.get("evaluate", False)
            if type(evaluate) is not bool:
                raise ValueError("Invalid specialist evaluation option")
            use_links = r.get("localStoryContext", False)
            if type(use_links) is not bool or (use_links and role == "memory"):
                raise ValueError("Invalid local story context option")
            linked_story: tuple[dict[str, Any], ...] = ()
            if use_links:
                primary = selected_gateway or _configured_gateway()
                evaluation_gateway = review_gateway or primary
                if not primary.uses_provider(OllamaProvider) or (
                    evaluate and not evaluation_gateway.uses_provider(OllamaProvider)
                ):
                    raise ModelError("MODEL_LOCAL_CONTEXT_REQUIRED")
                selected_gateway, review_gateway = primary, evaluation_gateway
                linked_story = linked_story_context(story, scoped, delegated, identifier, expected)
            skill = None
            if "skill" in r:
                selection = r["skill"]
                if (
                    role == "memory"
                    or not isinstance(selection, dict)
                    or selection.keys() != {"id", "version"}
                ):
                    raise ValueError("Invalid specialist skill reference")
                skill = SkillRegistry(db, principal, self.grant).bind_specialist(
                    _id(selection["id"]),
                    _integer(selection["version"], 1),
                )
            pack_ref = None
            if "knowledgePack" in r:
                choice = r["knowledgePack"]
                if (
                    role == "memory"
                    or not isinstance(choice, dict)
                    or choice.keys() != {"id", "version"}
                ):
                    raise ValueError("Invalid specialist knowledge pack reference")
                pack_ref = (_id(choice["id"]), _integer(choice["version"], 1))
            selected_pack = None
            research: tuple[ResearchSource, ...] = ()
            if role != "memory":
                params = {
                    "author": str(principal.author_id),
                    "project": str(self.project),
                    "branch": str(self.branch),
                }
                hint = f"{record['title']}\n{brief}\n{record['notes']}"
                with db.session() as session, session.begin():
                    session.execute(text("BEGIN"))
                    sources: Sequence[
                        tuple[str, int, str, ResearchNote, Assessment, str | None, int | None]
                    ]
                    if pack_ref is None:
                        sources = verified_references(session, params, hint)
                    else:
                        selected_pack, sources = specialist_sources(
                            session, params, *pack_ref, hint
                        )
                        if not sources:
                            raise ModelError("KNOWLEDGE_PACK_NO_VERIFIED_SOURCES")
                    research = tuple(
                        ResearchSource(
                            key,
                            version,
                            note.title,
                            note.source,
                            note.excerpt[:1200],
                            assessment.confidence,
                            pack,
                            pack_version,
                        )
                        for key, version, _, note, assessment, pack, pack_version in sources
                    )
            kind = f"agent:{role}"
            gateway = budgeted_gateway(kind, capability=kind, agent_ref=ref)
            reviewer = (
                budgeted_gateway(kind, review=True, capability=kind, agent_ref=ref)
                if evaluate
                else gateway
            )

            def review(result: object) -> dict:
                assert isinstance(result, dict)
                return evaluate_specialist(
                    reviewer, role, record, brief, research, result, linked_story=linked_story
                )

            return {
                "jobId": jobs.start(
                    specialist_scope,
                    lambda: suggest(
                        gateway,
                        role,
                        record,
                        brief,
                        definition=definition,
                        research=research,
                        skill=skill,
                        selected_pack=selected_pack,
                        linked_story=linked_story,
                    ),
                    kind=f"agent:{role}",
                    definition=definition["name"] if definition else None,
                    follow_up=review if evaluate else None,
                    history=history,
                )
            }
        if self.op in ("advisor.start", "advisor.poll"):
            principal.require(self.grant)
            with db.session() as session:
                owns_branch = session.scalar(
                    text("""SELECT 1 FROM projects p JOIN branches b
                    ON p.id=b.project_id WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
                    {
                        "author": str(principal.author_id),
                        "project": str(self.project),
                        "branch": str(self.branch),
                    },
                )
                if owns_branch is None:
                    raise NotFound()
            advisor_scope = (lease, self.project, self.branch, self.branch, 1, "advisor")
            if self.op == "advisor.poll":
                return jobs.poll(advisor_scope, _id(r["jobId"]))
            question = r["question"]
            if (
                not isinstance(question, str)
                or not question.strip()
                or len(question) > 10000
                or "\0" in question
            ):
                raise ValueError("Invalid consultation")
            gateway = budgeted_gateway()
            return {
                "jobId": jobs.start(
                    advisor_scope, lambda: advise(gateway, question), kind="advisor"
                )
            }
        if self.op in ("story.continuityStart", "story.continuityPoll"):
            identifier, version = _id(r["id"]), _integer(r["version"], 1)
            revision = _integer(r["revision"], 1)
            project, branch = self.project, self.branch
            context: ChapterContext | None = None

            def compile_sources(session: Session) -> None:
                nonlocal context
                context = StoryStorage(db).chapter_context(
                    principal,
                    self.grant,
                    identifier,
                    version,
                    WRITER_CONTEXT_BUDGET,
                    for_generation=True,
                    for_review=True,
                    transaction=session,
                )

            reader = Principal(
                principal.author_id,
                frozenset(
                    {
                        Grant(Command.READ_ORDINARY_CONTENT, project, branch),
                    }
                ),
            )
            try:
                manuscript = OrdinaryStorage(db).find(
                    reader,
                    project,
                    branch,
                    identifier,
                    None,
                    validate=compile_sources,
                )
            except CorruptContent as exc:
                raise Unavailable() from exc
            if manuscript is None or manuscript.kind != "draft_text":
                raise NotFound()
            if manuscript.version != revision:
                raise Conflict()
            body = manuscript.data.decode()
            if not body.strip():
                raise ValueError("Empty manuscript")
            assert context is not None
            checked_context = context
            fingerprint = checked_context["manifest"]["version_fingerprint"]
            scope: PreviewScope = (
                lease,
                project,
                branch,
                identifier,
                version,
                f"continuity:{revision}:{manuscript.sha256}:{fingerprint}",
            )
            if self.op == "story.continuityPoll":
                return jobs.poll(scope, _id(r["jobId"]))
            gateway = budgeted_gateway(
                "continuity", review=True, capability=CAPABILITIES["continuity"].id
            )
            return {
                "jobId": jobs.start(
                    scope,
                    lambda: check_chapter(gateway, body, revision, checked_context),
                    kind="continuity",
                    history=history,
                )
            }
        if self.op in ("story.writerStart", "story.writerPoll"):
            identifier, version = _id(r["id"]), _integer(r["version"], 1)
            context = StoryStorage(db).chapter_context(
                principal,
                self.grant,
                identifier,
                version,
                WRITER_CONTEXT_BUDGET,
                for_generation=True,
                blueprint=_blueprint_reference(r),
            )
            scope = (
                lease,
                self.project,
                self.branch,
                identifier,
                version,
                f"writer:{context['manifest']['version_fingerprint']}",
            )
            if self.op == "story.writerPoll":
                return jobs.poll(scope, _id(r["jobId"]), retain=True)
            brief = r["brief"]
            if (
                not isinstance(brief, str)
                or not brief.strip()
                or len(brief) > 2048
                or "\0" in brief
            ):
                raise ValueError("Invalid chapter brief")
            task_style = parse_task_style(r.get("taskStyle", ""))
            gateway = budgeted_gateway("writer", capability=CAPABILITIES["write"].id)
            return {
                "jobId": jobs.start(
                    scope,
                    lambda: draft_chapter(gateway, context, brief, task_style=task_style),
                    kind="writer",
                    history=history,
                )
            }
        identifier, expected = _id(r["blueprintId"]), _integer(r["expected"], 1)
        blueprint = CreativeStorage(db).for_preview(principal, self.grant, identifier, expected)
        scope = (lease, self.project, self.branch, identifier, expected, "blueprint")
        if self.op == "blueprint.previewPoll":
            return jobs.poll(scope, _id(r["jobId"]))
        kind = r["kind"]
        if kind not in ("intents", "directions"):
            raise ValueError("Invalid model preview kind")
        service = CreativeSuggestions(budgeted_gateway(kind, capability=kind))
        author = principal.author_id

        def generate() -> object:
            operation = service.analyze if kind == "intents" else service.propose
            items, trace = operation(blueprint, author, expected)
            return {"kind": kind, "items": [asdict(item) for item in items], "trace": asdict(trace)}

        return {"jobId": jobs.start(scope, generate, kind=kind, history=history)}

    def _manuscript(
        self, principal: Principal, database: Database, lease: UUID, jobs: PreviewJobs
    ) -> object:
        r, target = self.request, self.grant
        if self.op in ("story.manuscriptRead", "story.manuscriptSave", "story.manuscriptHistory"):
            assert self.project is not None and self.branch is not None
            identifier, version = _id(r["id"]), _integer(r["version"], 1)
            story, ordinary = StoryStorage(database), OrdinaryStorage(database)
            write = self.op == "story.manuscriptSave"
            history = self.op == "story.manuscriptHistory"
            revision = (
                None if write or history or r["revision"] is None else _integer(r["revision"], 1)
            )
            access = Command.STORE_ORDINARY_CONTENT if write else Command.READ_ORDINARY_CONTENT
            # The ordinary storage grant is delegated only within this validated chapter operation.
            actor = Principal(
                principal.author_id, frozenset({Grant(access, self.project, self.branch)})
            )

            def validate(session: Session) -> None:
                story.require_chapter(
                    session,
                    principal,
                    target,
                    identifier,
                    version,
                    write=write,
                    historical=history or revision is not None,
                )

            if history:
                before = None if r["before"] is None else _integer(r["before"], 1)
                return ordinary.draft_history(
                    actor, self.project, self.branch, identifier, before, validate=validate
                )

            if write:
                content = r["content"]
                if not isinstance(content, str) or "\0" in content:
                    raise ValueError("Invalid chapter manuscript")
                data = content.encode()
                if len(data) > 256 * 1024:
                    raise ValueError("Chapter manuscript exceeds the storage limit")
                project, branch = self.project, self.branch
                receipt = _id(r["writerJobId"]) if "writerJobId" in r else None
                workflow = _id(r["workflowId"]) if "workflowId" in r else None
                if receipt is not None and workflow is not None:
                    raise ValueError("Choose a single suggestion source")
                blueprint = _blueprint_reference(r)
                if blueprint is not None and receipt is None:
                    raise ValueError("A writer job is required for a blueprint reference")

                def provenance(session: Session) -> str:
                    preview: dict[str, Any]
                    context: ChapterContext
                    if workflow is not None:
                        preview, context = accepted_suggestion(
                            database,
                            session,
                            principal,
                            target,
                            workflow,
                            identifier,
                            version,
                        )
                    else:
                        assert receipt is not None
                        context = story.chapter_context(
                            principal,
                            target,
                            identifier,
                            version,
                            WRITER_CONTEXT_BUDGET,
                            for_generation=True,
                            transaction=session,
                            blueprint=blueprint,
                        )
                        scope: PreviewScope = (
                            lease,
                            project,
                            branch,
                            identifier,
                            version,
                            f"writer:{context['manifest']['version_fingerprint']}",
                        )
                        polled = jobs.poll(scope, receipt, retain=True).get("preview")
                        if not isinstance(polled, dict):
                            raise NotFound()
                        preview = polled
                    suggestion_digest = sha256(preview["text"].encode()).hexdigest()
                    return dumps(
                        {
                            "trace": preview["trace"],
                            "manifest": context["manifest"],
                            "sources": [
                                {key: value for key, value in source.items() if key != "content"}
                                for source in context["components"]
                            ],
                            "suggestionSha256": suggestion_digest,
                            "edited": sha256(data).hexdigest() != suggestion_digest,
                            **(
                                {"taskStyle": preview["taskStyle"]}
                                if preview.get("taskStyle")
                                else {}
                            ),
                            **({"workflowId": str(workflow)} if workflow is not None else {}),
                        },
                        default=str,
                        sort_keys=True,
                        separators=(",", ":"),
                    )

                result: Revision | None = ordinary.append(
                    actor,
                    self.project,
                    self.branch,
                    identifier,
                    "draft_text",
                    data,
                    _integer(r["expected"], 0),
                    validate=validate,
                    allow_identical_retry=True,
                    provenance_for=provenance
                    if receipt is not None or workflow is not None
                    else None,
                )
            else:
                try:
                    result = ordinary.find(
                        actor, self.project, self.branch, identifier, revision, validate=validate
                    )
                except CorruptContent as exc:
                    raise Unavailable() from exc
                if result is None:
                    if revision is not None:
                        raise NotFound()
                    return {"revision": 0, "content": ""}
            if result is None or result.kind != "draft_text":
                raise NotFound()
            return {
                "revision": result.version,
                "content": result.data.decode(),
                **({"provenance": loads(result.provenance)} if result.provenance else {}),
            }
        raise ValueError("Invalid manuscript operation")

    def dispatch(
        self,
        manager: ProjectStateManager,
        principal: Principal,
        database: Database,
        lease: UUID,
        jobs: PreviewJobs,
    ) -> object:
        r, target = self.request, self.grant
        if self.op.startswith("connector."):
            principal.require(target)
            scope = {
                "author": str(principal.author_id),
                "project": str(self.project),
                "branch": str(self.branch),
            }
            if self.op == "connector.history":
                return connector_calls.recent(database, scope)
            if self.op == "connector.call":
                if r["confirmed"] is not True:
                    raise Forbidden()
                return connector_calls.invoke(
                    database,
                    scope,
                    str(_id(r["commandId"])),
                    r["endpoint"],
                    r["name"],
                    r["revision"],
                    r["arguments"],
                )
            with database.session() as db:
                archived = db.scalar(
                    text("""SELECT p.archived FROM projects p JOIN branches b ON b.project_id=p.id
                    WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
                    {
                        **scope,
                    },
                )
            if archived is None:
                raise NotFound()
            if archived:
                raise Forbidden()
            return discover_catalog(r["endpoint"])
        if self.op == "experience.compare":
            if not isinstance(r["pairs"], list) or not 1 <= len(r["pairs"]) <= 5:
                raise ValueError("Invalid experience samples")
            pairs = []
            for raw in r["pairs"]:
                if not isinstance(raw, dict) or raw.keys() != {"chapterId", "before", "after"}:
                    raise ValueError("Invalid experience sample")
                before, after = _integer(raw["before"], 1), _integer(raw["after"], 1)
                if before >= after:
                    raise ValueError("Expected chronological experience sample")
                pairs.append(RevisionPair(str(_id(raw["chapterId"])), before, after))
            return analyze(database, principal, target, pairs)
        if self.op.startswith("analysis."):
            outcomes = AnalysisOutcomes(database, principal, target)
            if self.op == "analysis.list":
                return outcomes.list(None if r["after"] is None else _id(r["after"]))
            if self.op == "analysis.read":
                return outcomes.read(_id(r["id"]))
            if self.op == "analysis.saveWorkflow":
                return outcomes.save_workflow(_id(r["runId"]))
            return outcomes.save(
                jobs,
                lease,
                _id(r["jobId"]),
                _id(r["id"]),
                _integer(r["version"], 1),
                definition=_agent_reference(r),
            )
        if self.op.startswith("budget."):
            budgets = WorkflowBudgets(database, principal, target)
            if self.op.endswith(".read"):
                return budgets.read()
            cap = None if r["dailyTokens"] is None else _integer(r["dailyTokens"], 0)
            return budgets.save(_integer(r["expected"], 0), cap)
        if self.op.startswith("workflowPack."):
            packs = WorkflowPacks(database, principal, target)
            if self.op == "workflowPack.list":
                return packs.heads(None if r["after"] is None else _id(r["after"]))
            if self.op == "workflowPack.read":
                return packs.read(_id(r["id"]), _integer(r["version"], 1))
            return packs.save(
                _id(r["commandId"]),
                None if r["id"] is None else _id(r["id"]),
                _integer(r["expected"], 0),
                r["name"],
                r["enabled"],
                r["graph"],
            )
        if self.op.startswith("knowledge."):
            knowledge_packs = KnowledgePacks(database, principal, target)
            if self.op == "knowledge.list":
                return knowledge_packs.list_heads(None if r["after"] is None else _id(r["after"]))
            if self.op == "knowledge.read":
                return knowledge_packs.read(_id(r["id"]), _integer(r["version"], 1))
            raw = r["members"]
            if not isinstance(raw, list) or not 1 <= len(raw) <= 24:
                raise ValueError("Invalid knowledge pack membership")
            members = []
            for item in raw:
                if not isinstance(item, dict) or item.keys() != {"id", "version"}:
                    raise ValueError("Invalid knowledge pack member")
                members.append((_id(item["id"]), _integer(item["version"], 1)))
            return knowledge_packs.save(
                _id(r["commandId"]),
                None if r["id"] is None else _id(r["id"]),
                _integer(r["expected"], 0),
                r["name"],
                r["enabled"],
                members,
            )
        if self.op.startswith(("skill.", "agent.definition")):
            registry = (AgentRegistry if self.op.startswith("agent.") else SkillRegistry)(
                database, principal, target
            )
            if self.op in ("skill.list", "agent.definitionList"):
                return registry.list(None if r["after"] is None else _id(r["after"]))
            if self.op in ("skill.read", "agent.definitionRead"):
                return registry.read(_id(r["id"]), _integer(r["version"], 1))
            return registry.save(
                _id(r["commandId"]),
                None if r["id"] is None else _id(r["id"]),
                _integer(r["expected"], 0),
                r["name"],
                r["instruction"],
                r["enabled"],
                role=r.get("role"),
            )
        if self.op == "style.sourceRead":
            return StyleProfiles(
                database, principal, target, "chapter", _id(r["chapterId"])
            ).read_source(_id(r["id"]), _integer(r["version"], 1))
        if self.op in ("style.read", "style.save"):
            style = StyleProfiles(
                database,
                principal,
                target,
                r["layer"],
                None if r["chapterId"] is None else _id(r["chapterId"]),
            )
            if self.op == "style.read":
                return style.read(None if r["version"] is None else _integer(r["version"], 1))
            return style.save(
                _id(r["commandId"]), _integer(r["expected"], 0), r["content"], r["frozen"]
            )
        if self.op == "runtime.performance":
            return performance(database, principal, target, _integer(r["days"], 1))
        if self.op == "runtime.modelCalls":
            return model_calls(
                database,
                principal,
                target,
                None if r["before"] is None else _id(r["before"]),
                _id(r["previewId"]) if "previewId" in r else None,
            )
        if self.op == "runtime.previewHistory":
            return history_page(
                database,
                principal,
                target,
                None if r["before"] is None else _id(r["before"]),
                jobs.active_public(database.engine.url.render_as_string(hide_password=False)),
            )
        if self.op in ("workflow.restrictionsRead", "workflow.restrictionsSave"):
            restrictions = WorkflowRestrictions(database, principal, target)
            return (
                restrictions.read()
                if self.op.endswith("Read")
                else restrictions.save(
                    r["level"],
                    _integer(r["expected"], 0),
                    r["denied"],
                )
            )
        if self.op in ("agent.policyRead", "agent.policySave"):
            agent_change = (
                (_integer(r["expected"], 0), r["blockGeneration"], r["blockReview"])
                if self.op.endswith("Save")
                else None
            )
            return WorkflowRestrictions(database, principal, target).agent(
                str(_id(r["id"])), agent_change
            )
        if self.op in (
            "workflow.definitionRestrictionsRead",
            "workflow.definitionRestrictionsSave",
        ):
            definition = r["definition"]
            if not isinstance(definition, str) or not 1 <= len(definition) <= 64:
                raise ValueError("Invalid workflow definition")
            def_change = (
                (_integer(r["expected"], 0), r["denied"]) if self.op.endswith("Save") else None
            )
            return WorkflowRestrictions(database, principal, target).definition(
                definition, def_change
            )
        if self.op in ("workflow.scopedRestrictionsRead", "workflow.scopedRestrictionsSave"):
            run = str(_id(r["runId"]))
            scoped_change = (
                (r["level"], _integer(r["expected"], 0), r["denied"])
                if self.op.endswith("Save")
                else None
            )
            return WorkflowRestrictions(database, principal, target).scoped(run, scoped_change)
        if self.op == "runtime.contexts":
            return contexts(
                database, principal, target, None if r["before"] is None else _id(r["before"])
            )
        if self.op in ("runtime.previewRuns", "runtime.cancelPreview", "runtime.capabilities"):
            assert self.project is not None and self.branch is not None
            principal.require(target)
            with database.session() as session:
                authorized = session.scalar(
                    text("""SELECT 1 FROM projects p JOIN branches b ON b.project_id=p.id
                    WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
                    {
                        "author": str(principal.author_id),
                        "project": str(self.project),
                        "branch": str(self.branch),
                    },
                )
                if authorized is None:
                    raise NotFound()
            if self.op == "runtime.cancelPreview":
                return jobs.cancel(lease, self.project, self.branch, _id(r["jobId"]))
            if self.op == "runtime.capabilities":
                return (
                    [item.description() for item in CAPABILITIES.values()]
                    + [
                        {
                            "id": tool,
                            "step": tool,
                            "agent": "Research Reviewer",
                            "version": version,
                            "permission": "analysis",
                            "usesModel": False,
                            "requiresAuthor": False,
                            "restrictable": True,
                        }
                        for tool, version in TOOLS.items()
                    ]
                    + [
                        {
                            "id": kind,
                            "step": kind,
                            "agent": agent,
                            "version": 1,
                            "permission": "analysis",
                            "usesModel": True,
                            "requiresAuthor": False,
                        }
                        for kind, agent in PUBLIC_PREVIEW_CAPABILITIES.items()
                    ]
                )
            return jobs.list_recent(lease, self.project, self.branch)
        if self.op in ("story.manuscriptRead", "story.manuscriptSave", "story.manuscriptHistory"):
            return self._manuscript(principal, database, lease, jobs)
        if target.command in (Command.READ_RESEARCH, Command.WRITE_RESEARCH):
            research = ResearchStorage(database)
            if self.op == "research.head":
                return research.read(principal, target, _id(r["id"]), None)
            if self.op == "research.derivatives":
                current_candidates = r.get("currentCandidates", False)
                if type(current_candidates) is not bool:
                    raise ValueError("Invalid derivative mode")
                return research.derivatives(
                    principal,
                    target,
                    _id(r["id"]),
                    _integer(r["version"], 1),
                    None if r["after"] is None else _id(r["after"]),
                    current_candidates=current_candidates,
                )
            if self.op == "research.reviewQueue":
                pack = r.get("knowledgePack")
                if "knowledgePack" in r and (
                    not isinstance(pack, dict) or pack.keys() != {"id", "version"}
                ):
                    raise ValueError("Invalid knowledge pack reference")
                return research.review_queue(
                    principal,
                    target,
                    r["category"],
                    None if r["after"] is None else _id(r["after"]),
                    pack=(_id(pack["id"]), _integer(pack["version"], 1)) if pack else None,
                )
            if self.op == "research.split":
                return research.split(
                    principal,
                    target,
                    _id(r["commandId"]),
                    _id(r["id"]),
                    _integer(r["expected"], 1),
                    _integer(r["boundary"], 1),
                    r["titles"],
                )
            if self.op == "research.merge":
                return research.merge(
                    principal,
                    target,
                    _id(r["commandId"]),
                    _id(r["id"]),
                    _integer(r["expected"], 1),
                    _id(r["otherId"]),
                    _integer(r["otherVersion"], 1),
                )
            if self.op == "research.review":
                return research.review(principal, target, _id(r["id"]), _integer(r["version"], 1))
            if self.op == "research.retireDuplicate":
                return research.retire_duplicate(
                    principal,
                    target,
                    _id(r["commandId"]),
                    _id(r["id"]),
                    _integer(r["expected"], 1),
                    _id(r["retainId"]),
                    _integer(r["retainVersion"], 1),
                )
            if self.op == "research.importText":
                return research.import_text(
                    principal, target, _id(r["commandId"]), r["title"], r["source"], r["content"]
                )
            if self.op in ("research.search", "research.topicSearch"):
                pack = r.get("knowledgePack")
                if "knowledgePack" in r and (
                    not isinstance(pack, dict) or pack.keys() != {"id", "version"}
                ):
                    raise ValueError("Invalid knowledge pack reference")
                verified = r.get("verifiedOnly", False)
                if type(verified) is not bool:
                    raise ValueError("Invalid verification filter")
                return research.search(
                    principal,
                    target,
                    r["query"],
                    None if r["after"] is None else _id(r["after"]),
                    include_coverage=self.op == "research.topicSearch",
                    pack=(_id(pack["id"]), _integer(pack["version"], 1))
                    if pack is not None
                    else None,
                    verified_only=verified,
                )
            if self.op == "research.read":
                return research.read(principal, target, _id(r["id"]), _integer(r["version"], 1))
            if self.op == "research.refreshAccess":
                return research.refresh_access(
                    principal,
                    target,
                    _id(r["commandId"]),
                    _id(r["id"]),
                    _integer(r["expected"], 1),
                    r["accessed"],
                )
            if self.op == "research.assess":
                return research.assess(
                    principal,
                    target,
                    _id(r["commandId"]),
                    _id(r["id"]),
                    _integer(r["expected"], 1),
                    r["assessment"],
                )
            return research.save(
                principal,
                target,
                _id(r["commandId"]),
                None if r["id"] is None else _id(r["id"]),
                _integer(r["expected"], 0),
                r["note"],
            )
        if target.command in (Command.READ_STORY_DRAFT, Command.WRITE_STORY_DRAFT):
            story = StoryStorage(database)
            if self.op == "story.list":
                return story.list(
                    principal, target, None if r["after"] is None else _id(r["after"])
                )
            if self.op == "story.search":
                return story.search(
                    principal,
                    target,
                    r["query"],
                    None if r["after"] is None else _id(r["after"]),
                    None if r["kind"] is None else StoryKind(r["kind"]),
                )
            if self.op == "story.listKind":
                after = r["after"]
                if after is not None and (not isinstance(after, str) or not 38 <= len(after) <= 56):
                    raise ValueError("Invalid story page cursor")
                return story.list_kind(principal, target, StoryKind(r["kind"]), after)
            if self.op == "story.read":
                return story.read(principal, target, _id(r["id"]), _integer(r["version"], 1))
            if self.op == "story.head":
                return story.head(principal, target, _id(r["id"]))
            if self.op == "story.connections":
                return story.connections(
                    principal, target, _id(r["id"]), None if r["after"] is None else _id(r["after"])
                )
            if self.op == "story.chapterContext":
                return story.chapter_context(
                    principal,
                    target,
                    _id(r["id"]),
                    _integer(r["version"], 1),
                    _integer(r["byteBudget"], 1024),
                )
            return story.write(
                principal,
                target,
                _id(r["commandId"]),
                None if r["id"] is None else _id(r["id"]),
                _integer(r["expected"], 0),
                r["draft"],
            )
        if target.command in (Command.READ_BLUEPRINT, Command.WRITE_BLUEPRINT):
            creative = CreativeStorage(database)
            if self.op == "blueprint.list":
                return creative.list(principal, target)
            if self.op == "blueprint.read":
                return asdict(creative.read(principal, target, _id(r["blueprintId"])))
            if self.op == "blueprint.readRevision":
                return asdict(
                    creative.read(
                        principal, target, _id(r["blueprintId"]), _integer(r["version"], 1)
                    )
                )
            return asdict(creative.write(principal, target, _id(r["commandId"]), r))
        if self.op in ("asset.import", "asset.read"):
            assert self.project is not None and self.branch is not None
            principal.require(target)
            storage = OrdinaryStorage(database)
            if self.op == "asset.import":
                encoded = r["base64"]
                if not isinstance(encoded, str) or len(encoded) > 4 * ((MEDIA_LIMIT + 2) // 3):
                    raise ValueError("Media request too large")
                data = b64decode(encoded, validate=True)
                if len(data) > MEDIA_LIMIT:
                    raise ValueError("Media request too large")
                mime = _media_type(data)
                asset = _id(r["commandId"])
                name = r.get("name")
                if "name" in r and (
                    not isinstance(name, str)
                    or not 1 <= len(name) <= 255
                    or not name.isprintable()
                    or not name.strip()
                    or any(char in name for char in "/\\:")
                ):
                    raise ValueError("Expected a local file name without a path")
                revision = storage.append(
                    principal,
                    self.project,
                    self.branch,
                    asset,
                    "asset",
                    data,
                    0,
                    allow_identical_create=True,
                    provenance_for=(lambda _: dumps({"name": name}, ensure_ascii=False))
                    if name
                    else None,
                )
                return {"id": str(asset), "version": revision.version, "mime": mime}
            try:
                revision = storage.read(
                    principal,
                    self.project,
                    self.branch,
                    _id(r["assetId"]),
                    _integer(r["version"], 1),
                )
            except CorruptContent as exc:
                raise Unavailable() from exc
            if revision.kind != "asset":
                raise NotFound()
            if len(revision.data) > MEDIA_LIMIT:
                raise ValueError("Media response too large")
            return {"mime": _media_type(revision.data), "base64": b64encode(revision.data).decode()}
        if self.op == "proposal.list":
            return manager.read_proposals(principal, target)
        if self.op == "proposal.queue":
            return manager.read_proposal_queue(
                principal, target, r["queue"], None if r["before"] is None else _id(r["before"])
            )
        if self.op in ("memory.read", "canon.coreRead"):
            requested = None if r["version"] is None else _integer(r["version"], 1)
            entry = manager.read_protected_revision(
                principal,
                target,
                "memory" if self.op == "memory.read" else "canon",
                None if requested is None else requested + 1,
            )
            if entry is None:
                if requested is not None:
                    raise NotFound()
                return None
            content, version, at, approval = entry
            if requested is not None and version != requested:
                raise NotFound()
            return {"content": content, "version": version, "at": at, "proposalId": approval}
        if self.op == "canon.entityHistory":
            entries = manager.read_entity_canon(
                principal,
                target,
                _id(r["id"]),
                None if r["before"] is None else _integer(r["before"], 1),
            )
            return [
                {
                    "version": version,
                    "at": at,
                    "proposalId": proposal.id,
                    "subject": asdict(proposal.subject),
                }
                for version, proposal, at in entries
                if proposal.subject is not None
            ]
        if self.op == "canon.entityRead":
            entity, version = _id(r["id"]), _integer(r["version"], 1)
            _, proposal, _ = manager.read_entity_revision(principal, target, entity, version)
            return proposal.after_text
        if self.op in ("proposal.createEntity", "proposal.restoreEntity"):
            args = (
                {
                    "draft_version": _integer(r["version"], 1),
                    "manuscript_revision": None
                    if r["revision"] is None
                    else _integer(r["revision"], 1),
                }
                if self.op == "proposal.createEntity"
                else {"restore_version": _integer(r["source"], 1)}
            )
            return manager.create_entity_proposal(
                principal,
                target,
                _id(r["commandId"]),
                _id(r["id"]),
                _integer(r["base"], 0),
                **args,
            )
        if self.op == "proposal.read":
            proposal, decisions, changes, checksum = manager.read_proposal(
                principal, target, _id(r["proposalId"])
            )
            return {
                "proposal": {"id": proposal.id, "digest": proposal.digest},
                "decisions": [asdict(d) for d in decisions],
                "changes": [asdict(c) for c in changes],
                "digest": checksum,
            }
        if self.op == "proposal.createBatch":
            canon, memory = r["canon"], r["memory"]
            if not isinstance(canon, str) or not isinstance(memory, str):
                raise ValueError("Invalid content")
            return manager.create_batch(principal, target, _id(r["commandId"]), canon, memory)
        if self.op == "proposal.create":
            kind: Target
            if r["target"] == "canon":
                kind = "canon"
            elif r["target"] == "memory":
                kind = "memory"
            else:
                raise ValueError("Invalid target")
            if not isinstance(r["content"], str):
                raise ValueError("Invalid content")
            return manager.create_proposal(
                principal,
                target,
                _id(r["commandId"]),
                kind,
                r["content"],
                expected=_integer(r["expected"], 0) if "expected" in r else None,
            )
        if self.op in ("proposal.decide", "proposal.apply"):
            action = "apply" if self.op == "proposal.apply" else r["action"]
            if self.op == "proposal.decide" and action not in (
                "submit",
                "review",
                "approve",
                "reject",
                "defer",
                "cancel",
            ):
                raise ValueError("Invalid action")
            note = r.get("note", "")
            if (
                not isinstance(note, str)
                or not isinstance(r["digest"], str)
                or len(r["digest"]) != 64
            ):
                raise ValueError("Invalid review fields")
            decision = manager.decide_proposal(
                principal,
                target,
                _id(r["commandId"]),
                _id(r["proposalId"]),
                action,
                r["digest"],
                note,
            )
            if action == "apply" and decision.state == "Applied":
                assert self.project is not None and self.branch is not None
                context_cache.invalidate(principal.author_id, self.project, self.branch)
            return asdict(decision)
        if self.op == "project.list":
            return [
                {"id": p.id, "name": p.name, "version": p.version, "archived": p.archived}
                for p in manager.list_projects(principal)
            ]
        if self.op == "branch.list":
            assert self.project is not None
            return [
                {"id": b.id, "name": b.name, "version": b.version, "project_id": b.project_id}
                for b in manager.list_branches(principal, self.project)
            ]
        if target.command in (Command.READ_ORDINARY_CONTENT, Command.LIST_ASSETS):
            result = manager.read_workspace(
                principal,
                target,
                version=_integer(r["source"], 1) if "source" in r else None,
                before=_integer(r["before"], 1) if "before" in r else None,
            )
            if isinstance(result, tuple):
                return {"version": result[0], "content": result[1].decode("utf-8")}
            return [asdict(entry) for entry in result]
        command_id = _id(r["commandId"])
        expected = _integer(r["expected"], 0) if "expected" in r else None
        if target.command in (Command.ARCHIVE_PROJECT, Command.UNARCHIVE_PROJECT):
            if r["confirmed"] is not True or expected is None:
                raise ValueError("Explicit archive confirmation required")
            receipt = manager.set_project_archived(principal, target, command_id, expected)
        elif self.op.startswith("draft."):
            assert expected is not None
            if "content" in r and not isinstance(r["content"], str):
                raise ValueError("Invalid content")
            receipt = manager.write_draft(
                principal,
                target,
                command_id=command_id,
                expected=expected,
                content=r.get("content"),
                source=_integer(r["source"], 1) if "source" in r else None,
            )
        else:
            if not isinstance(r.get("name"), str):
                raise ValueError("Invalid name")
            receipt = manager.execute(
                principal,
                target,
                command_id=command_id,
                name=r["name"],
                expected_version=expected,
                correlation_id=str(command_id),
            )
        return asdict(receipt)


def _url(file: Path) -> str:
    return URL.create("sqlite", database=file.as_posix()).render_as_string(hide_password=False)


def open_workspace(profile: Path, author: UUID, generation: UUID | None = None) -> Database:
    authors = profile / "authors"
    authors.mkdir(exist_ok=True)
    if authors.resolve() != authors:
        raise Unavailable()
    root = generation_path(profile, author, generation)
    if not native_path(root).exists():
        if generation is not None:
            raise Unavailable()
        with TemporaryDirectory(prefix="provision-", dir=authors) as temp:
            new = Path(temp) / "workspace"
            new.mkdir()
            file = new / DATABASE
            config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
            config.cmd_opts = type("Options", (), {"x": [f"db={_url(file)}"]})()
            migration.upgrade(config, creative_ecosystem.PHASE_D_REVISION)
            db = Database(_url(file))
            try:
                with db.engine.begin() as connection:
                    connection.execute(
                        text("INSERT INTO authors VALUES (:id,1,:at,:at)"),
                        {"id": str(author), "at": datetime.now(UTC).isoformat()},
                    )
            finally:
                db.close()
            try:
                new.rename(root)
            except FileExistsError:
                pass
    file = root / DATABASE
    native = native_path(file)
    if native.resolve() != native or not native.is_file():
        raise Unavailable()
    db = Database(_url(file))
    try:
        with db.engine.connect() as connection:
            if connection.execute(
                text("SELECT version_num FROM alembic_version")
            ).scalar_one() not in (
                "0003_ordinary_storage",
                "0004_protected_proposals",
                "0005_proposal_batches",
                "0006_project_archive",
                "0007_blueprint_revisions",
                "0008_story_drafts",
                STORY_REVISION,
                RESEARCH_REVISION,
                SEARCH_REVISION,
                ENTITY_CANON_REVISION,
                WORKFLOW_REVISION,
                STYLE_REVISION,
                CAPABILITY_REVISION,
                ANALYSIS_REVISION,
                KNOWLEDGE_REVISION,
                PACK_REVISION,
                BUDGET_REVISION,
                MODEL_USAGE_REVISION,
                AGENT_REVISION,
                PUBLIC_CALLS_REVISION,
                RESTRICTIONS_REVISION,
                PREVIEW_HISTORY_REVISION,
                SCOPED_POLICY_REVISION,
                AGENT_POLICY_REVISION,
                lorebook_engine.PHASE_C_REVISION,
                creative_ecosystem.PHASE_D_REVISION,
            ) or connection.execute(text("SELECT id FROM authors")).scalars().all() != [
                str(author)
            ]:
                raise Unavailable()
    except Exception:
        db.close()
        raise
    return db
