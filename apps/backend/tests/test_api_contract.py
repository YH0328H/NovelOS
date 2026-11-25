import json
from pathlib import Path

from fastapi.testclient import TestClient

from novelos_api.api.v1.health import HealthResponse
from novelos_api.core.config import Settings
from novelos_api.core.request_boundary import ErrorResponse
from novelos_api.export_openapi import export_openapi
from novelos_api.main import create_app


def test_export_matches_shared_schema_and_runtime() -> None:
    shared = Path(__file__).resolve().parents[3] / "packages" / "shared-types" / "openapi.json"
    exported = json.loads(export_openapi())
    assert exported == json.loads(shared.read_text(encoding="utf-8"))
    client = TestClient(create_app(Settings(app_name="NovelOS")))
    for path in ("/api/v1/health", "/health"):
        response = client.get(path)
        assert response.status_code == 200
        assert HealthResponse.model_validate(response.json()).service == "novelos-api"
        schemas = exported["paths"][path]["get"]["responses"]
        for status, model in (("200", "HealthResponse"), ("500", "ErrorResponse")):
            assert schemas[status]["content"]["application/json"]["schema"]["$ref"].endswith(model)
    missing = client.get("/not-found")
    assert missing.status_code == 404
    assert (
        ErrorResponse.model_validate(missing.json()).correlation_id
        == missing.headers["X-Correlation-ID"]
    )
