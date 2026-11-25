"""Append-only branch-scoped creative planning revisions."""

from alembic import op
from sqlalchemy import text

revision = "0007_blueprint_revisions"
down_revision = "0006_project_archive"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE blueprint_revisions (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        blueprint_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0),
        command_id TEXT NOT NULL, action TEXT NOT NULL, request_hash TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(length(payload) <= 524288), checksum TEXT NOT NULL,
        created_at TEXT NOT NULL, status TEXT NOT NULL,
        PRIMARY KEY(author_id,project_id,branch_id,blueprint_id,version),
        UNIQUE(author_id,command_id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    for action in ("UPDATE", "DELETE"):
        op.execute(f"""CREATE TRIGGER blueprint_revisions_{action.lower()}_immutable
            BEFORE {action} ON blueprint_revisions
            BEGIN SELECT RAISE(ABORT, 'immutable blueprint revision'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM blueprint_revisions)")
    ):
        raise RuntimeError("Refusing to drop blueprint history; restore a verified backup.")
    op.drop_table("blueprint_revisions")
