"""Immutable revisions for branch-local provisional research notes."""

from alembic import op
from sqlalchemy import text

revision = "0010_research_notes"
down_revision = "0009_manuscript_provenance"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE research_revisions (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0), command_id TEXT NOT NULL,
        payload TEXT NOT NULL, checksum TEXT NOT NULL CHECK(length(checksum)=64), at TEXT NOT NULL,
        PRIMARY KEY(author_id,project_id,branch_id,id,version), UNIQUE(author_id,command_id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    for action in ("UPDATE", "DELETE"):
        op.execute(f"""CREATE TRIGGER research_revisions_{action.lower()}_immutable
            BEFORE {action} ON research_revisions
            BEGIN SELECT RAISE(ABORT, 'immutable research revision'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT 1 FROM research_revisions LIMIT 1")
    ):
        raise RuntimeError("Refusing to discard research history; restore a verified backup.")
    op.drop_table("research_revisions")
