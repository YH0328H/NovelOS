"""Local citation resolver for the research reviewer; no storage or network access."""

from hashlib import sha256

from novelos_api.chapter_context import ChapterContext

TOOL_ID = "research.locate_citations"
TOOL_VERSION = 1


def _locate(text: str, quote: str) -> dict[str, int]:
    if not quote.strip() or "\0" in quote or (start := text.find(quote)) < 0:
        raise ValueError("Unsupported quotation")
    # UTF-16 offsets are directly usable by the desktop editor.
    offset = len(text[:start].encode("utf-16-le")) // 2
    occurrences, cursor = 1, start
    while (cursor := text.find(quote, cursor + 1)) >= 0:
        occurrences += 1
    return {
        "start": offset,
        "end": offset + len(quote.encode("utf-16-le")) // 2,
        "occurrences": occurrences,
    }


class ResearchEvidenceTool:
    def __init__(self, context: ChapterContext, manuscript: str) -> None:
        self.manuscript = manuscript
        self.sources = [
            item for item in context["components"] if item["authority"] == "verified_research"
        ]
        self.references = [
            {key: value for key, value in item.items() if key != "content"} for item in self.sources
        ]

    def locate(self, claims: list[dict]) -> tuple[list[dict], dict]:
        resolved = []
        seen = set()
        for claim in claims:
            index, draft, evidence, detail = (
                claim[key] for key in ("source", "draft_quote", "evidence_quote", "detail")
            )
            if not 0 <= index < len(self.sources) or not detail.strip() or "\0" in detail:
                raise ValueError("Invalid evidence claim")
            key = (index, draft, evidence, detail)
            if key in seen:
                continue
            seen.add(key)
            resolved.append(
                {
                    **claim,
                    "source": self.references[index],
                    "locations": {
                        "draft": _locate(self.manuscript, draft),
                        "evidence": _locate(self.sources[index]["content"]["excerpt"], evidence),
                    },
                }
            )
        return resolved, {
            "tool": TOOL_ID,
            "version": TOOL_VERSION,
            "sourceCount": len(self.sources),
            "checkedClaims": len(claims),
            "matchedClaims": len(resolved),
            "manuscriptSha256": sha256(self.manuscript.encode()).hexdigest(),
        }
