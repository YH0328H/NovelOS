"""Store trusted Writer provenance alongside an ordinary manuscript revision."""

import sqlalchemy as sa
from alembic import op

revision = "0009_manuscript_provenance"
down_revision = "0008_story_drafts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ordinary_revisions", sa.Column("provenance", sa.Text(), nullable=True))


def downgrade() -> None:
    if op.get_context().as_sql or op.get_bind().scalar(
        sa.text("SELECT 1 FROM ordinary_revisions WHERE provenance IS NOT NULL LIMIT 1")
    ):
        raise RuntimeError("Refusing to discard Writer provenance; restore a verified backup.")
    op.drop_column("ordinary_revisions", "provenance")
