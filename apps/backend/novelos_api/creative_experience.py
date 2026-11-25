"""Local, read-only observations over author-selected manuscript revisions."""

from dataclasses import asdict, dataclass
from hashlib import sha256
from re import split

from sqlalchemy import text

from novelos_api.core.database import Database
from novelos_api.project_domain.model import Command, Grant, NotFound, Principal, Unavailable
from novelos_api.story_domain import StoryKind
from novelos_api.story_storage import decode


@dataclass(frozen=True, slots=True)
class RevisionPair:
    chapter_id: str
    before: int
    after: int


def _metrics(content: str) -> dict[str, int]:
    paragraphs = [line for line in content.splitlines() if line.strip()]
    sentences = [part for part in split(r"[。！？!?]+|\.(?=\s|$)|\n", content) if part.strip()]
    characters = sum(not char.isspace() for char in content)
    return {"characters": characters, "paragraphs": len(paragraphs), "sentences": len(sentences)}


def analyze(db: Database, actor: Principal, grant: Grant, pairs: list[RevisionPair]) -> dict:
    if grant.command is not Command.READ_STORY_DRAFT:
        raise ValueError("Invalid experience scope")
    actor.require(grant)
    if (
        not 1 <= len(pairs) <= 5
        or len(set(pairs)) != len(pairs)
        or len({p.chapter_id for p in pairs}) != len(pairs)
    ):
        raise ValueError("Select up to five distinct chapters")
    evidence = []
    scope = {
        "author": str(actor.author_id),
        "project": str(grant.project_id),
        "branch": str(grant.branch_id),
    }
    with db.session() as session, session.begin():
        session.execute(text("BEGIN"))
        for pair in pairs:
            params = {**scope, "id": pair.chapter_id, "before": pair.before, "after": pair.after}
            chapter = session.execute(
                text("""SELECT s.payload,s.checksum FROM story_draft_revisions s
                JOIN projects p ON p.author_id=s.author_id AND p.id=s.project_id
                WHERE s.author_id=:author AND s.project_id=:project AND s.branch_id=:branch AND s.id=:id
                ORDER BY s.version DESC LIMIT 1"""),
                params,
            ).first()
            if chapter is None:
                raise NotFound()
            draft = decode(chapter.payload, chapter.checksum)
            if draft.kind is not StoryKind.CHAPTER:
                raise NotFound()
            rows = session.execute(
                text("""SELECT version,data,sha256 FROM ordinary_revisions
                WHERE author_id=:author AND project_id=:project AND branch_id=:branch AND object_id=:id
                AND kind='draft_text' AND version IN (:before,:after) ORDER BY version"""),
                params,
            ).all()
            if len(rows) != 2:
                raise NotFound()
            for row in rows:
                if sha256(row.data).hexdigest() != row.sha256:
                    raise Unavailable("Manuscript revision checksum mismatch")
            before, after = [_metrics(row.data.decode()) for row in rows]
            evidence.append(
                {**asdict(pair), "title": draft.title, "previous": before, "current": after}
            )

    def direction(item, unit):
        first, last = item["previous"], item["current"]
        if not first[unit] or not last[unit]:
            return 0
        value = last["characters"] * first[unit] - first["characters"] * last[unit]
        return (value > 0) - (value < 0)

    signals = []
    for unit in ("sentences", "paragraphs"):
        for sign, name in ((-1, "shorter"), (1, "longer")):
            supports = [item["chapter_id"] for item in evidence if direction(item, unit) == sign]
            counters = [item["chapter_id"] for item in evidence if direction(item, unit) == -sign]
            if supports:
                signals.append(
                    {
                        "unit": unit,
                        "direction": name,
                        "supports": supports,
                        "counters": counters,
                        "recurring": len(supports) >= 2 and not counters,
                    }
                )
    return {"evidence": evidence, "signals": signals}
