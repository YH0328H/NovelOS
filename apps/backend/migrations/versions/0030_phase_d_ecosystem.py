"""Add Phase D creative ecosystem tables: swimlane timeline beats, local cowork mounts, and SKILL.md registry."""

from alembic import op
from sqlalchemy import text

revision = "0030_phase_d_ecosystem"
down_revision = "0029_memory_graph_lorebook_rag"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE IF NOT EXISTS timeline_beats (
        author_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        track_id TEXT NOT NULL DEFAULT 'main',
        track_name TEXT NOT NULL DEFAULT '主线剧情',
        track_color TEXT NOT NULL DEFAULT '#6366f1',
        chapter_index INTEGER NOT NULL DEFAULT 1,
        act_label TEXT NOT NULL DEFAULT '第一幕',
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        tension INTEGER NOT NULL DEFAULT 3 CHECK(tension BETWEEN 1 AND 5),
        status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned', 'drafted', 'revised')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, project_id) REFERENCES projects(author_id, id),
        FOREIGN KEY(project_id, branch_id) REFERENCES branches(project_id, id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS timeline_beats_scope "
        "ON timeline_beats(author_id, project_id, branch_id, track_id, chapter_index ASC)"
    )

    op.execute("""CREATE TABLE IF NOT EXISTS cowork_mounts (
        author_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        label TEXT NOT NULL,
        directory_path TEXT NOT NULL,
        last_sync_at TEXT,
        last_summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, project_id) REFERENCES projects(author_id, id),
        FOREIGN KEY(project_id, branch_id) REFERENCES branches(project_id, id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS cowork_mounts_scope "
        "ON cowork_mounts(author_id, project_id, branch_id)"
    )

    op.execute("""CREATE TABLE IF NOT EXISTS custom_skills (
        author_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        agent_role TEXT NOT NULL DEFAULT 'writer',
        triggers_json TEXT NOT NULL DEFAULT '[]',
        markdown_body TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, project_id) REFERENCES projects(author_id, id),
        FOREIGN KEY(project_id, branch_id) REFERENCES branches(project_id, id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS custom_skills_scope "
        "ON custom_skills(author_id, project_id, branch_id, slug)"
    )


def downgrade() -> None:
    bind = op.get_bind()
    for table in ("custom_skills", "cowork_mounts", "timeline_beats"):
        bind.execute(text(f"DROP TABLE IF EXISTS {table}"))
