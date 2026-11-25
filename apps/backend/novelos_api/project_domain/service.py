from contextlib import AbstractContextManager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from hashlib import sha256
from json import dumps
from typing import Protocol
from uuid import UUID, uuid4

from novelos_api.project_domain.model import (
    Author,
    Branch,
    Command,
    Conflict,
    Forbidden,
    Grant,
    NotFound,
    Principal,
    Project,
    ordinary_name,
)
from novelos_api.project_domain.proposals import (
    Decision,
    EntitySubject,
    ProtectedProposal,
    Scope,
    Target,
    advance,
    digest,
    validate_text,
)


@dataclass(frozen=True, slots=True)
class Receipt:
    project_id: UUID
    branch_id: UUID | None
    version: int


@dataclass(frozen=True, slots=True)
class Change:
    command: Command
    command_id: UUID
    author_id: UUID
    receipt: Receipt
    fingerprint: str
    occurred_at: datetime
    correlation_id: str
    entity_id: str | None = None


@dataclass(frozen=True, slots=True)
class RevisionInfo:
    version: int
    sha256: str
    created_at: str


@dataclass(frozen=True, slots=True)
class AssetInfo:
    id: str
    revision: RevisionInfo
    name: str | None = None


class ProjectStore(Protocol):
    def entity_source(
        self, scope: Scope, entity: UUID, version: int, manuscript: int | None
    ) -> tuple[EntitySubject, str]: ...
    def entity_revisions(
        self, scope: Scope, entity: UUID, before: int | None
    ) -> list[tuple[int, ProtectedProposal, str]]: ...
    def entity_revision(
        self, scope: Scope, entity: UUID, version: int | None
    ) -> tuple[int, ProtectedProposal, str] | None: ...
    def batch_member(
        self, scope: Scope, proposal_id: str
    ) -> tuple[ProtectedProposal, str] | None: ...
    def is_batch_member(self, proposal_id: str) -> bool: ...
    def insert_batch(self, leader: str, member: str, checksum: str) -> None: ...
    def protected_head(self, scope: Scope, target: Target) -> tuple[int, str]: ...
    def protected_history(
        self, scope: Scope, target: Target, before: int | None, limit: int
    ) -> list[tuple[ProtectedProposal, int, str]]: ...
    def approval_id(self, proposal_id: str) -> str: ...
    def proposal(self, scope: Scope, proposal_id: UUID) -> ProtectedProposal | None: ...
    def proposal_ids(self, scope: Scope) -> list[str]: ...
    def proposal_queue(self, scope: Scope, queue: str, before: UUID | None) -> dict: ...
    def decisions(self, proposal_id: str) -> list[Decision]: ...
    def proposal_replay(
        self, author: UUID, command_id: UUID
    ) -> tuple[str, str, Decision] | None: ...
    def insert_proposal(self, proposal: ProtectedProposal) -> None: ...
    def insert_decision(
        self, proposal_id: str, decision: Decision, command_id: UUID, fingerprint: str
    ) -> None: ...
    def apply_proposal(self, proposal: ProtectedProposal) -> None: ...
    def author(self, author: UUID) -> Author | None: ...
    def project(self, author: UUID, project: UUID) -> Project | None: ...
    def branch(self, author: UUID, project: UUID, branch: UUID) -> Branch | None: ...
    def previous(self, author: UUID, command_id: UUID) -> tuple[str, Receipt] | None: ...
    def create(self, project: Project, default_branch: Branch) -> None: ...
    def create_branch(self, branch: Branch, expected_project_version: int) -> None: ...
    def rename(self, change: Change, name: str, expected_version: int) -> None: ...
    def set_archived(self, change: Change, archived: bool, expected: int) -> None: ...
    def record(self, change: Change, name: str) -> None: ...
    def projects(self, author: UUID) -> list[Project]: ...
    def branches(self, author: UUID, project: UUID) -> list[Branch]: ...
    def revisions(
        self, author: UUID, project: UUID, branch: UUID, before: int
    ) -> list[RevisionInfo]: ...
    def assets(self, author: UUID, project: UUID, branch: UUID) -> list[AssetInfo]: ...
    def draft(
        self, author: UUID, project: UUID, branch: UUID, version: int | None
    ) -> tuple[int, bytes] | None: ...
    def append_draft(self, change: Change, data: bytes) -> None: ...


