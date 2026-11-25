"""Version approved story entities independently of branch-wide Canon."""

from alembic import op
from sqlalchemy import text

revision = "0012_entity_canon"
down_revision = "0011_research_search"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE protected_proposals ADD COLUMN subject_json TEXT")
    op.execute("""CREATE TABLE entity_canon_revisions (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        entity_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
        proposal_id TEXT NOT NULL UNIQUE,
        PRIMARY KEY(author_id,project_id,branch_id,entity_id,version),
        FOREIGN KEY(proposal_id,author_id) REFERENCES protected_proposals(id,author_id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    for action in ("UPDATE", "DELETE"):
        op.execute(f"""CREATE TRIGGER entity_canon_{action.lower()}_immutable
            BEFORE {action} ON entity_canon_revisions
            BEGIN SELECT RAISE(ABORT,'immutable Canon history'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM protected_proposals WHERE subject_json IS NOT NULL)")
    ):
        raise RuntimeError("Restore a backup instead of removing entity Canon history.")
    op.drop_table("entity_canon_revisions")
    op.execute("ALTER TABLE protected_proposals DROP COLUMN subject_json")
