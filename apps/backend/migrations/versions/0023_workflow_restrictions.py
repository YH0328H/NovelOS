"""Author-controlled restrictions on registered workflow model capabilities."""

from alembic import op
from sqlalchemy import text

revision = "0023_workflow_restrictions"
down_revision = "0022_public_model_calls"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE workflow_restrictions (
        author_id TEXT NOT NULL, project_id TEXT, branch_id TEXT,
        project_key TEXT GENERATED ALWAYS AS (coalesce(project_id,'')) STORED,
        branch_key TEXT GENERATED ALWAYS AS (coalesce(branch_id,'')) STORED,
        version INTEGER NOT NULL CHECK(version>0), denied TEXT NOT NULL,
        CHECK(branch_id IS NULL OR project_id IS NOT NULL),
        CHECK(json_valid(denied) AND json_type(denied)='array'),
        UNIQUE(author_id,project_key,branch_key),
        FOREIGN KEY(author_id) REFERENCES authors(id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM workflow_restrictions)")
    ):
        raise RuntimeError("Restore a backup instead of discarding workflow restrictions.")
    op.drop_table("workflow_restrictions")
