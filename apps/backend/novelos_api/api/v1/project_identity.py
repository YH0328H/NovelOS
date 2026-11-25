import re
from dataclasses import dataclass
from hashlib import sha256
from secrets import token_urlsafe
from threading import Lock
from time import monotonic
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from novelos_api.project_domain.model import Principal

_TOKEN = re.compile(r"nos2~[A-Za-z0-9_-]{43}")
_HOST = re.compile(r"127\.0\.0\.1(?::[1-9][0-9]{0,4})?")
_BEARER = HTTPBearer(auto_error=False, scheme_name="AcceptanceSession")


@dataclass(frozen=True, slots=True)
class _Session:
    principal: Principal
    expires_at: float


class LocalSessions:
    """In-process grants issued only by a trusted acceptance host, never by HTTP."""

    def __init__(self) -> None:
        self._sessions: dict[bytes, _Session] = {}
        self._lock = Lock()

    def issue(self, principal: Principal, *, lifetime: int = 900) -> str:
        if principal.kind != "author" or not 1 <= lifetime <= 900:
            raise ValueError("Expected an author and a bounded session lifetime")
        credential = f"nos2~{token_urlsafe(32)}"
        with self._lock:
            now = monotonic()
            self._sessions = {
                key: state for key, state in self._sessions.items() if state.expires_at > now
            }
            self._sessions[_digest(credential)] = _Session(principal, now + lifetime)
        return credential

    def resolve(self, credential: str) -> Principal | None:
        if not _TOKEN.fullmatch(credential):
            return None
        with self._lock:
            key = _digest(credential)
            session = self._sessions.get(key)
            if session is None:
                return None
            if session.expires_at <= monotonic():
                del self._sessions[key]
                return None
            return session.principal

    def clear(self) -> None:
        with self._lock:
            self._sessions.clear()


def _digest(credential: str) -> bytes:
    return sha256(credential.encode("ascii")).digest()


def acceptance_identity(
    request: Request,
    bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(_BEARER)],
) -> Principal:
    hosts = request.headers.getlist("host")
    if (
        request.client is None
        or request.client.host != "127.0.0.1"
        or request.headers.getlist("origin")
        or len(hosts) != 1
        or not _HOST.fullmatch(hosts[0])
    ):
        raise HTTPException(status_code=403)
    if bearer is not None and len(request.headers.getlist("authorization")) == 1:
        sessions: LocalSessions = request.app.state.acceptance_sessions
        principal = sessions.resolve(bearer.credentials)
        if principal is not None:
            return principal
    raise HTTPException(status_code=401, headers={"WWW-Authenticate": "Bearer"})
