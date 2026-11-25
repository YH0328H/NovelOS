"""Bind multiple protected targets to one approval history."""

from alembic import op
from sqlalchemy import text

revision = "0005_proposal_batches"
down_revision = "0004_protected_proposals"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE proposal_batches (
        leader TEXT PRIMARY KEY NOT NULL REFERENCES protected_proposals(id),
        member TEXT UNIQUE NOT NULL REFERENCES protected_proposals(id),
        digest TEXT NOT NULL CHECK(length(digest)=64), CHECK(leader<>member)
    )""")
    for action in ("UPDATE", "DELETE"):
        op.execute(f"""CREATE TRIGGER proposal_batches_{action.lower()}_immutable
            BEFORE {action} ON proposal_batches BEGIN SELECT RAISE(ABORT,'immutable batch'); END""")
    op.execute("""CREATE TRIGGER proposal_batch_scope BEFORE INSERT ON proposal_batches
        WHEN NOT EXISTS (SELECT 1 FROM protected_proposals p JOIN protected_proposals m
            ON p.author_id=m.author_id AND p.project_id=m.project_id AND p.branch_id=m.branch_id
            WHERE p.id=NEW.leader AND m.id=NEW.member AND p.target='canon' AND m.target='memory')
        OR EXISTS(SELECT 1 FROM proposal_decisions WHERE proposal_id IN (NEW.leader,NEW.member))
        BEGIN SELECT RAISE(ABORT,'invalid batch scope or existing decision'); END""")


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        text("SELECT EXISTS(SELECT 1 FROM proposal_batches)")
    ):
        raise RuntimeError(
            "Restore a verified backup to a new path; downgrade would erase batch approvals."
        )
    op.drop_table("proposal_batches")
