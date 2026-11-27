"""Add multi-turn conversation threads, turns, compaction checkpoints, and HITL actions."""

from alembic import op
from sqlalchemy import text

revision = "0028_conversations_and_compaction"
down_revision = "0027_connector_calls"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE IF NOT EXISTS conversation_threads (
        author_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        agent_role TEXT NOT NULL,
        permissions_json TEXT NOT NULL DEFAULT '{}',
        context_limit INTEGER NOT NULL DEFAULT 128000,
        last_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, project_id) REFERENCES projects(author_id, id),
        FOREIGN KEY(project_id, branch_id) REFERENCES branches(project_id, id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS conversation_threads_scope "
        "ON conversation_threads(author_id, project_id, branch_id, updated_at DESC)"
    )

    op.execute("""CREATE TABLE IF NOT EXISTS compaction_checkpoints (
        author_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        id TEXT NOT NULL,
        tier TEXT NOT NULL CHECK(tier IN ('tier2_auto', 'tier3_manual', 'tier3_auto')),
        summary TEXT NOT NULL,
        covered_turn_count INTEGER NOT NULL DEFAULT 0,
        saved_tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, thread_id) REFERENCES conversation_threads(author_id, id)
    )""")

    op.execute("""CREATE TABLE IF NOT EXISTS conversation_turns (
        author_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'tool', 'system_checkpoint')),
        content TEXT NOT NULL,
        thinking TEXT NOT NULL DEFAULT '',
        steps_json TEXT NOT NULL DEFAULT '[]',
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        citations_json TEXT NOT NULL DEFAULT '[]',
        approval_json TEXT,
        token_count INTEGER NOT NULL DEFAULT 0,
        compacted_into_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, thread_id) REFERENCES conversation_threads(author_id, id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS conversation_turns_thread "
        "ON conversation_turns(author_id, thread_id, seq ASC)"
    )


def downgrade() -> None:
    bind = op.get_bind()
    for table in ("conversation_turns", "compaction_checkpoints", "conversation_threads"):
        if bind.execute(text(f"SELECT 1 FROM {table} LIMIT 1")).first() is not None:
            raise RuntimeError("Restore a backup instead of discarding conversation history.")
    op.drop_index("conversation_turns_thread", table_name="conversation_turns")
    op.drop_table("conversation_turns")
    op.drop_table("compaction_checkpoints")
    op.drop_index("conversation_threads_scope", table_name="conversation_threads")
    op.drop_table("conversation_threads")
