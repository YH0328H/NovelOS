from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from novelos_api.api.v1.health import router as health_router
from novelos_api.core.request_boundary import install_error_boundary, install_request_logging

app = FastAPI(
    title="NovelOS API",
    version="0.1.0",
    description="Backend API for the NovelOS creative ecosystem.",
)

app.include_router(health_router, tags=["system"])
install_error_boundary(app)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:1420"],
    allow_methods=["GET"],
)
install_request_logging(app)


@app.get("/", tags=["system"])
async def root() -> dict[str, str]:
    return {"name": "NovelOS API", "status": "running", "version": "0.1.0"}
