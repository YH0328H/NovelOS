"""Author-selected analysis outcomes pinned to their source revisions."""

from alembic import op
from sqlalchemy import text

revision = "0016_analysis_outcomes"
down_revision = "0015_capability_revisions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE analysis_outcomes (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        id TEXT NOT NULL, target_id TEXT NOT NULL, target_version INTEGER NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload)), saved_at TEXT NOT NULL,
        PRIMARY KEY (author_id,project_id,branch_id,id),
        FOREIGN KEY (author_id,project_id,branch_id,target_id,target_version)
            REFERENCES story_draft_revisions(author_id,project_id,branch_id,id,version)
    )""")
    op.execute("""CREATE TRIGGER analysis_outcome_immutable BEFORE UPDATE ON analysis_outcomes
        BEGIN SELECT RAISE(ABORT,'immutable analysis outcome'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM analysis_outcomes)")
    ):
        raise RuntimeError("Restore a backup instead of removing saved analysis outcomes.")
    op.drop_table("analysis_outcomes")
