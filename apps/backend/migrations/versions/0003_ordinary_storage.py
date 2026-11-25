"""Scoped ordinary draft and asset storage; no formal content or HTTP routes."""

import sqlalchemy as sa
from alembic import op

revision = "0003_ordinary_storage"
down_revision = "0002_project_domain"
branch_labels = None
depends_on = None
TABLES = ("storage_audit", "ordinary_revisions")


def upgrade() -> None:
    op.create_table(
        "ordinary_revisions",
        sa.Column("author_id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("branch_id", sa.String(36), nullable=False),
        sa.Column("object_id", sa.String(36), nullable=False),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("data", sa.LargeBinary, nullable=False),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.PrimaryKeyConstraint("project_id", "branch_id", "object_id", "version"),
        sa.ForeignKeyConstraint(
            ["author_id", "project_id"],
            ["projects.author_id", "projects.id"],
            ondelete="RESTRICT",
            onupdate="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["project_id", "branch_id"],
            ["branches.project_id", "branches.id"],
            ondelete="RESTRICT",
            onupdate="RESTRICT",
        ),
        sa.CheckConstraint("version > 0 AND length(sha256) = 64"),
        sa.CheckConstraint("kind IN ('draft_text', 'asset') AND length(data) <= 8388608"),
    )
    op.create_table(
        "storage_audit",
        sa.Column("event_id", sa.String(36), primary_key=True),
        sa.Column("author_id", sa.String(36), nullable=True),
        sa.Column("event", sa.String(32), nullable=False),
        sa.Column("subject", sa.String(64), nullable=False),
        sa.Column("created_at", sa.String(40), nullable=False),
    )


def downgrade() -> None:
    if op.get_context().as_sql:
        raise RuntimeError("Offline downgrade cannot verify storage is empty.")
    for table in TABLES:
        if op.get_bind().scalar(sa.text(f"SELECT EXISTS (SELECT 1 FROM {table})")):
            raise RuntimeError("Refusing to drop nonempty Project Storage. Restore to a new path.")
    for table in TABLES:
        op.drop_table(table)
