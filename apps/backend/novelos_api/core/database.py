from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from sqlite3 import Connection
from typing import Any

from sqlalchemy import URL, Engine, create_engine, event, make_url
from sqlalchemy.orm import Session, sessionmaker

from novelos_api.core.local_paths import native_path


def sqlite_url(value: str) -> URL:
    url = make_url(value)
    if (
        url.drivername not in {"sqlite", "sqlite+pysqlite"}
        or not url.database
        or url.database.startswith("file:")
        or url.query
        or url.host is not None
        or url.port is not None
        or url.username is not None
        or url.password is not None
    ):
        raise ValueError("Expected a local SQLite database URL without URI options.")
    return url


def build_engine(value: str) -> Engine:
    engine = create_engine(sqlite_url(value), connect_args={"timeout": 5})

    @event.listens_for(engine, "do_connect")
    def use_native_path(_: object, __: object, args: list[Any], ___: object) -> None:
        if args[0] != ":memory:":
            args[0] = str(native_path(Path(args[0])))

    @event.listens_for(engine, "connect")
    def configure(connection: Connection, _: object) -> None:
        cursor = connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
        finally:
            cursor.close()

    return engine


class Database:
    def __init__(self, url: str) -> None:
        self.engine = build_engine(url)
        self._sessions = sessionmaker(self.engine)

    @contextmanager
    def session(self) -> Iterator[Session]:
        with self._sessions() as session:
            yield session

    def close(self) -> None:
        self.engine.dispose()
