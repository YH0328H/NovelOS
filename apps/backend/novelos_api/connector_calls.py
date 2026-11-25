from datetime import UTC, datetime

from sqlalchemy import text

from novelos_api.mcp_catalog import (
    CatalogUnavailable,
    ToolChanged,
    call_tool,
    validate_tool_request,
)
from novelos_api.project_domain.model import Forbidden, NotFound, Unavailable

CONNECTOR_CALLS_REVISION = "0027_connector_calls"
_SCOPE = "author_id=:author AND project_id=:project AND branch_id=:branch"


class AlreadySubmitted(Exception):
    pass


def _guard(session, scope, *, write=False):
    archived = session.scalar(
        text("""SELECT p.archived FROM projects p JOIN branches b ON b.project_id=p.id
        WHERE p.author_id=:author AND p.id=:project AND b.id=:branch"""),
        scope,
    )
    if archived is None:
        raise NotFound()
    if write and archived:
        raise Forbidden()
    if not session.scalar(
        text("SELECT 1 FROM sqlite_master WHERE name='connector_calls' AND type='table'")
    ):
        raise Unavailable()


def recent(db, scope):
    with db.session() as session:
        _guard(session, scope)
        rows = session.execute(
            text(f"""SELECT id,name,revision,started_at,finished_at,state FROM connector_calls
            WHERE {_SCOPE} ORDER BY started_at DESC,id LIMIT 40"""),
            scope,
        ).mappings()
        return [dict(row) for row in rows]


def invoke(db, scope, identifier, endpoint, name, revision, arguments):
    validate_tool_request(endpoint, name, revision, arguments)
    record = {**scope, "id": identifier, "name": name, "revision": revision}
    with db.session() as session, session.begin():
        session.execute(text("BEGIN IMMEDIATE"))
        _guard(session, scope, write=True)
        result = session.execute(
            text("""INSERT INTO connector_calls
            (author_id,project_id,branch_id,id,name,revision,started_at,state)
            VALUES(:author,:project,:branch,:id,:name,:revision,:at,'Uncertain')
            ON CONFLICT(author_id,id) DO NOTHING"""),
            {**record, "at": datetime.now(UTC).isoformat()},
        )
        if result.rowcount != 1:
            raise AlreadySubmitted()

    def finish(state):
        with db.session() as session, session.begin():
            session.execute(
                text(f"""UPDATE connector_calls SET state=:state,finished_at=:at
                WHERE {_SCOPE} AND id=:id"""),
                {**record, "state": state, "at": datetime.now(UTC).isoformat()},
            )

    try:
        output = call_tool(endpoint, name, revision, arguments)
    except ToolChanged:
        finish("Changed")
        raise
    except CatalogUnavailable:
        finish("Uncertain")
        raise
    finish("ToolError" if output["isError"] else "Completed")
    return output
