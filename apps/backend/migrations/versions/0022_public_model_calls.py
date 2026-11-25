"""Operational metrics for public previews, without prompts or results."""

from alembic import op
from sqlalchemy import text

revision = "0022_public_model_calls"
down_revision = "0021_agent_definitions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE public_model_calls (
        id TEXT PRIMARY KEY, author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('writer','continuity','intents','directions',
            'agent:world','agent:character','agent:story','agent:impact','agent:memory')),
        started_at TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('Pending','Succeeded','Failed')),
        tokens INTEGER NOT NULL CHECK(tokens>=0), provider TEXT, model TEXT,
        input_tokens INTEGER CHECK(input_tokens>=0), output_tokens INTEGER CHECK(output_tokens>=0),
        elapsed_ms INTEGER CHECK(elapsed_ms>=0),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    op.execute(
        "CREATE INDEX ix_public_model_scope ON public_model_calls(author_id,project_id,branch_id,started_at)"
    )


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM public_model_calls)")
    ):
        raise RuntimeError("Restore a backup instead of discarding model call history.")
    op.drop_table("public_model_calls")
