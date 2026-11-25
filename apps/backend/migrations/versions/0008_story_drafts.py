"""Branch-scoped immutable story draft revisions."""

from alembic import op
from sqlalchemy import text

revision = "0008_story_drafts"
down_revision = "0007_blueprint_revisions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE story_draft_revisions (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0),
        command_id TEXT NOT NULL, request_hash TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(length(payload) <= 65536), checksum TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (author_id,project_id,branch_id,id,version),
        UNIQUE (author_id,command_id),
        FOREIGN KEY (author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY (project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    for action in ("UPDATE", "DELETE"):
        op.execute(f"""CREATE TRIGGER story_draft_revisions_{action.lower()}_immutable
            BEFORE {action} ON story_draft_revisions
            BEGIN SELECT RAISE(ABORT, 'immutable story draft revision'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT 1 FROM story_draft_revisions LIMIT 1")
    ):
        raise RuntimeError("Refusing to drop story draft history; restore a verified backup.")
    op.drop_table("story_draft_revisions")
