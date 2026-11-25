"""Keep archived projects readable without allowing new writes."""

from alembic import op
from sqlalchemy import text

revision = "0006_project_archive"
down_revision = "0005_proposal_batches"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))"
    )


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("""SELECT
        EXISTS(SELECT 1 FROM projects WHERE archived=1) OR
        EXISTS(SELECT 1 FROM project_audit WHERE command IN ('project.archive','project.unarchive'))
    """)
    ):
        raise RuntimeError("Restore a verified backup to a new path; archive history exists.")
    op.execute("ALTER TABLE projects DROP COLUMN archived")
