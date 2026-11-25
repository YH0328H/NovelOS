"""Daily aggregate token accounting for direct model calls."""

from alembic import op
from sqlalchemy import text

revision = "0020_model_usage"
down_revision = "0019_workflow_budgets"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE direct_model_usage (
        author_id TEXT NOT NULL REFERENCES authors(id),
        project_id TEXT NOT NULL REFERENCES projects(id),
        day TEXT NOT NULL, tokens INTEGER NOT NULL CHECK(tokens>=0),
        PRIMARY KEY(author_id,day,project_id)
    )""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM direct_model_usage)")
    ):
        raise RuntimeError("Restore a backup instead of discarding model usage.")
    op.drop_table("direct_model_usage")
