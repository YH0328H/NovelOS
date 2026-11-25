from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from novelos_api.core.request_boundary import ErrorResponse

router = APIRouter()


class HealthResponse(BaseModel):
    status: Literal["ok"]
    service: Literal["novelos-api"]


@router.get(
    "/health",
    deprecated=True,
    operation_id="getLegacyHealth",
    responses={500: {"model": ErrorResponse}},
)
@router.get("/api/v1/health", operation_id="getHealth", responses={500: {"model": ErrorResponse}})
async def health() -> HealthResponse:
    return HealthResponse(status="ok", service="novelos-api")
