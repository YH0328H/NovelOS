"""Prepare a verified upgrade candidate without switching or overwriting the live store."""

from pathlib import Path

from alembic import command as migration
from alembic.config import Config

from novelos_api.connector_calls import CONNECTOR_CALLS_REVISION
from novelos_api.desktop_workspace import _url
from novelos_api.project_domain.recovery import DATABASE, Backup, _verify, backup, restore


def prepare_upgrade(live: Path, repository: Path, candidate: Path) -> Backup:
    source = backup(live, repository)
    restore(repository, source.id, candidate)
    upgrade_candidate(candidate)
    return source


def upgrade_candidate(candidate: Path) -> None:
    file = candidate / DATABASE
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.cmd_opts = type("Options", (), {"x": [f"db={_url(file)}"]})()
    migration.upgrade(config, CONNECTOR_CALLS_REVISION)
    _verify(file)
