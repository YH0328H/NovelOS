"""SQLite adapter for authenticated author planning, separate from Canon."""

from dataclasses import asdict
from datetime import datetime
from hashlib import sha256
from json import dumps, loads
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from novelos_api.core.database import Database
from novelos_api.creative_engine import (
    Blueprint,
    BlueprintReplacement,
    BlueprintStatus,
    Classification,
    Direction,
    DirectionInput,
    Disposition,
    IntentAnchor,
    IntentInput,
    IntentItem,
)
from novelos_api.project_domain.model import (
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
    Unavailable,
)

MAX_PAYLOAD = 524_288


def checksum(value: str) -> str:
    return sha256(value.encode("utf-8")).hexdigest()


def intent(data: dict[str, Any]) -> IntentInput:
    if set(data) != {"content", "classification", "source_text", "confidence"}:
        raise ValueError("Invalid intent fields")
    confidence = data["confidence"]
    if type(confidence) not in (int, float):
        raise ValueError("Invalid confidence")
    return IntentInput(
        _string(data["content"]),
        Classification(data["classification"]),
        _string(data["source_text"]),
        confidence,
    )


def direction(data: dict[str, Any]) -> DirectionInput:
    if set(data) != {"title", "premise", "potential", "risks", "questions", "intent_ids"}:
        raise ValueError("Invalid direction fields")
    return DirectionInput(
        _string(data["title"]),
        _string(data["premise"]),
        _string(data["potential"]),
        tuple(map(_string, _array(data["risks"]))),
        tuple(map(_string, _array(data["questions"]))),
        _ids(data["intent_ids"]),
    )


def _object(value: object) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise TypeError("Expected an object")
    return value


def _array(value: object) -> list[Any]:
    if not isinstance(value, list):
        raise TypeError("Expected an array")
    return value


def _string(value: object) -> str:
    if not isinstance(value, str):
        raise TypeError("Expected text")
    return value


def _ids(value: object) -> tuple[UUID, ...]:
    return tuple(UUID(_string(item)) for item in _array(value))


def decode(payload: str, digest: str) -> Blueprint:
    if len(payload) > MAX_PAYLOAD or checksum(payload) != digest:
        raise Unavailable("Blueprint checksum mismatch")
    try:
        row = loads(payload)
        for key in ("id", "author_id", "project_id", "branch_id"):
            row[key] = UUID(row[key])
        for key in ("created_at", "updated_at", "confirmed_at"):
            if row[key] is not None:
                row[key] = datetime.fromisoformat(row[key])
        row["status"] = BlueprintStatus(row["status"])
        replacement = row.get("replacement")
        if replacement is not None:
            if type(replacement["version"]) is not int or replacement["version"] < 1:
                raise ValueError("Invalid replacement revision")
            row["replacement"] = BlueprintReplacement(
                UUID(replacement["id"]), replacement["version"]
            )
        row["intents"] = tuple(
            IntentItem(
                UUID(item["id"]), intent(item["input"]), datetime.fromisoformat(item["created_at"])
            )
            for item in row["intents"]
        )
        row["directions"] = tuple(
            Direction(
                UUID(item["id"]),
                direction(item["input"]),
                item["generation"],
                Disposition(item["disposition"]),
            )
            for item in row["directions"]
        )
        row["selected"] = _ids(row["selected"])
        row["anchors"] = tuple(
            IntentAnchor(UUID(item["id"]), UUID(item["intent_id"]), _ids(item["direction_ids"]))
            for item in row["anchors"]
        )
        return Blueprint(**row)
    except (KeyError, ValueError, TypeError, AttributeError) as exc:
        raise Unavailable("Invalid stored blueprint") from exc


_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"


