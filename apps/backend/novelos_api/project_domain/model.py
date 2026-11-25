from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from uuid import UUID


class Command(StrEnum):
    READ_MODEL_SETTINGS = "model.settings.read"
    CHANGE_MODEL_SETTINGS = "model.settings.change"
    TEST_MODEL = "model.settings.test"
    READ_RESEARCH = "research.read"
    WRITE_RESEARCH = "research.write"
    READ_KNOWLEDGE_PACK = "knowledge.read"
    WRITE_KNOWLEDGE_PACK = "knowledge.write"
    READ_PREVIEW_RUNS = "runtime.read_preview_runs"
    CANCEL_PREVIEW_RUN = "runtime.cancel_preview_run"
    READ_RUNTIME_PERFORMANCE = "runtime.read_performance"
    READ_CONTEXT_CACHE = "runtime.cache.read"
    WRITE_CONTEXT_CACHE = "runtime.cache.write"
    READ_COMMAND_OVERVIEW = "runtime.read_command_overview"
    READ_WORKFLOW = "workflow.read"
    READ_GLOBAL_BUDGET = "budget.global.read"
    WRITE_GLOBAL_BUDGET = "budget.global.write"
    READ_PROJECT_BUDGET = "budget.project.read"
    WRITE_PROJECT_BUDGET = "budget.project.write"
    READ_WORKFLOW_PACK = "workflow_pack.read"
    WRITE_WORKFLOW_PACK = "workflow_pack.write"
    CONTROL_WORKFLOW = "workflow.control"
    CONSULT_ADVISOR = "advisor.consult"
    CONSULT_SPECIALIST = "agent.consult"
    READ_ANALYSIS = "analysis.read"
    SAVE_ANALYSIS = "analysis.save"
    READ_STYLE = "style.read"
    READ_CAPABILITY = "capability.read"
    READ_WORKFLOW_RESTRICTIONS = "workflow.restrictions.read"
    WRITE_WORKFLOW_RESTRICTIONS = "workflow.restrictions.write"
    WRITE_CAPABILITY = "capability.write"
    WRITE_STYLE = "style.save"
    LIST_BACKUPS = "backup.list"
    CREATE_BACKUP = "backup.create"
    RESTORE_BACKUP = "backup.restore"
    READ_STORY_DRAFT = "story.read"
    WRITE_STORY_DRAFT = "story.write"
    READ_BLUEPRINT = "blueprint.read"
    WRITE_BLUEPRINT = "blueprint.write"
    READ_PROPOSAL = "proposal.read"
    CREATE_PROPOSAL = "proposal.create"
    TRANSITION_PROPOSAL = "proposal.transition"
    APPLY_PROPOSAL = "proposal.apply"
    CREATE_PROJECT = "project.create"
    READ_PROJECT = "project.read"
    RENAME_PROJECT = "project.rename"
    ARCHIVE_PROJECT = "project.archive"
    UNARCHIVE_PROJECT = "project.unarchive"
    READ_BRANCH = "branch.read"
    RENAME_BRANCH = "branch.rename"
    CREATE_BRANCH = "branch.create"
    LIST_PROJECTS = "project.list"
    LIST_BRANCHES = "branch.list"
    SAVE_DRAFT = "draft.save"
    SNAPSHOT_DRAFT = "draft.snapshot"
    RESTORE_DRAFT = "draft.restore"
    LIST_ASSETS = "asset.list"
    READ_ORDINARY_CONTENT = "ordinary_content.read"
    STORE_ORDINARY_CONTENT = "ordinary_content.stage"


class DomainError(Exception):
    pass


class Forbidden(DomainError):
    pass


class NotFound(DomainError):
    pass


class Conflict(DomainError):
    pass


class InvalidName(DomainError):
    pass


class Unavailable(DomainError):
    pass


def ordinary_name(value: str) -> str:
    normalized = value.strip()
    if not 1 <= len(normalized) <= 120 or not normalized.isprintable():
        raise InvalidName()
    return normalized


