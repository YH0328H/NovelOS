from alembic import op
from sqlalchemy import text

revision = "0027_connector_calls"
down_revision = "0026_agent_policy"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE IF NOT EXISTS connector_calls (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        id TEXT NOT NULL, name TEXT NOT NULL, revision TEXT NOT NULL,
        started_at TEXT NOT NULL, finished_at TEXT,
        state TEXT NOT NULL CHECK(state IN ('Uncertain','Completed','ToolError','Changed')),
        PRIMARY KEY(author_id,id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS connector_calls_scope ON connector_calls(author_id,project_id,branch_id,started_at DESC,id)"
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.execute(text("SELECT 1 FROM connector_calls LIMIT 1")).first() is not None:
        raise RuntimeError("Restore a backup instead of discarding connector calls.")
    op.drop_index("connector_calls_scope", table_name="connector_calls")
    op.drop_table("connector_calls")
