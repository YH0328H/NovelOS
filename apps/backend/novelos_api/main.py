from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from novelos_api.api.v1.health import router as health_router
from novelos_api.core.config import Settings
from novelos_api.core.database import Database
from novelos_api.core.request_boundary import install_error_boundary, install_request_logging


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    database = Database(app.state.settings.database_url)
    app.state.database = database
    app.state.started = True
    try:
        yield
    finally:
        app.state.started = False
        app.state.database = None
        database.close()


def create_app(settings: Settings | None = None) -> FastAPI:
    config = settings if settings is not None else Settings()
    application = FastAPI(
        title=f"{config.app_name} API",
        version="2.2.0",
        description="Backend API for the NovelOS creative ecosystem.",
        lifespan=lifespan,
    )
    application.state.settings = config
    application.state.started = False
    application.include_router(health_router, tags=["system"])
    install_error_boundary(application)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=[config.frontend_origin],
        allow_methods=["GET"],
    )
    install_request_logging(application, environment=config.environment)

    @application.get("/", tags=["system"])
    async def root() -> dict[str, str]:
        return {"name": application.title, "status": "running", "version": application.version}

    return application


app = create_app()