@dataclass(frozen=True, slots=True)
class Author:
    id: UUID
    version: int
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class Project:
    id: UUID
    author_id: UUID
    name: str
    version: int
    created_at: datetime
    updated_at: datetime
    archived: bool = False


@dataclass(frozen=True, slots=True)
class Branch:
    id: UUID
    project_id: UUID
    name: str
    version: int
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class Grant:
    command: Command
    project_id: UUID | None = None
    branch_id: UUID | None = None

    def __post_init__(self) -> None:
        match self.command:
            case (
                Command.CREATE_PROJECT
                | Command.READ_MODEL_SETTINGS
                | Command.CHANGE_MODEL_SETTINGS
                | Command.TEST_MODEL
                | Command.LIST_PROJECTS
                | Command.READ_COMMAND_OVERVIEW
                | Command.READ_CONTEXT_CACHE
                | Command.WRITE_CONTEXT_CACHE
                | Command.READ_GLOBAL_BUDGET
                | Command.WRITE_GLOBAL_BUDGET
                | Command.LIST_BACKUPS
                | Command.CREATE_BACKUP
                | Command.RESTORE_BACKUP
            ):
                valid = self.project_id is None and self.branch_id is None
            case (
                Command.READ_PROJECT
                | Command.READ_PROJECT_BUDGET
                | Command.WRITE_PROJECT_BUDGET
                | Command.RENAME_PROJECT
                | Command.ARCHIVE_PROJECT
                | Command.UNARCHIVE_PROJECT
                | Command.CREATE_BRANCH
                | Command.LIST_BRANCHES
            ):
                valid = self.project_id is not None and self.branch_id is None
            case (
                Command.READ_BRANCH
                | Command.READ_BLUEPRINT
                | Command.WRITE_BLUEPRINT
                | Command.READ_STORY_DRAFT
                | Command.WRITE_STORY_DRAFT
                | Command.READ_RESEARCH
                | Command.READ_PREVIEW_RUNS
                | Command.CANCEL_PREVIEW_RUN
                | Command.READ_RUNTIME_PERFORMANCE
                | Command.READ_WORKFLOW
                | Command.READ_WORKFLOW_PACK
                | Command.WRITE_WORKFLOW_PACK
                | Command.CONTROL_WORKFLOW
                | Command.CONSULT_ADVISOR
                | Command.CONSULT_SPECIALIST
                | Command.READ_ANALYSIS
                | Command.SAVE_ANALYSIS
                | Command.READ_STYLE
                | Command.READ_CAPABILITY
                | Command.READ_WORKFLOW_RESTRICTIONS
                | Command.WRITE_WORKFLOW_RESTRICTIONS
                | Command.WRITE_CAPABILITY
                | Command.WRITE_STYLE
                | Command.WRITE_RESEARCH
                | Command.READ_KNOWLEDGE_PACK
                | Command.WRITE_KNOWLEDGE_PACK
                | Command.RENAME_BRANCH
                | Command.READ_ORDINARY_CONTENT
                | Command.STORE_ORDINARY_CONTENT
                | Command.SAVE_DRAFT
                | Command.SNAPSHOT_DRAFT
                | Command.RESTORE_DRAFT
                | Command.LIST_ASSETS
                | Command.READ_PROPOSAL
                | Command.CREATE_PROPOSAL
                | Command.TRANSITION_PROPOSAL
                | Command.APPLY_PROPOSAL
            ):
                valid = self.project_id is not None and self.branch_id is not None
            case _:
                valid = False
        if not valid:
            raise ValueError("Invalid command grant scope")


@dataclass(frozen=True, slots=True)
class Principal:
    author_id: UUID
    grants: frozenset[Grant]
    kind: str = "author"

    def require(self, grant: Grant) -> None:
        if self.kind != "author" or not any(item.command == grant.command for item in self.grants):
            raise Forbidden()
        if grant not in self.grants:
            raise NotFound()
