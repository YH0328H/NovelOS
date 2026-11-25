"""Append-only, scope-specific author-confirmed style profiles."""

from alembic import op
from sqlalchemy import text

revision = "0014_style_profiles"
down_revision = "0013_workflows"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE style_revisions (
        id TEXT NOT NULL UNIQUE, author_id TEXT NOT NULL REFERENCES authors(id),
        profile TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
        command_id TEXT NOT NULL, content TEXT NOT NULL,
        frozen INTEGER NOT NULL CHECK(frozen IN (0,1)), at TEXT NOT NULL,
        PRIMARY KEY(author_id,profile,version), UNIQUE(author_id,command_id)
    )""")
    for verb in ("UPDATE", "DELETE"):
        op.execute(f"""CREATE TRIGGER style_{verb.lower()}_immutable BEFORE {verb} ON style_revisions
            BEGIN SELECT RAISE(ABORT,'immutable style revision'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM style_revisions)")
    ):
        raise RuntimeError("Restore a backup instead of removing style history.")
    op.drop_table("style_revisions")
