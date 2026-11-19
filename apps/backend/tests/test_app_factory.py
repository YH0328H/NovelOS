from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from novelos_api.core.config import Settings
from novelos_api.main import create_app


def test_factory_isolates_lifecycle_and_origin(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    first = create_app(Settings(app_name="First", frontend_port=1420))
    second = create_app(Settings(app_name="Second", frontend_port=1421))
    assert first.title != second.title
    assert not first.state.started and not second.state.started
    origin = "http://127.0.0.1:1420"
    with TestClient(first) as client:
        assert first.state.started and not second.state.started
        canonical = client.get("/api/v1/health", headers={"Origin": origin})
        legacy = client.get("/health", headers={"Origin": origin})
        assert canonical.status_code == legacy.status_code == 200
        assert canonical.json() == legacy.json() == {"status": "ok", "service": "novelos-api"}
        assert canonical.headers["access-control-allow-origin"] == origin
        assert client.get("/docs").status_code == 200
    assert not first.state.started
    with TestClient(second) as client:
        response = client.get("/api/v1/health", headers={"Origin": origin})
        assert "access-control-allow-origin" not in response.headers


def test_factory_rejects_bad_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NOVELOS_FRONTEND_PORT", "65536")
    with pytest.raises(ValidationError, match="frontend_port"):
        create_app()
