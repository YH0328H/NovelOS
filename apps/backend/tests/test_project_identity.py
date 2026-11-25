import logging
from typing import Annotated
from uuid import uuid4

import pytest
from fastapi import Depends
from fastapi.testclient import TestClient

from novelos_api.api.v1 import project_identity
from novelos_api.api.v1.project_identity import LocalSessions, acceptance_identity
from novelos_api.core.request_boundary import request_logger
from novelos_api.main import create_app
from novelos_api.project_domain.model import Principal


def test_origin_host_and_exactly_one_header(monkeypatch: pytest.MonkeyPatch) -> None:
    app = create_app()
    sessions = LocalSessions()
    app.state.acceptance_sessions = sessions
    principal = Principal(uuid4(), frozenset())
    token = sessions.issue(principal, lifetime=1)
    log: list[str] = []
    monkeypatch.setattr(request_logger, "log", lambda level, message: log.append(message))

    @app.post("/acceptance")
    def endpoint(identity: Annotated[Principal, Depends(acceptance_identity)]) -> str:
        return str(identity.author_id)

    client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
    auth = {"Authorization": f"Bearer {token}"}
    response = client.post("/acceptance", headers={**auth, "X-Correlation-ID": token})
    assert response.status_code == 200 and response.json() == str(principal.author_id)
    assert response.headers["X-Correlation-ID"] != token
    remote = TestClient(app, base_url="http://127.0.0.1", client=("192.0.2.10", 50000))
    assert remote.post("/acceptance", headers=auth).status_code == 403
    for origin in ("http://127.0.0.1:1420", "http://elsewhere.invalid", "null", ""):
        assert client.post("/acceptance", headers={**auth, "Origin": origin}).status_code == 403
    assert (
        client.post("/acceptance", headers={**auth, "Host": "elsewhere.invalid"}).status_code == 403
    )
    assert client.post("/acceptance", headers=list(auth.items()) * 2).status_code == 401
    assert (
        client.post(
            "/acceptance", json={"token": token, "author_id": str(principal.author_id)}
        ).status_code
        == 401
    )
    assert client.post("/acceptance", params={"token": token}).status_code == 401
    assert all(token not in entry for entry in log)
    assert request_logger.level == logging.INFO
    expired = project_identity.monotonic() + 2
    monkeypatch.setattr(project_identity, "monotonic", lambda: expired)
    assert client.post("/acceptance", headers=auth).status_code == 401


def test_lifecycle_invalidation_and_no_agent_issuance() -> None:
    sessions = LocalSessions()
    principal = Principal(uuid4(), frozenset())
    token = sessions.issue(principal)
    assert LocalSessions().resolve(token) is None
    sessions.clear()
    assert sessions.resolve(token) is None
    with pytest.raises(ValueError):
        sessions.issue(Principal(principal.author_id, principal.grants, kind="agent"))
