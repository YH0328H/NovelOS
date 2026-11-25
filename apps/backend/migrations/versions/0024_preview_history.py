"""Durable lifecycle of public preview tasks and their model calls."""

from alembic import op
from sqlalchemy import text

revision = "0024_preview_history"
down_revision = "0023_workflow_restrictions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE public_preview_runs (
        id TEXT PRIMARY KEY, author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('writer','continuity','intents','directions',
            'agent:world','agent:character','agent:story','agent:impact','agent:memory')),
        target_id TEXT NOT NULL, target_version INTEGER NOT NULL CHECK(target_version>0),
        started_at TEXT NOT NULL, finished_at TEXT,
        status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','cancelled')),
        CHECK((status='running')=(finished_at IS NULL)),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    op.execute("""CREATE INDEX ix_public_preview_scope
        ON public_preview_runs(author_id,project_id,branch_id,started_at,id)""")
    op.execute(
        "ALTER TABLE public_model_calls ADD COLUMN preview_id TEXT REFERENCES public_preview_runs(id)"
    )
    op.execute(
        "CREATE INDEX ix_public_model_preview ON public_model_calls(preview_id,started_at,id)"
    )


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM public_preview_runs)")
    ):
        raise RuntimeError("Restore a backup instead of discarding preview task history.")
    op.drop_index("ix_public_model_preview", table_name="public_model_calls")
    op.execute("ALTER TABLE public_model_calls DROP COLUMN preview_id")
    op.drop_table("public_preview_runs")
