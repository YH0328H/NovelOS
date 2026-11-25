"""Persistent, author-scoped workflow runs and node checkpoints."""

from alembic import op
from sqlalchemy import text

revision = "0013_workflows"
down_revision = "0012_entity_canon"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE workflow_runs (
        id TEXT PRIMARY KEY, author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        chapter_id TEXT NOT NULL, chapter_version INTEGER NOT NULL CHECK(chapter_version>0),
        definition TEXT NOT NULL, request TEXT NOT NULL, owner TEXT, state TEXT NOT NULL CHECK(state IN
          ('Queued','Running','Paused','Cancelled','Failed','Reviewing','Completed')),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    op.execute("""CREATE TABLE workflow_nodes (
        run_id TEXT NOT NULL REFERENCES workflow_runs(id), node_id TEXT NOT NULL,
        attempt INTEGER NOT NULL CHECK(attempt>0), state TEXT NOT NULL CHECK(state IN
          ('Running','Succeeded','Failed','Interrupted')),
        policy TEXT NOT NULL, output TEXT, error TEXT, started_at TEXT NOT NULL, finished_at TEXT,
        tokens INTEGER NOT NULL DEFAULT 0 CHECK(tokens>=0),
        PRIMARY KEY(run_id,node_id,attempt)
    )""")
    op.execute("""CREATE TABLE workflow_actions (
        author_id TEXT NOT NULL, command_id TEXT NOT NULL, run_id TEXT NOT NULL REFERENCES workflow_runs(id),
        action TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(author_id,command_id)
    )""")
    op.execute("CREATE INDEX ix_workflow_scope ON workflow_runs(author_id,project_id,branch_id,id)")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM workflow_runs)")
    ):
        raise RuntimeError("Restore a backup instead of removing workflow history.")
    for table in ("workflow_actions", "workflow_nodes", "workflow_runs"):
        op.drop_table(table)
