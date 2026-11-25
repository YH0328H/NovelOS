"""Branch-scoped extension definitions with immutable revision history."""

from alembic import op
from sqlalchemy import text

revision = "0015_capability_revisions"
down_revision = "0014_style_profiles"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE capability_revisions (
        id TEXT NOT NULL, author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version>0), command_id TEXT NOT NULL,
        name TEXT NOT NULL, instruction TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
        at TEXT NOT NULL,
        PRIMARY KEY(author_id,project_id,branch_id,id,version), UNIQUE(author_id,command_id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    for verb in ("UPDATE", "DELETE"):
        op.execute(f"""CREATE TRIGGER capability_{verb.lower()}_immutable BEFORE {verb} ON capability_revisions
            BEGIN SELECT RAISE(ABORT,'immutable capability revision'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM capability_revisions)")
    ):
        raise RuntimeError("Restore a backup instead of removing capability history.")
    op.drop_table("capability_revisions")
