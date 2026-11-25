"""Author, project, branch and atomic project command records."""

import sqlalchemy as sa
from alembic import op

revision = "0002_project_domain"
down_revision = "0001_foundation"
branch_labels = None
depends_on = None


def _value(name: str, length: int = 36, *, nullable: bool = False) -> sa.Column[str]:
    return sa.Column(name, sa.String(length), nullable=nullable)


def _content() -> tuple[sa.Column[str], sa.Column[int], sa.Column[str], sa.Column[str]]:
    return (
        _value("name", 120),
        sa.Column("version", sa.Integer, nullable=False),
        _value("created_at", 40),
        _value("updated_at", 40),
    )


def _branch_scope() -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["project_id", "branch_id"],
        ["branches.project_id", "branches.id"],
        ondelete="RESTRICT",
        onupdate="RESTRICT",
    )


def upgrade() -> None:
    op.create_table(
        "authors",
        _value("id"),
        sa.Column("version", sa.Integer, nullable=False),
        _value("created_at", 40),
        _value("updated_at", 40),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("version > 0"),
    )
    op.create_table(
        "projects",
        _value("id"),
        _value("author_id"),
        *_content(),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("author_id", "id"),
        sa.ForeignKeyConstraint(
            ["author_id"], ["authors.id"], ondelete="RESTRICT", onupdate="RESTRICT"
        ),
        sa.CheckConstraint("version > 0 AND length(name) BETWEEN 1 AND 120"),
    )
    op.create_table(
        "branches",
        _value("id"),
        _value("project_id"),
        *_content(),
        sa.Column("is_default", sa.Boolean(create_constraint=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("project_id", "id"),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], ondelete="RESTRICT", onupdate="RESTRICT"
        ),
        sa.CheckConstraint("version > 0 AND length(name) BETWEEN 1 AND 120"),
    )
    op.create_index(
        "ux_branches_default",
        "branches",
        ["project_id"],
        unique=True,
        sqlite_where=sa.text("is_default = 1"),
    )
    op.create_table(
        "project_versions",
        _value("id"),
        _value("project_id"),
        _value("branch_id", nullable=True),
        _value("name", 120),
        sa.Column("version", sa.Integer, nullable=False),
        _value("created_at", 40),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(
            ["project_id"], ["projects.id"], ondelete="RESTRICT", onupdate="RESTRICT"
        ),
        _branch_scope(),
        sa.CheckConstraint("version > 0"),
    )
    op.create_index(
        "ux_project_versions",
        "project_versions",
        ["project_id", "version"],
        unique=True,
        sqlite_where=sa.text("branch_id IS NULL"),
    )
    op.create_index(
        "ux_branch_versions",
        "project_versions",
        ["project_id", "branch_id", "version"],
        unique=True,
        sqlite_where=sa.text("branch_id IS NOT NULL"),
    )
    op.create_table(
        "project_audit",
        _value("author_id"),
        _value("command_id"),
        _value("command", 32),
        _value("fingerprint", 64),
        _value("project_id"),
        _value("branch_id", nullable=True),
        sa.Column("version", sa.Integer, nullable=False),
        _value("occurred_at", 40),
        _value("correlation_id", 64),
        sa.PrimaryKeyConstraint("author_id", "command_id"),
        sa.ForeignKeyConstraint(
            ["author_id", "project_id"],
            ["projects.author_id", "projects.id"],
            ondelete="RESTRICT",
            onupdate="RESTRICT",
        ),
        _branch_scope(),
        sa.CheckConstraint("version > 0"),
    )
    op.create_table(
        "project_outbox",
        _value("event_id"),
        _value("author_id"),
        _value("command_id"),
        _value("project_id"),
        _value("branch_id", nullable=True),
        _value("aggregate_type", 16),
        _value("aggregate_id"),
        _value("event_type", 32),
        sa.Column("payload_version", sa.Integer, nullable=False),
        sa.Column("aggregate_version", sa.Integer, nullable=False),
        _value("occurred_at", 40),
        _value("correlation_id", 64),
        sa.PrimaryKeyConstraint("event_id"),
        sa.UniqueConstraint("author_id", "command_id"),
        sa.ForeignKeyConstraint(
            ["author_id", "command_id"],
            ["project_audit.author_id", "project_audit.command_id"],
            ondelete="RESTRICT",
            onupdate="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["author_id", "project_id"],
            ["projects.author_id", "projects.id"],
            ondelete="RESTRICT",
            onupdate="RESTRICT",
        ),
        _branch_scope(),
        sa.CheckConstraint("payload_version > 0 AND aggregate_version > 0"),
        sa.CheckConstraint(
            "(aggregate_type = 'project' AND aggregate_id = project_id) OR (aggregate_type = 'branch' AND branch_id IS NOT NULL AND aggregate_id = branch_id)"
        ),
    )


def downgrade() -> None:
    if op.get_context().as_sql:
        raise RuntimeError("Offline downgrade cannot verify that Project Domain is empty.")
    connection = op.get_bind()
    for table in (
        "project_outbox",
        "project_audit",
        "project_versions",
        "branches",
        "projects",
        "authors",
    ):
        if connection.scalar(sa.text(f"SELECT EXISTS (SELECT 1 FROM {table})")):
            raise RuntimeError(
                "Refusing to drop nonempty Project Domain. Restore a verified backup to a new path."
            )
    for table in (
        "project_outbox",
        "project_audit",
        "project_versions",
        "branches",
        "projects",
        "authors",
    ):
        op.drop_table(table)