class UnitOfWork(Protocol):
    def open(self, *, write: bool = False) -> AbstractContextManager[ProjectStore]: ...


class ProjectStateManager:
    def __init__(self, storage: UnitOfWork) -> None:
        self._storage = storage

    @staticmethod
    def _active(store: ProjectStore, author: UUID, project: UUID) -> None:
        item = store.project(author, project)
        if item is None:
            raise NotFound()
        if item.archived:
            raise Forbidden()

    def set_project_archived(
        self,
        principal: Principal,
        grant: Grant,
        command_id: UUID,
        expected: int,
    ) -> Receipt:
        if grant.command not in (Command.ARCHIVE_PROJECT, Command.UNARCHIVE_PROJECT):
            raise Forbidden()
        principal.require(grant)
        assert grant.project_id is not None
        author, project = principal.author_id, grant.project_id
        fingerprint = digest(grant.command, str(project), str(expected))
        with self._storage.open(write=True) as store:
            item = store.project(author, project)
            if item is None:
                raise NotFound()
            previous = store.previous(author, command_id)
            if previous is not None:
                if previous[0] != fingerprint:
                    raise Conflict()
                return previous[1]
            if expected < 1 or item.version != expected:
                raise Conflict()
            receipt = Receipt(project, None, expected + 1)
            change = Change(
                grant.command,
                command_id,
                author,
                receipt,
                fingerprint,
                datetime.now(UTC),
                str(command_id),
            )
            store.set_archived(change, grant.command is Command.ARCHIVE_PROJECT, expected)
            store.record(change, item.name)
            return receipt

    @staticmethod
    def _proposal_scope(principal: Principal, grant: Grant, command: Command) -> Scope:
        if grant.command is not command:
            raise Forbidden()
        principal.require(grant)
        assert grant.project_id is not None and grant.branch_id is not None
        return principal.author_id, grant.project_id, grant.branch_id

    def read_proposals(self, principal: Principal, grant: Grant) -> list[str]:
        scope = self._proposal_scope(principal, grant, Command.READ_PROPOSAL)
        with self._storage.open() as store:
            if store.branch(*scope) is None:
                raise NotFound()
            return store.proposal_ids(scope)

    def read_proposal_queue(
        self, principal: Principal, grant: Grant, queue: object, before: UUID | None
    ) -> dict:
        scope = self._proposal_scope(principal, grant, Command.READ_PROPOSAL)
        if queue not in ("pending", "all"):
            raise ValueError("Unknown approval queue")
        with self._storage.open() as store:
            if store.branch(*scope) is None:
                raise NotFound()
            return store.proposal_queue(scope, queue, before)

    def read_proposal(
        self, principal: Principal, grant: Grant, proposal_id: UUID
    ) -> tuple[ProtectedProposal, list[Decision], list[ProtectedProposal], str]:
        scope = self._proposal_scope(principal, grant, Command.READ_PROPOSAL)
        with self._storage.open() as store:
            if store.branch(*scope) is None:
                raise NotFound()
            proposal = store.proposal(scope, proposal_id)
            if proposal is None or store.is_batch_member(proposal.id):
                raise NotFound()
            batch = store.batch_member(scope, proposal.id)
            return (
                proposal,
                store.decisions(proposal.id),
                [proposal, batch[0]] if batch else [proposal],
                batch[1] if batch else proposal.digest,
            )

    def create_batch(
        self, principal: Principal, grant: Grant, command_id: UUID, canon: str, memory: str
    ) -> str:
        scope = self._proposal_scope(principal, grant, Command.CREATE_PROPOSAL)
        validate_text(canon)
        validate_text(memory)
        author, project, branch = (str(value) for value in scope)
        fingerprint = digest("batch.create.v1", author, project, branch, canon, memory)
        with self._storage.open(write=True) as store:
            if store.branch(*scope) is None:
                raise NotFound()
            previous = store.proposal_replay(scope[0], command_id)
            if previous is not None:
                if previous[1] != fingerprint:
                    raise Conflict()
                return previous[0]
            self._active(store, scope[0], scope[1])
            now = datetime.now(UTC).isoformat()

            def change(target: Target, content: str) -> ProtectedProposal:
                base, before = store.protected_head(scope, target)
                proposal = ProtectedProposal(
                    str(uuid4()), author, project, branch, target, base, before, content, "", now
                )
                return replace(proposal, digest=proposal.computed_digest())

            first, second = change("canon", canon), change("memory", memory)
            store.insert_proposal(first)
            store.insert_proposal(second)
            store.insert_batch(first.id, second.id, digest("batch.v1", first.digest, second.digest))
            store.insert_decision(
                first.id, Decision(1, author, "create", "Draft", "", now), command_id, fingerprint
            )
            return first.id

    def create_proposal(
        self,
        principal: Principal,
        grant: Grant,
        command_id: UUID,
        target: Target,
        content: str,
        *,
        expected: int | None = None,
    ) -> str:
        scope = self._proposal_scope(principal, grant, Command.CREATE_PROPOSAL)
        if target not in ("canon", "memory"):
            raise ValueError("Invalid target")
        validate_text(content)
        author, project, branch = (str(value) for value in scope)
        fingerprint = digest(
            "create",
            author,
            project,
            branch,
            target,
            content,
            *(() if expected is None else (expected,)),
        )
        with self._storage.open(write=True) as store:
            if store.branch(*scope) is None:
                raise NotFound()
            previous = store.proposal_replay(scope[0], command_id)
            if previous is not None:
                if previous[1] != fingerprint:
                    raise Conflict()
                return previous[0]
            self._active(store, scope[0], scope[1])
            base, before = store.protected_head(scope, target)
            if expected is not None and expected != base:
                raise Conflict()
            now = datetime.now(UTC).isoformat()
            proposal = ProtectedProposal(
                str(uuid4()), author, project, branch, target, base, before, content, "", now
            )
            proposal = replace(proposal, digest=proposal.computed_digest())
            store.insert_proposal(proposal)
            store.insert_decision(
                proposal.id,
                Decision(1, author, "create", "Draft", "", now),
                command_id,
                fingerprint,
            )
            return proposal.id

    def read_entity_canon(
        self, principal: Principal, grant: Grant, entity: UUID, before: int | None
    ) -> list[tuple[int, ProtectedProposal, str]]:
        scope = self._proposal_scope(principal, grant, Command.READ_PROPOSAL)
        with self._storage.open() as store:
            if store.branch(*scope) is None:
                raise NotFound()
            return store.entity_revisions(scope, entity, before)

    def read_protected_revision(
        self,
        principal: Principal,
        grant: Grant,
        target: Target,
        before: int | None,
    ) -> tuple[str, int, str, str] | None:
        scope = self._proposal_scope(principal, grant, Command.READ_PROPOSAL)
        with self._storage.open() as store:
            if store.branch(*scope) is None:
                raise NotFound()
            entries = store.protected_history(scope, target, before, 1)
            if not entries:
                return None
            proposal, version, at = entries[0]
            return proposal.after_text, version, at, store.approval_id(proposal.id)

    def read_entity_revision(
        self, principal: Principal, grant: Grant, entity: UUID, version: int
    ) -> tuple[int, ProtectedProposal, str]:
        scope = self._proposal_scope(principal, grant, Command.READ_PROPOSAL)
        with self._storage.open() as store:
            if store.branch(*scope) is None:
                raise NotFound()
            entry = store.entity_revision(scope, entity, version)
            if entry is None:
                raise NotFound()
            return entry

    def create_entity_proposal(
        self,
        principal: Principal,
        grant: Grant,
        command_id: UUID,
        entity: UUID,
        base: int,
        *,
        draft_version: int | None = None,
        manuscript_revision: int | None = None,
        restore_version: int | None = None,
    ) -> str:
        scope = self._proposal_scope(principal, grant, Command.CREATE_PROPOSAL)
        if (draft_version is None) == (restore_version is None):
            raise ValueError("Specify exactly one Canon source")
        author, project, branch = map(str, scope)
        fingerprint = digest(
            "entity.create.v1",
            author,
            project,
            branch,
            str(entity),
            base,
            draft_version,
            manuscript_revision,
            restore_version,
        )
        with self._storage.open(write=True) as store:
            if store.branch(*scope) is None:
                raise NotFound()
            previous = store.proposal_replay(scope[0], command_id)
            if previous is not None:
                if previous[1] != fingerprint:
                    raise Conflict()
                return previous[0]
            self._active(store, scope[0], scope[1])
            current = store.entity_revision(scope, entity, None)
            live_version, before = (
                (0, "") if current is None else (current[0], current[1].after_text)
            )
            if base != live_version:
                raise Conflict()
            if restore_version is not None:
                if (
                    draft_version is not None
                    or manuscript_revision is not None
                    or restore_version >= base
                ):
                    raise ValueError("Select an earlier applied revision")
                restored = store.entity_revision(scope, entity, restore_version)
                if restored is None:
                    raise NotFound()
                original = restored[1]
                assert original.subject is not None
                subject, content = (
                    replace(original.subject, restore_version=restore_version),
                    original.after_text,
                )
            else:
                assert draft_version is not None
                subject, content = store.entity_source(
                    scope, entity, draft_version, manuscript_revision
                )
            if current is not None and current[1].subject == subject and before == content:
                raise Conflict()
            now = datetime.now(UTC).isoformat()
            proposal = ProtectedProposal(
                str(uuid4()),
                author,
                project,
                branch,
                "canon",
                base,
                before,
                content,
                "",
                now,
                subject,
            )
            proposal = replace(proposal, digest=proposal.computed_digest())
            store.insert_proposal(proposal)
            store.insert_decision(
                proposal.id,
                Decision(1, author, "create", "Draft", "", now),
                command_id,
                fingerprint,
            )
            return proposal.id

    def decide_proposal(
        self,
        principal: Principal,
        grant: Grant,
        command_id: UUID,
        proposal_id: UUID,
        action: str,
        expected_digest: str,
        note: str,
    ) -> Decision:
        command = Command.APPLY_PROPOSAL if action == "apply" else Command.TRANSITION_PROPOSAL
        scope = self._proposal_scope(principal, grant, command)
        validate_text(note, 2048)
        fingerprint = digest(str(proposal_id), action, expected_digest, note)
        with self._storage.open(write=True) as store:
            proposal = store.proposal(scope, proposal_id)
            if proposal is None or store.is_batch_member(proposal.id):
                raise NotFound()
            replay = store.proposal_replay(scope[0], command_id)
            if replay is not None:
                if replay[:2] != (proposal.id, fingerprint):
                    raise Conflict()
                return replay[2]
            self._active(store, scope[0], scope[1])
            batch = store.batch_member(scope, proposal.id)
            if (batch[1] if batch else proposal.digest) != expected_digest:
                raise Conflict()
            previous = store.decisions(proposal.id)[-1]
            now = datetime.now(UTC)
            changes = [proposal, batch[0]] if batch else [proposal]
            if batch and (
                proposal.target != "canon"
                or batch[0].target != "memory"
                or proposal.subject is not None
                or batch[0].subject is not None
                or digest("batch.v1", proposal.digest, batch[0].digest) != batch[1]
            ):
                raise Conflict()

            def outcome(item: ProtectedProposal) -> tuple[str, str]:
                if item.subject is None:
                    live_version, live_text = store.protected_head(scope, item.target)
                else:
                    entity = store.entity_revision(scope, UUID(item.subject.id), None)
                    live_version, live_text = (
                        (0, "") if entity is None else (entity[0], entity[1].after_text)
                    )
                return advance(item, previous, action, live_version, live_text, now)

            outcomes = [outcome(item) for item in changes]
            state, reason = next((outcome for outcome in outcomes if outcome[1]), outcomes[0])
            decision = Decision(
                previous.sequence + 1, str(scope[0]), action, state, reason or note, now.isoformat()
            )
            if state == "Applied":
                for item in changes:
                    store.apply_proposal(item)
                store.record(
                    Change(
                        command,
                        command_id,
                        scope[0],
                        Receipt(scope[1], scope[2], proposal.base + 1),
                        fingerprint,
                        now,
                        str(proposal_id),
                        proposal.subject.id if proposal.subject else None,
                    ),
                    "",
                )
            store.insert_decision(proposal.id, decision, command_id, fingerprint)
            return decision

    def list_projects(self, principal: Principal) -> list[Project]:
        principal.require(Grant(Command.LIST_PROJECTS))
        with self._storage.open() as store:
            return store.projects(principal.author_id)

    def list_branches(self, principal: Principal, project: UUID) -> list[Branch]:
        principal.require(Grant(Command.LIST_BRANCHES, project))
        with self._storage.open() as store:
            if store.project(principal.author_id, project) is None:
                raise NotFound()
            return store.branches(principal.author_id, project)

    def read_workspace(
        self,
        principal: Principal,
        target: Grant,
        *,
        version: int | None,
        before: int | None,
    ) -> tuple[int, bytes] | list[RevisionInfo] | list[AssetInfo]:
        if target.command not in (Command.READ_ORDINARY_CONTENT, Command.LIST_ASSETS):
            raise Forbidden()
        principal.require(target)
        project, branch, author = target.project_id, target.branch_id, principal.author_id
        assert project is not None and branch is not None
        with self._storage.open() as store:
            if store.branch(author, project, branch) is None:
                raise NotFound()
            if target.command is Command.LIST_ASSETS:
                return store.assets(author, project, branch)
            if before is not None:
                return store.revisions(author, project, branch, before)
            draft = store.draft(author, project, branch, version)
            if draft is None and version is not None:
                raise NotFound()
            return draft or (0, b"")

    def write_draft(
        self,
        principal: Principal,
        target: Grant,
        *,
        command_id: UUID,
        expected: int,
        content: str | None = None,
        source: int | None = None,
    ) -> Receipt:
        command = target.command
        if command not in (Command.SAVE_DRAFT, Command.SNAPSHOT_DRAFT, Command.RESTORE_DRAFT):
            raise Forbidden()
        principal.require(target)
        project, branch, author = target.project_id, target.branch_id, principal.author_id
        assert project is not None and branch is not None
        data = content.encode("utf-8") if content is not None else None
        if (
            type(expected) is not int
            or not 0 <= expected < 2**53 - 1
            or (command is Command.SAVE_DRAFT) != (data is not None)
            or (command is Command.RESTORE_DRAFT) != (source is not None)
            or (data is not None and len(data) > 256 * 1024)
            or (source is not None and (type(source) is not int or not 1 <= source <= expected))
        ):
            raise ValueError("Invalid draft parameters")
        fingerprint = sha256(
            dumps(
                [
                    command,
                    str(project),
                    str(branch),
                    expected,
                    source,
                    sha256(data).hexdigest() if data is not None else None,
                ]
            ).encode()
        ).hexdigest()
        with self._storage.open(write=True) as store:
            if store.branch(author, project, branch) is None:
                raise NotFound()
            previous = store.previous(author, command_id)
            if previous is not None:
                if previous[0] != fingerprint:
                    raise Conflict()
                return previous[1]
            self._active(store, author, project)
            latest = store.draft(author, project, branch, None)
            if expected != (latest[0] if latest else 0):
                raise Conflict()
            if data is None:
                selected = (
                    latest if source is None else store.draft(author, project, branch, source)
                )
                if selected is None:
                    raise NotFound()
                data = selected[1]
            receipt = Receipt(project, branch, expected + 1)
            change = Change(
                command,
                command_id,
                author,
                receipt,
                fingerprint,
                datetime.now(UTC),
                str(command_id),
            )
            store.append_draft(change, data)
            store.record(change, "")
            return receipt

    def read_project(self, principal: Principal, project_id: UUID) -> Project:
        principal.require(Grant(Command.READ_PROJECT, project_id))
        with self._storage.open() as store:
            project = store.project(principal.author_id, project_id)
            if project is None:
                raise NotFound()
            return project

    def read_branch(self, principal: Principal, project_id: UUID, branch_id: UUID) -> Branch:
        principal.require(Grant(Command.READ_BRANCH, project_id, branch_id))
        with self._storage.open() as store:
            branch = store.branch(principal.author_id, project_id, branch_id)
            if branch is None:
                raise NotFound()
            return branch

    def execute(
        self,
        principal: Principal,
        target: Grant,
        *,
        command_id: UUID,
        name: str,
        expected_version: int | None = None,
        correlation_id: str,
    ) -> Receipt:
        if target.command not in (
            Command.CREATE_PROJECT,
            Command.RENAME_PROJECT,
            Command.RENAME_BRANCH,
            Command.CREATE_BRANCH,
        ):
            raise Forbidden()
        principal.require(target)
        author, project_id, branch_id = principal.author_id, target.project_id, target.branch_id
        name = ordinary_name(name)
        fingerprint = sha256(
            dumps(
                [
                    target.command,
                    str(project_id),
                    str(branch_id),
                    name,
                    expected_version,
                ],
                ensure_ascii=False,
            ).encode("utf-8")
        ).hexdigest()

        with self._storage.open(write=True) as store:
            if target.command is Command.CREATE_PROJECT:
                if expected_version is not None or store.author(author) is None:
                    raise Forbidden()
            elif project_id is None or (
                (
                    store.branch(author, project_id, branch_id)
                    if branch_id is not None
                    else store.project(author, project_id)
                )
                is None
            ):
                raise NotFound()

            previous = store.previous(author, command_id)
            if previous is not None:
                if previous[0] != fingerprint:
                    raise Conflict()
                return previous[1]

            if project_id is not None:
                self._active(store, author, project_id)
            now = datetime.now(UTC)
            if project_id is None:
                project_id, branch_id = uuid4(), uuid4()
                receipt = Receipt(project_id, branch_id, 1)
                store.create(
                    Project(project_id, author, name, 1, now, now),
                    Branch(branch_id, project_id, "main", 1, now, now),
                )
            elif target.command is Command.CREATE_BRANCH:
                if expected_version is None or expected_version < 1:
                    raise Conflict()
                branch_id = uuid4()
                store.create_branch(
                    Branch(branch_id, project_id, name, 1, now, now), expected_version
                )
                receipt = Receipt(project_id, branch_id, 1)
            else:
                if expected_version is None or expected_version < 1:
                    raise Conflict()
                receipt = Receipt(project_id, branch_id, expected_version + 1)
            change = Change(
                target.command, command_id, author, receipt, fingerprint, now, correlation_id
            )
            if target.command in (Command.RENAME_PROJECT, Command.RENAME_BRANCH):
                assert expected_version is not None
                store.rename(change, name, expected_version)
            store.record(change, name)
            return receipt