class CreativeStorage:
    def __init__(self, database: Database) -> None:
        self._database = database

    @staticmethod
    def _scope(session: Session, actor: Principal, grant: Grant, write: bool) -> dict[str, str]:
        command = Command.WRITE_BLUEPRINT if write else Command.READ_BLUEPRINT
        if grant.command is not command:
            raise Forbidden()
        actor.require(grant)
        params = {
            "author": str(actor.author_id),
            "project": str(grant.project_id),
            "branch": str(grant.branch_id),
        }
        row = (
            session.execute(
                text("""SELECT p.* FROM projects p JOIN branches b ON b.project_id=p.id
          WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
                params,
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            raise NotFound()
        if write and row.get("archived", 0):
            raise Forbidden()
        if not session.scalar(
            text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='blueprint_revisions'")
        ):
            raise Unavailable("Upgrade the workspace before using blueprints")
        return params

    @staticmethod
    def _load(
        session: Session,
        params: dict[str, str],
        expected: int | None = None,
        *,
        revision: int | None = None,
    ) -> Blueprint:
        version_filter = "AND version=:revision" if revision is not None else ""
        row = session.execute(
            text(f"""SELECT payload,checksum,version FROM blueprint_revisions
            WHERE {_SCOPE} AND blueprint_id=:id {version_filter} ORDER BY version DESC LIMIT 1"""),
            params if revision is None else {**params, "revision": revision},
        ).one_or_none()
        if row is None:
            raise NotFound()
        if expected is not None and row.version != expected:
            raise Conflict()
        item = decode(row.payload, row.checksum)
        if (
            str(item.author_id),
            str(item.project_id),
            str(item.branch_id),
            str(item.id),
            item.version,
        ) != (
            params["author"],
            params["project"],
            params["branch"],
            params["id"],
            row.version,
        ):
            raise Unavailable("Blueprint scope or version mismatch")
        return item

    def read(
        self, actor: Principal, grant: Grant, identifier: UUID, revision: int | None = None
    ) -> Blueprint:
        with self._database.session() as session:
            return self._load(
                session,
                {**self._scope(session, actor, grant, False), "id": str(identifier)},
                revision=revision,
            )

    def list(self, actor: Principal, grant: Grant) -> list[dict[str, Any]]:
        with self._database.session() as session:
            params = self._scope(session, actor, grant, False)
            rows = session.execute(
                text(f"""WITH ranked AS (
                  SELECT blueprint_id AS id, version, status, created_at AS updated_at,
                  row_number() OVER (PARTITION BY blueprint_id ORDER BY version DESC) AS rank
                  FROM blueprint_revisions WHERE {_SCOPE}
                ) SELECT id,version,status,updated_at FROM ranked WHERE rank=1
                  ORDER BY updated_at DESC,id LIMIT 200"""),
                params,
            )
            return [dict(row) for row in rows.mappings()]

    def for_preview(
        self, actor: Principal, grant: Grant, identifier: UUID, expected: int
    ) -> Blueprint:
        with self._database.session() as session:
            return self._load(
                session,
                {**self._scope(session, actor, grant, True), "id": str(identifier)},
                expected,
            )

    def for_writing(
        self, session: Session, actor: Principal, grant: Grant, identifier: UUID, version: int
    ) -> Blueprint:
        item = self._load(
            session, {**self._scope(session, actor, grant, False), "id": str(identifier)}, version
        )
        if item.status != "CONFIRMED" or not item.confirmed_text:
            raise Conflict()
        return item

    def write(
        self, actor: Principal, grant: Grant, command_id: UUID, request: dict[str, Any]
    ) -> Blueprint:
        action = request["op"]
        fingerprint = checksum(
            dumps(request, sort_keys=True, allow_nan=False, separators=(",", ":"))
        )
        with self._database.session() as session, session.begin():
            session.execute(text("BEGIN IMMEDIATE"))
            params = self._scope(session, actor, grant, True)
            previous = session.execute(
                text("""SELECT project_id,branch_id,request_hash,payload,checksum,blueprint_id,version
                FROM blueprint_revisions WHERE author_id=:author AND command_id=:command"""),
                {**params, "command": str(command_id)},
            ).one_or_none()
            if previous is not None:
                if (previous.project_id, previous.branch_id, previous.request_hash) != (
                    params["project"],
                    params["branch"],
                    fingerprint,
                ):
                    raise Conflict()
                replay = decode(previous.payload, previous.checksum)
                if (
                    replay.author_id,
                    replay.project_id,
                    replay.branch_id,
                    str(replay.id),
                    replay.version,
                ) != (
                    actor.author_id,
                    grant.project_id,
                    grant.branch_id,
                    previous.blueprint_id,
                    previous.version,
                ):
                    raise Unavailable("Blueprint replay scope or version mismatch")
                return replay
            assert grant.project_id is not None and grant.branch_id is not None
            if action == "blueprint.create":
                result = Blueprint.create(
                    actor.author_id,
                    grant.project_id,
                    grant.branch_id,
                    _string(request["sourceText"]),
                )
            else:
                expected = request["expected"]
                if type(expected) is not int or not 0 < expected < 2**53:
                    raise ValueError("Invalid blueprint revision")
                original = self._load(
                    session, {**params, "id": str(UUID(_string(request["blueprintId"])))}, expected
                )
                if action == "blueprint.supersede" and request["confirmed"] is True:
                    version = request["replacementVersion"]
                    if type(version) is not int or not 0 < version < 2**53:
                        raise ValueError("Invalid replacement revision")
                    successor = self._load(
                        session,
                        {**params, "id": str(UUID(_string(request["replacementId"])))},
                        version,
                    )
                    result = original.supersede(actor.author_id, expected, successor)
                else:
                    result = self._apply(original, actor.author_id, action, request)
            payload = dumps(asdict(result), default=str, separators=(",", ":"))
            if len(payload) > MAX_PAYLOAD:
                raise ValueError("Blueprint history exceeds the snapshot limit")
            session.execute(
                text("""INSERT INTO blueprint_revisions
                (author_id,project_id,branch_id,blueprint_id,version,command_id,action,request_hash,
                 payload,checksum,created_at,status) VALUES
                (:author,:project,:branch,:id,:version,:command,:action,:fingerprint,
                 :payload,:checksum,:created_at,:status)"""),
                {
                    **params,
                    "id": str(result.id),
                    "version": result.version,
                    "command": str(command_id),
                    "action": action,
                    "fingerprint": fingerprint,
                    "payload": payload,
                    "checksum": checksum(payload),
                    "created_at": result.updated_at.isoformat(),
                    "status": result.status.value,
                },
            )
            return result

    @staticmethod
    def _apply(original: Blueprint, actor: UUID, action: str, request: dict[str, Any]) -> Blueprint:
        version = original.version
        if action == "blueprint.analyze":
            return original.analyze(
                actor, version, tuple(intent(_object(item)) for item in _array(request["intents"]))
            )
        if action == "blueprint.propose":
            return original.propose(
                actor,
                version,
                tuple(direction(_object(item)) for item in _array(request["directions"])),
            )
        if action == "blueprint.disposition":
            return original.dispose(
                actor,
                version,
                UUID(_string(request["directionId"])),
                Disposition(request["disposition"]),
            )
        if action == "blueprint.confirm" and request["confirmed"] is True:
            return original.confirm(
                actor, version, _ids(request["selected"]), _string(request["text"])
            )
        if action == "blueprint.archive" and request["confirmed"] is True:
            return original.archive(actor, version)
        raise ValueError("Invalid blueprint action or confirmation")
