"""Add recursive Lorebook, temporal memory graph, document RAG, and stdio/HTTP MCP servers."""

from alembic import op
from sqlalchemy import text

revision = "0029_memory_graph_lorebook_rag"
down_revision = "0028_conversations_and_compaction"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""CREATE TABLE IF NOT EXISTS lorebook_entries (
        author_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        keys_json TEXT NOT NULL DEFAULT '[]',
        secondary_keys_json TEXT NOT NULL DEFAULT '[]',
        logic TEXT NOT NULL DEFAULT 'OR' CHECK(logic IN ('OR', 'AND', 'REGEX')),
        scan_depth INTEGER NOT NULL DEFAULT 4,
        recursive_enabled INTEGER NOT NULL DEFAULT 1,
        priority INTEGER NOT NULL DEFAULT 100,
        token_budget INTEGER NOT NULL DEFAULT 600,
        content TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, project_id) REFERENCES projects(author_id, id),
        FOREIGN KEY(project_id, branch_id) REFERENCES branches(project_id, id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS lorebook_scope "
        "ON lorebook_entries(author_id, project_id, branch_id, priority DESC)"
    )

    op.execute("""CREATE TABLE IF NOT EXISTS memory_atoms (
        author_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        tier TEXT NOT NULL DEFAULT 'core' CHECK(tier IN ('core', 'recall', 'archival')),
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        linked_ids_json TEXT NOT NULL DEFAULT '[]',
        chapter_num INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'provisional' CHECK(status IN ('provisional', 'protected')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, project_id) REFERENCES projects(author_id, id),
        FOREIGN KEY(project_id, branch_id) REFERENCES branches(project_id, id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS memory_atoms_scope "
        "ON memory_atoms(author_id, project_id, branch_id, tier, chapter_num DESC)"
    )

    op.execute("""CREATE TABLE IF NOT EXISTS temporal_edges (
        author_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        source_entity TEXT NOT NULL,
        relation TEXT NOT NULL,
        target_entity TEXT NOT NULL,
        valid_from_chapter INTEGER NOT NULL DEFAULT 1,
        valid_to_chapter INTEGER,
        evidence TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'provisional' CHECK(status IN ('provisional', 'protected')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, project_id) REFERENCES projects(author_id, id),
        FOREIGN KEY(project_id, branch_id) REFERENCES branches(project_id, id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS temporal_edges_scope "
        "ON temporal_edges(author_id, project_id, branch_id, valid_from_chapter)"
    )

    op.execute("""CREATE TABLE IF NOT EXISTS rag_documents (
        author_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        filename TEXT NOT NULL,
        format TEXT NOT NULL,
        char_count INTEGER NOT NULL DEFAULT 0,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, project_id) REFERENCES projects(author_id, id),
        FOREIGN KEY(project_id, branch_id) REFERENCES branches(project_id, id)
    )""")

    op.execute("""CREATE TABLE IF NOT EXISTS rag_chunks (
        author_id TEXT NOT NULL,
        document_id TEXT NOT NULL,
        id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        content TEXT NOT NULL,
        char_start INTEGER NOT NULL DEFAULT 0,
        char_end INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, document_id) REFERENCES rag_documents(author_id, id)
    )""")
    op.execute(
        "CREATE INDEX IF NOT EXISTS rag_chunks_doc ON rag_chunks(author_id, document_id, seq ASC)"
    )

    op.execute("""CREATE TABLE IF NOT EXISTS mcp_servers (
        author_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        transport TEXT NOT NULL CHECK(transport IN ('stdio', 'streamable_http', 'sse')),
        command TEXT NOT NULL DEFAULT '',
        args_json TEXT NOT NULL DEFAULT '[]',
        env_json TEXT NOT NULL DEFAULT '{}',
        endpoint TEXT NOT NULL DEFAULT '',
        headers_json TEXT NOT NULL DEFAULT '{}',
        read_only_only INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(author_id, id),
        FOREIGN KEY(author_id, project_id) REFERENCES projects(author_id, id),
        FOREIGN KEY(project_id, branch_id) REFERENCES branches(project_id, id)
    )""")


def downgrade() -> None:
    bind = op.get_bind()
    for table in (
        "mcp_servers",
        "rag_chunks",
        "rag_documents",
        "temporal_edges",
        "memory_atoms",
        "lorebook_entries",
    ):
        if bind.execute(text(f"SELECT 1 FROM {table} LIMIT 1")).first() is not None:
            raise RuntimeError("Restore a backup instead of discarding Phase C knowledge data.")
    op.drop_table("mcp_servers")
    op.drop_index("rag_chunks_doc", table_name="rag_chunks")
    op.drop_table("rag_chunks")
    op.drop_table("rag_documents")
    op.drop_index("temporal_edges_scope", table_name="temporal_edges")
    op.drop_table("temporal_edges")
    op.drop_index("memory_atoms_scope", table_name="memory_atoms")
    op.drop_table("memory_atoms")
    op.drop_index("lorebook_scope", table_name="lorebook_entries")
    op.drop_table("lorebook_entries")
