"""Author and project daily limits for workflow model calls."""

from alembic import op
from sqlalchemy import text

revision = "0019_workflow_budgets"
down_revision = "0018_workflow_packs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE workflow_budgets (
        author_id TEXT NOT NULL, project_key TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version>0),
        daily_tokens INTEGER CHECK(daily_tokens>=0), PRIMARY KEY(author_id,project_key)
    )""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM workflow_budgets)")
    ):
        raise RuntimeError("Restore a backup instead of discarding user budget settings.")
    op.drop_table("workflow_budgets")
