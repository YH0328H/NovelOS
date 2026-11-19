from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

router = APIRouter()


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    service: Literal["novelos-api"] = "novelos-api"


@router.get("/health", deprecated=True, operation_id="getLegacyHealth")
@router.get("/api/v1/health", operation_id="getHealth")
async def health() -> HealthResponse:
    return HealthResponse()
