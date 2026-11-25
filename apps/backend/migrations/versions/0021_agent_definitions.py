"""Branch-scoped custom specialist definitions."""

from alembic import op
from sqlalchemy import text

revision = "0021_agent_definitions"
down_revision = "0020_model_usage"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE agent_definitions (
        id TEXT NOT NULL, author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version>0), command_id TEXT NOT NULL,
        name TEXT NOT NULL, instruction TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
        at TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('world','character','story','impact','memory')),
        PRIMARY KEY(author_id,project_id,branch_id,id,version), UNIQUE(author_id,command_id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    for verb in ("UPDATE", "DELETE"):
        op.execute(f"""CREATE TRIGGER agent_{verb.lower()}_immutable BEFORE {verb} ON agent_definitions
            BEGIN SELECT RAISE(ABORT,'immutable agent definition'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM agent_definitions)")
    ):
        raise RuntimeError("Restore a backup instead of removing agent definitions.")
    op.drop_table("agent_definitions")
