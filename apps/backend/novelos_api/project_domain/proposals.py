"""Protected text contract and state transitions; no storage or transport dependencies."""

from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from json import dumps, loads
from typing import Literal
from uuid import UUID

from novelos_api.project_domain.model import Conflict, Unavailable
from novelos_api.story_domain import StoryKind

Target = Literal["canon", "memory"]
Scope = tuple[UUID, UUID, UUID]
MAX_TEXT = 64 * 1024
ENTITY_CANON_REVISION = "0012_entity_canon"
APPROVAL_TTL = timedelta(hours=24)
TRANSITIONS = {
    "submit": ({"Draft"}, "Submitted"),
    "review": ({"Submitted"}, "Reviewing"),
    "approve": ({"Reviewing"}, "Approved"),
    "reject": ({"Reviewing"}, "Rejected"),
    "defer": ({"Reviewing"}, "Deferred"),
    "cancel": ({"Draft", "Submitted", "Reviewing", "Approved", "Deferred"}, "Cancelled"),
    "apply": ({"Approved"}, "Applied"),
}


def digest(*values: object) -> str:
    return sha256(dumps(values, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def validate_text(content: str, limit: int = MAX_TEXT) -> None:
    if len(content.encode()) > limit or "\x00" in content:
        raise ValueError("Invalid protected text")


@dataclass(frozen=True, slots=True)
class EntitySubject:
    id: str
    kind: str
    title: str
    draft_version: int
    manuscript_revision: int | None
    restore_version: int | None = None

    def __post_init__(self) -> None:
        if (
            str(UUID(self.id)) != self.id
            or self.kind not in {kind.value for kind in StoryKind}
            or not isinstance(self.title, str)
            or not 1 <= len(self.title) <= 120
            or type(self.draft_version) is not int
            or self.draft_version < 1
            or (self.manuscript_revision is not None) != (self.kind == "chapter")
            or any(
                value is not None and (type(value) is not int or value < 1)
                for value in (self.manuscript_revision, self.restore_version)
            )
        ):
            raise ValueError("Invalid Canon subject")

    def encode(self) -> str:
        return dumps(asdict(self), ensure_ascii=False, sort_keys=True, separators=(",", ":"))


@dataclass(frozen=True, slots=True)
class ProtectedProposal:
    id: str
    author_id: str
    project_id: str
    branch_id: str
    target: Target
    base: int
    before_text: str
    after_text: str
    digest: str
    created_at: str
    subject: EntitySubject | None = None

    @classmethod
    def from_storage(cls, values: tuple, subject_json: str | None = None) -> "ProtectedProposal":
        try:
            subject = None if subject_json is None else EntitySubject(**loads(subject_json))
        except (TypeError, ValueError, AttributeError) as exc:
            raise Unavailable("Invalid Canon subject") from exc
        if subject is not None and values[4] != "canon":
            raise Unavailable("Invalid protected target")
        (
            proposal_id,
            author_id,
            project_id,
            branch_id,
            target,
            base,
            before_text,
            after_text,
            item_digest,
            created_at,
        ) = values
        return cls(
            proposal_id,
            author_id,
            project_id,
            branch_id,
            target,
            base,
            before_text,
            after_text,
            item_digest,
            created_at,
            subject,
        )

    def computed_digest(self) -> str:
        return digest(
            "protected.replace.v1" if self.subject is None else "canon.entity.replace.v1",
            self.id,
            self.author_id,
            self.project_id,
            self.branch_id,
            self.target,
            self.base,
            self.before_text,
            self.after_text,
            *(() if self.subject is None else (self.subject.encode(),)),
        )


@dataclass(frozen=True, slots=True)
class Decision:
    sequence: int
    author_id: str
    action: str
    state: str
    note: str
    at: str


def advance(
    proposal: ProtectedProposal,
    previous: Decision,
    action: str,
    live_version: int,
    live_text: str,
    now: datetime,
) -> tuple[str, str]:
    allowed, result = TRANSITIONS.get(action, (set(), ""))
    if previous.state not in allowed:
        raise Conflict()
    if action in ("submit", "approve", "apply"):
        if proposal.computed_digest() != proposal.digest:
            return "Failed", "CHANGESET_MISMATCH"
        if proposal.base != live_version or proposal.before_text != live_text:
            return "Failed", "BASE_CHANGED"
    if (
        action == "apply"
        and now.astimezone(UTC) >= datetime.fromisoformat(previous.at) + APPROVAL_TTL
    ):
        return "Expired", "APPROVAL_EXPIRED"
    return result, ""
