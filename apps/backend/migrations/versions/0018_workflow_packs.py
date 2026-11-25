"""Immutable author-defined workflow plans."""

from alembic import op
from sqlalchemy import text

revision = "0018_workflow_packs"
down_revision = "0017_knowledge_packs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE workflow_packs (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), command_id TEXT NOT NULL,
        name TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
        graph TEXT NOT NULL CHECK(json_valid(graph)), at TEXT NOT NULL,
        PRIMARY KEY(author_id,project_id,branch_id,id,version), UNIQUE(author_id,command_id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    for verb in ("UPDATE", "DELETE"):
        op.execute(f"""CREATE TRIGGER workflow_packs_{verb.lower()}_immutable BEFORE {verb} ON workflow_packs
            BEGIN SELECT RAISE(ABORT,'immutable workflow pack'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM workflow_packs)")
    ):
        raise RuntimeError("Restore a backup instead of removing workflow packs.")
    op.drop_table("workflow_packs")
