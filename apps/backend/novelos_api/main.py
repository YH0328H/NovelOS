from fastapi import FastAPI

from novelos_api.api.v1.health import router as health_router

app = FastAPI(
    title="NovelOS API",
    version="0.1.0",
    description="Backend API for the NovelOS creative ecosystem.",
)

app.include_router(health_router, tags=["system"])


@app.get("/", tags=["system"])
async def root() -> dict[str, str]:
    return {"name": "NovelOS API", "status": "running", "version": "0.1.0"}
