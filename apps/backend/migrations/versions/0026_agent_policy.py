"""Persist per-agent restrictions independently of definition versions."""

from alembic import op
from sqlalchemy import text

revision = "0026_agent_policy"
down_revision = "0025_scoped_workflow_policy"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE agent_policy (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        agent_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
        block_generation INTEGER NOT NULL CHECK(block_generation IN (0,1)),
        block_review INTEGER NOT NULL CHECK(block_review IN (0,1)),
        PRIMARY KEY(author_id,project_id,branch_id,agent_id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM agent_policy)")
    ):
        raise RuntimeError("Restore a backup instead of discarding agent policy.")
    op.drop_table("agent_policy")
