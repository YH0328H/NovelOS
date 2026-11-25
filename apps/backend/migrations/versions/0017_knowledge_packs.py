"""Branch-scoped, versioned collections of research revisions."""

from alembic import op
from sqlalchemy import text

revision = "0017_knowledge_packs"
down_revision = "0016_analysis_outcomes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE knowledge_packs (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), command_id TEXT NOT NULL,
        name TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), at TEXT NOT NULL,
        PRIMARY KEY(author_id,project_id,branch_id,id,version), UNIQUE(author_id,command_id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    op.execute("""CREATE TABLE knowledge_pack_members (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        pack_id TEXT NOT NULL, pack_version INTEGER NOT NULL,
        note_id TEXT NOT NULL, note_version INTEGER NOT NULL,
        PRIMARY KEY(author_id,project_id,branch_id,pack_id,pack_version,note_id),
        FOREIGN KEY(author_id,project_id,branch_id,pack_id,pack_version)
            REFERENCES knowledge_packs(author_id,project_id,branch_id,id,version),
        FOREIGN KEY(author_id,project_id,branch_id,note_id,note_version)
            REFERENCES research_revisions(author_id,project_id,branch_id,id,version)
    )""")
    op.execute("""CREATE INDEX ix_knowledge_note ON knowledge_pack_members
        (author_id,project_id,branch_id,note_id,note_version)""")
    for table in ("knowledge_packs", "knowledge_pack_members"):
        for verb in ("UPDATE", "DELETE"):
            op.execute(f"""CREATE TRIGGER {table}_{verb.lower()}_immutable BEFORE {verb} ON {table}
                BEGIN SELECT RAISE(ABORT,'immutable knowledge pack revision'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM knowledge_packs)")
    ):
        raise RuntimeError("Restore a backup instead of removing knowledge pack history.")
    op.drop_table("knowledge_pack_members")
    op.drop_table("knowledge_packs")
