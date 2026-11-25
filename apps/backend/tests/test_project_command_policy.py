from uuid import uuid4

import pytest

from novelos_api.project_domain.model import Command, Forbidden, Grant, NotFound, Principal


def test_explicit_permission_and_exact_scope_are_separate() -> None:
    project, branch = uuid4(), uuid4()
    grant = Grant(Command.READ_BRANCH, project, branch)
    principal = Principal(uuid4(), frozenset({grant}))
    principal.require(grant)
    with pytest.raises(Forbidden):
        principal.require(Grant(Command.RENAME_BRANCH, project, branch))
    for wrong in (
        Grant(Command.READ_BRANCH, project, uuid4()),
        Grant(Command.READ_BRANCH, uuid4(), branch),
    ):
        with pytest.raises(NotFound):
            principal.require(wrong)
    with pytest.raises(Forbidden):
        Principal(principal.author_id, principal.grants, kind="agent").require(grant)


def test_no_wildcard_grant_or_protected_command() -> None:
    with pytest.raises(ValueError):
        Grant(Command.RENAME_BRANCH, uuid4())
    with pytest.raises(ValueError):
        Grant(Command.CREATE_PROJECT, uuid4())
    with pytest.raises(ValueError):
        Command("canon.change")
