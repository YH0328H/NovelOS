from alembic import context

from novelos_api.core.database import build_engine, sqlite_url

database_url = context.get_x_argument(as_dictionary=True).get("db")
if not database_url or sqlite_url(database_url).database == ":memory:":
    raise ValueError("Pass an explicit SQLite file URL with -x db=sqlite:///path/to/database.db.")

if context.is_offline_mode():
    context.configure(url=database_url, literal_binds=True, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()
else:
    engine = build_engine(database_url)
    try:
        with engine.begin() as connection:
            # Python's legacy SQLite mode does not start a transaction on DDL.
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            context.configure(connection=connection, render_as_batch=True)
            with context.begin_transaction():
                context.run_migrations()
    finally:
        engine.dispose()
