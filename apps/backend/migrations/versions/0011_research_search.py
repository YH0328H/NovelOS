"""Index real citation content without rewriting immutable research history."""

from alembic import op

revision = "0011_research_search"
down_revision = "0010_research_notes"
branch_labels = None
depends_on = None

_FIELDS = """json_extract(payload,'$.title'), json_extract(payload,'$.source'),
    json_extract(payload,'$.creator'), json_extract(payload,'$.excerpt')"""


def upgrade() -> None:
    op.execute("""CREATE VIRTUAL TABLE research_search USING fts5(
        title, source, creator, excerpt, tokenize='trigram'
    )""")
    op.execute(f"""INSERT INTO research_search(rowid,title,source,creator,excerpt)
        SELECT rowid,{_FIELDS} FROM research_revisions""")
    op.execute("""CREATE TRIGGER research_search_insert AFTER INSERT ON research_revisions BEGIN
        INSERT INTO research_search(rowid,title,source,creator,excerpt)
        VALUES(NEW.rowid,json_extract(NEW.payload,'$.title'),json_extract(NEW.payload,'$.source'),
            json_extract(NEW.payload,'$.creator'),json_extract(NEW.payload,'$.excerpt'));
    END""")


def downgrade() -> None:
    op.execute("DROP TRIGGER research_search_insert")
    op.execute("DROP TABLE research_search")
