import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text

from novelos_api.core.config import Settings
from novelos_api.core.database import Database
from novelos_api.main import create_app

BACKEND = Path(__file__).resolve().parents[1]


def test_lifecycle_does_not_initialize_or_migrate(tmp_path: Path) -> None:
    file = tmp_path / "isolated.db"
    url = f"sqlite:///{file.as_posix()}"
    app = create_app(Settings(database_url=url))
    assert not file.exists()
    with TestClient(app) as client:
        assert client.get("/api/v1/health").status_code == 200
        assert not file.exists()
        db: Database = app.state.database
        with db.session() as session:
            assert session.scalar(text("PRAGMA foreign_keys")) == 1
        assert inspect(db.engine).get_table_names() == []
    assert app.state.database is None
    file.rename(tmp_path / "released.db")


def test_explicit_migration_round_trip(tmp_path: Path) -> None:
    file = tmp_path / "migration.db"
    url = f"sqlite:///{file.as_posix()}"
    args = [sys.executable, "-m", "alembic"]
    missing = subprocess.run(
        [*args, "upgrade", "head"], cwd=BACKEND, capture_output=True, text=True, check=False
    )
    assert missing.returncode != 0
    assert "Pass an explicit SQLite file URL" in missing.stderr
    assert not file.exists()

    for operation, revision, expected in (
        ("upgrade", "head", "0001_foundation"),
        ("upgrade", "head", "0001_foundation"),
        ("downgrade", "base", None),
        ("upgrade", "head", "0001_foundation"),
    ):
        result = subprocess.run(
            [*args, "-x", f"db={url}", operation, revision],
            cwd=BACKEND,
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        db = Database(url)
        try:
            with db.session() as session:
                assert session.scalar(text("SELECT version_num FROM alembic_version")) == expected
            assert inspect(db.engine).get_table_names() == ["alembic_version"]
        finally:
            db.close()
    file.rename(tmp_path / "released-migration.db")


@pytest.mark.parametrize("url", ["postgresql://localhost/test", "sqlite:///file:db?uri=true"])
def test_database_rejects_unapproved_urls(url: str) -> None:
    with pytest.raises(ValueError, match="local SQLite"):
        Database(url)
