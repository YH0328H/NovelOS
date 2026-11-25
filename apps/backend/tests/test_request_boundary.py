import json
import logging
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from novelos_api.core.request_boundary import (
    install_error_boundary,
    install_request_logging,
    request_logger,
)
from novelos_api.main import app

ORIGIN = "http://127.0.0.1:1420"
OTHER_ORIGIN = "http://127.0.0.1:1421"
HEADER = "X-Correlation-ID"


def test_health_cors_allows_only_local_starter_origin() -> None:
    client = TestClient(app)
    allowed = client.get("/health", headers={"Origin": ORIGIN})
    assert allowed.status_code == 200
    assert allowed.headers["Access-Control-Allow-Origin"] == ORIGIN
    assert "Access-Control-Allow-Credentials" not in allowed.headers
    denied = client.get("/health", headers={"Origin": OTHER_ORIGIN})
    assert "Access-Control-Allow-Origin" not in denied.headers


@pytest.mark.parametrize(
    ("origin", "method", "status"),
    [(ORIGIN, "GET", 200), (OTHER_ORIGIN, "GET", 400), (ORIGIN, "POST", 400)],
)
def test_cors_preflight(origin: str, method: str, status: int) -> None:
    response = TestClient(app).options(
        "/health",
        headers={"Origin": origin, "Access-Control-Request-Method": method},
    )
    assert response.status_code == status
    assert UUID(response.headers[HEADER]).version == 4


def test_not_found_and_log_have_same_correlation_id(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(request_logger, "propagate", True)
    response = TestClient(app).get("/not-found", headers={HEADER: "case-404"})
    assert response.status_code == 404
    assert response.headers[HEADER] == "case-404"
    assert response.json() == {
        "code": "NOT_FOUND",
        "message": "Resource not found.",
        "details": None,
        "correlation_id": "case-404",
    }
    event = json.loads(caplog.records[-1].message)
    assert event["correlation_id"] == "case-404"
    assert event["service"] == "novelos-api"
    assert event["event"] == "request.completed"
    assert event["status_code"] == 404


@pytest.mark.parametrize("invalid_id", ["space inside", "x" * 65])
def test_invalid_correlation_id_is_replaced(invalid_id: str) -> None:
    response = TestClient(app).get("/health", headers={HEADER: invalid_id})
    assert response.status_code == 200
    assert UUID(response.headers[HEADER]).version == 4
    assert response.headers[HEADER] != invalid_id


def test_validation_and_unexpected_error_hide_internal_details(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    probe = FastAPI()
    install_error_boundary(probe)
    install_request_logging(probe)
    monkeypatch.setattr(request_logger, "propagate", True)

    @probe.get("/validate")
    async def validate(count: int) -> int:
        return count

    @probe.get("/fail")
    async def fail() -> None:
        raise RuntimeError("private diagnostic detail")

    client = TestClient(probe)
    invalid = client.get("/validate", params={"count": "private input"})
    assert invalid.status_code == 422
    assert invalid.json()["code"] == "VALIDATION_ERROR"
    assert invalid.json()["correlation_id"] == invalid.headers[HEADER]
    assert "private input" not in invalid.text
    failed = client.get("/fail")
    assert failed.status_code == 500
    assert failed.json() == {
        "code": "INTERNAL_ERROR",
        "message": "An internal error occurred.",
        "details": None,
        "correlation_id": failed.headers[HEADER],
    }
    event = json.loads(caplog.records[-1].message)
    assert event["correlation_id"] == failed.headers[HEADER]
    assert event["status_code"] == 500
    assert caplog.records[-1].levelno == logging.ERROR
    assert "private diagnostic detail" not in caplog.text
