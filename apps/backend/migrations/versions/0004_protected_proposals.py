"""Immutable protected change sets, decision history and applied revisions."""

from alembic import op
from sqlalchemy import text

revision = "0004_protected_proposals"
down_revision = "0003_ordinary_storage"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE protected_proposals (
        id TEXT PRIMARY KEY NOT NULL, author_id TEXT NOT NULL, project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL, target TEXT NOT NULL CHECK(target IN ('canon','memory')),
        base INTEGER NOT NULL CHECK(base>=0), before_text TEXT NOT NULL, after_text TEXT NOT NULL,
        digest TEXT NOT NULL CHECK(length(digest)=64), created_at TEXT NOT NULL,
        UNIQUE(id,author_id,project_id,branch_id,target), UNIQUE(id,author_id),
        FOREIGN KEY(author_id,project_id) REFERENCES projects(author_id,id),
        FOREIGN KEY(project_id,branch_id) REFERENCES branches(project_id,id)
    )""")
    op.execute("""CREATE TABLE proposal_decisions (
        proposal_id TEXT NOT NULL, sequence INTEGER NOT NULL CHECK(sequence>0),
        author_id TEXT NOT NULL, command_id TEXT NOT NULL, action TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('Draft','Submitted','Reviewing','Approved',
            'Rejected','Deferred','Applied','Failed','Cancelled','Expired')),
        note TEXT NOT NULL, at TEXT NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(proposal_id,sequence), UNIQUE(author_id,command_id),
        FOREIGN KEY(proposal_id,author_id) REFERENCES protected_proposals(id,author_id)
    )""")
    op.execute("""CREATE TABLE protected_revisions (
        author_id TEXT NOT NULL, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        target TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), proposal_id TEXT NOT NULL UNIQUE,
        PRIMARY KEY(author_id,project_id,branch_id,target,version),
        FOREIGN KEY(proposal_id,author_id,project_id,branch_id,target)
            REFERENCES protected_proposals(id,author_id,project_id,branch_id,target)
    )""")
    op.execute(
        "CREATE INDEX ix_proposal_scope ON protected_proposals(author_id,project_id,branch_id,created_at,id)"
    )
    for table in ("protected_proposals", "proposal_decisions", "protected_revisions"):
        for action in ("UPDATE", "DELETE"):
            op.execute(f"""CREATE TRIGGER {table}_{action.lower()}_immutable
                BEFORE {action} ON {table} BEGIN SELECT RAISE(ABORT,'immutable approval history'); END""")


def downgrade() -> None:
    for table in ("protected_revisions", "proposal_decisions", "protected_proposals"):
        if op.get_context().as_sql or op.get_bind().scalar(
            text(f"SELECT EXISTS(SELECT 1 FROM {table})")
        ):
            raise RuntimeError(
                "Restore a verified backup to a new path; downgrade would erase approval data."
            )
    for table in ("protected_revisions", "proposal_decisions", "protected_proposals"):
        op.drop_table(table)
