import json
import logging
import re
from collections.abc import Mapping
from datetime import UTC, datetime
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException
from starlette.middleware.base import RequestResponseEndpoint
from starlette.middleware.exceptions import ExceptionMiddleware

_HEADER = "X-Correlation-ID"
_VALID_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
request_logger = logging.getLogger("novelos_api.request")
request_logger.setLevel(logging.INFO)
request_logger.propagate = False
request_logger.addHandler(logging.StreamHandler())

_ERRORS = {
    401: ("UNAUTHENTICATED", "Authentication is required."),
    403: ("FORBIDDEN", "The operation is not permitted."),
    404: ("NOT_FOUND", "Resource not found."),
    405: ("METHOD_NOT_ALLOWED", "Method not allowed."),
    409: ("CONFLICT", "The request conflicts with current state."),
    422: ("VALIDATION_ERROR", "Request validation failed."),
    503: ("TEMPORARILY_UNAVAILABLE", "The resource is temporarily unavailable."),
    500: ("INTERNAL_ERROR", "An internal error occurred."),
}


class ErrorResponse(BaseModel):
    code: str
    message: str
    details: None
    correlation_id: str


def _error(request: Request, status: int, headers: Mapping[str, str] | None = None) -> JSONResponse:
    code, message = (
        _ERRORS[500]
        if status >= 500 and status not in _ERRORS
        else _ERRORS.get(status, ("REQUEST_ERROR", "The request could not be completed."))
    )
    return JSONResponse(
        status_code=status,
        headers=headers,
        content=ErrorResponse(
            code=code, message=message, details=None, correlation_id=request.state.correlation_id
        ).model_dump(mode="json"),
    )


def install_error_boundary(app: FastAPI) -> None:
    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException) -> JSONResponse:
        return _error(request, exc.status_code, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        return _error(request, 422)

    async def internal_error(request: Request, exc: Exception) -> JSONResponse:
        return _error(request, 500)

    # Keep the fallback inside CORS and request logging so 500s use the same response path.
    app.add_middleware(ExceptionMiddleware, handlers={Exception: internal_error})


def install_request_logging(app: FastAPI, *, environment: str = "development") -> None:
    @app.middleware("http")
    async def correlate(request: Request, call_next: RequestResponseEndpoint) -> Response:
        started = perf_counter()
        supplied = request.headers.getlist(_HEADER)
        correlation_id = (
            supplied[0] if len(supplied) == 1 and _VALID_ID.fullmatch(supplied[0]) else uuid4().hex
        )
        request.state.correlation_id = correlation_id
        response = await call_next(request)
        response.headers[_HEADER] = correlation_id
        level = logging.ERROR if response.status_code >= 500 else logging.INFO
        request_logger.log(
            level,
            json.dumps(
                {
                    "timestamp": datetime.now(UTC).isoformat(),
                    "level": logging.getLevelName(level),
                    "service": "novelos-api",
                    "environment": environment,
                    "event": "request.completed",
                    "message": "HTTP request completed.",
                    "correlation_id": correlation_id,
                    "duration_ms": round((perf_counter() - started) * 1000, 2),
                    "status_code": response.status_code,
                }
            ),
        )
        return response
