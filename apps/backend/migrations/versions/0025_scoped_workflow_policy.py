"""Versioned restrictions for workflow definitions and individual runs."""

from alembic import op
from sqlalchemy import text

revision = "0025_scoped_workflow_policy"
down_revision = "0024_preview_history"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE scoped_workflow_policy (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        level TEXT NOT NULL CHECK(level IN ('workflow','task')), subject TEXT NOT NULL CHECK(length(subject)>0),
        version INTEGER NOT NULL CHECK(version>0), denied TEXT NOT NULL,
        CHECK(json_valid(denied) AND json_type(denied)='array'),
        PRIMARY KEY(author_id,project_id,branch_id,level,subject),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM scoped_workflow_policy)")
    ):
        raise RuntimeError("Restore a backup instead of discarding scoped workflow policy.")
    op.drop_table("scoped_workflow_policy")
