from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime
from pathlib import Path
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from novelos_api.api.v1.project_identity import LocalSessions, acceptance_identity
from novelos_api.core.config import Settings
from novelos_api.core.request_boundary import ErrorResponse
from novelos_api.main import create_app
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    InvalidName,
    NotFound,
    Principal,
    Unavailable,
)
from novelos_api.project_domain.service import ProjectStateManager
from novelos_api.project_domain.sqlite_store import SQLiteProjectStorage

PREFIX = "/api/v1/acceptance/projects"
router = APIRouter(
    prefix=PREFIX,
    tags=["project-acceptance"],
    responses={code: {"model": ErrorResponse} for code in (401, 403, 404, 409, 422, 500, 503)},
)


class CreateProject(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command_id: UUID
    name: str = Field(min_length=1, max_length=120)


class Rename(CreateProject):
    expected_version: int = Field(strict=True, ge=1, lt=2**63 - 1)


class CommandReceipt(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    project_id: UUID
    branch_id: UUID | None
    version: int


class ProjectView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    name: str
    version: int
    created_at: datetime
    updated_at: datetime


class BranchView(ProjectView):
    project_id: UUID


@contextmanager
def _translate() -> Iterator[None]:
    try:
        yield
    except Forbidden as exc:
        raise HTTPException(403) from exc
    except NotFound as exc:
        raise HTTPException(404) from exc
    except Conflict as exc:
        raise HTTPException(409) from exc
    except InvalidName as exc:
        raise HTTPException(422) from exc
    except Unavailable as exc:
        raise HTTPException(503) from exc


def _manager(request: Request, response: Response) -> ProjectStateManager:
    response.headers["Cache-Control"] = "no-store"
    manager: ProjectStateManager = request.app.state.project_manager
    return manager


Identity = Annotated[Principal, Depends(acceptance_identity)]
Manager = Annotated[ProjectStateManager, Depends(_manager)]


@router.post("", status_code=201)
def create_project(
    body: CreateProject, identity: Identity, manager: Manager, request: Request
) -> CommandReceipt:
    with _translate():
        return CommandReceipt.model_validate(
            manager.execute(
                identity,
                Grant(Command.CREATE_PROJECT),
                command_id=body.command_id,
                name=body.name,
                correlation_id=request.state.correlation_id,
            )
        )


@router.get("/{project_id}")
def read_project(project_id: UUID, identity: Identity, manager: Manager) -> ProjectView:
    with _translate():
        return ProjectView.model_validate(manager.read_project(identity, project_id))


@router.patch("/{project_id}")
def rename_project(
    project_id: UUID, body: Rename, identity: Identity, manager: Manager, request: Request
) -> CommandReceipt:
    with _translate():
        return CommandReceipt.model_validate(
            manager.execute(
                identity,
                Grant(Command.RENAME_PROJECT, project_id),
                command_id=body.command_id,
                name=body.name,
                expected_version=body.expected_version,
                correlation_id=request.state.correlation_id,
            )
        )


@router.get("/{project_id}/branches/{branch_id}")
def read_branch(
    project_id: UUID, branch_id: UUID, identity: Identity, manager: Manager
) -> BranchView:
    with _translate():
        return BranchView.model_validate(manager.read_branch(identity, project_id, branch_id))


@router.patch("/{project_id}/branches/{branch_id}")
def rename_branch(
    project_id: UUID,
    branch_id: UUID,
    body: Rename,
    identity: Identity,
    manager: Manager,
    request: Request,
) -> CommandReceipt:
    with _translate():
        return CommandReceipt.model_validate(
            manager.execute(
                identity,
                Grant(Command.RENAME_BRANCH, project_id, branch_id),
                command_id=body.command_id,
                name=body.name,
                expected_version=body.expected_version,
                correlation_id=request.state.correlation_id,
            )
        )


def create_acceptance_app(database_file: Path) -> FastAPI:
    """Explicit ASGI test host. Never point a listener or an author database at this factory."""
    if (
        not database_file.is_absolute()
        or database_file.name != "synthetic-projects.db"
        or not database_file.is_file()
        or database_file.resolve() != database_file
    ):
        raise ValueError("Expected an explicit, existing synthetic-projects.db path")
    # Explicit synthetic settings must not inherit the developer's .env or environment.
    app = create_app(Settings.model_construct(database_url=f"sqlite:///{database_file.as_posix()}"))
    app.include_router(router)
    app.state.acceptance_sessions = LocalSessions()
    original = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(instance: FastAPI) -> AsyncIterator[None]:
        async with original(instance):
            try:
                instance.state.project_manager = ProjectStateManager(
                    SQLiteProjectStorage(instance.state.database)
                )
                yield
            finally:
                instance.state.project_manager = None
                instance.state.acceptance_sessions.clear()

    app.router.lifespan_context = lifespan
    return app
