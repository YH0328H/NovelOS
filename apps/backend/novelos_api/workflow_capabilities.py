"""Trusted chapter capabilities; no executable code from workflow pack authors."""

from collections.abc import Callable
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, cast

from novelos_api.chapter_context import ChapterContext
from novelos_api.chapter_continuity import check_chapter
from novelos_api.chapter_research_review import review_research
from novelos_api.chapter_style_review import review_style
from novelos_api.chapter_writer import draft_chapter
from novelos_api.model_gateway import ModelGateway
from novelos_api.project_domain.model import Conflict
from novelos_api.research_evidence_tool import TOOL_ID, TOOL_VERSION
from novelos_api.story_agents import ResearchSource, evaluate_specialist, suggest

TOOLS = MappingProxyType({TOOL_ID: TOOL_VERSION})


@dataclass(frozen=True, slots=True)
class Invocation:
    gateway: ModelGateway
    context: dict
    checkpoints: dict
    brief: str
    task_style: str
    quality: str
    skill: Callable[[], dict | None]
    review_context: Callable[[], dict]
    read_manuscript: Callable[[], tuple[str, int]] | None = None
    authorize_tool: Callable[[str, int], dict] | None = None


@dataclass(frozen=True, slots=True)
class Capability:
    step: str
    id: str
    agent: str
    version: int
    permission: str
    model: bool
    execute: Callable[[Invocation], dict] | None
    tools: tuple[str, ...] = ()

    def description(self) -> dict:
        return {
            "step": self.step,
            "id": self.id,
            "agent": self.agent,
            "version": self.version,
            "permission": self.permission,
            "usesModel": self.model,
            "requiresAuthor": self.execute is None,
            "tools": self.tools,
        }


def quality_assessment(findings: list[dict], floor: str) -> dict[str, object]:
    canon = sum(item["source"]["authority"] == "applied_canon" for item in findings)
    passed = floor == "review_all" or (
        canon == 0 if floor == "no_canon_conflicts" else not findings
    )
    return {"floor": floor, "passed": passed, "canonFindings": canon, "findings": len(findings)}


def _compile(call: Invocation) -> dict:
    if call.read_manuscript is None and "viewpoint" in call.context["manifest"]:
        return {**call.context, "reviewManifest": call.review_context()["manifest"]}
    return call.context


def _write(call: Invocation) -> dict:
    result = draft_chapter(
        call.gateway,
        cast(ChapterContext, call.context),
        call.brief,
        skill=call.skill(),
        task_style=call.task_style,
    )
    context = cast(ChapterContext, result.pop("context"))
    return {
        **result,
        "manifest": context["manifest"],
        "sources": [
            {key: value for key, value in source.items() if key != "content"}
            for source in context["components"]
        ],
    }


def _continuity(call: Invocation) -> dict:
    review = call.context
    if call.read_manuscript is None and "viewpoint" in review["manifest"]:
        review = call.review_context()
        if review["manifest"] != call.checkpoints["context"].get("reviewManifest"):
            raise Conflict()
    body, revision = (
        call.read_manuscript()
        if call.read_manuscript is not None
        else (call.checkpoints["write"]["text"], 0)
    )
    result = check_chapter(call.gateway, body, revision, cast(ChapterContext, review))
    findings = cast(list[dict[str, Any]], result["findings"])
    return {**result, "quality": quality_assessment(findings, call.quality)}


def _style(call: Invocation) -> dict:
    body, revision = (
        call.read_manuscript()
        if call.read_manuscript is not None
        else (call.checkpoints["write"]["text"], 0)
    )
    result = review_style(
        call.gateway,
        cast(ChapterContext, call.context),
        call.brief,
        body,
        call.skill(),
        task_style=call.task_style,
    )
    return {**result, "revision": revision}


def _research(call: Invocation) -> dict:
    if call.authorize_tool is None:
        raise RuntimeError("Missing workflow tool authorization")
    body, revision = (
        call.read_manuscript()
        if call.read_manuscript is not None
        else (call.checkpoints["write"]["text"], 0)
    )
    result = review_research(
        call.gateway, cast(ChapterContext, call.context), body, call.authorize_tool
    )
    return {**result, "revision": revision}


def _specialist_generate(call: Invocation) -> dict:
    ctx = call.context
    result = suggest(
        call.gateway,
        ctx["role"],
        ctx["record"],
        call.brief,
        definition=ctx["definition"],
        skill=ctx.get("skill"),
        research=tuple(ResearchSource(**source) for source in ctx["research"]),
        selected_pack=ctx["selectedPack"],
        linked_story=tuple(ctx.get("linkedStory", ())),
    )
    return {"specialist": result, "trace": result["trace"]}


def _specialist_assess(call: Invocation) -> dict:
    ctx = call.context
    candidate = call.checkpoints["specialist_generate"]["specialist"]
    result = evaluate_specialist(
        call.gateway,
        ctx["role"],
        ctx["record"],
        call.brief,
        tuple(ResearchSource(**source) for source in ctx["research"]),
        candidate,
        linked_story=tuple(ctx.get("linkedStory", ())),
        strict=True,
    )
    return {"specialist": result, "trace": result["evaluation"]["trace"]}


CAPABILITIES = MappingProxyType(
    {
        cap.step: cap
        for cap in (
            Capability("context", "compile_chapter", "Director", 1, "analysis", False, _compile),
            Capability("write", "generate_draft", "Writer", 1, "draft_generation", True, _write),
            Capability(
                "continuity", "review_draft", "Continuity Guard", 1, "analysis", True, _continuity
            ),
            Capability("style", "review_style", "Style Reviewer", 1, "analysis", True, _style),
            Capability(
                "research",
                "review_research",
                "Research Reviewer",
                1,
                "analysis",
                True,
                _research,
                (TOOL_ID,),
            ),
            Capability("review", "review_result", "Author", 1, "author_confirmation", False, None),
            Capability(
                "specialist_generate",
                "generate_specialist",
                "Specialist",
                1,
                "analysis",
                True,
                _specialist_generate,
            ),
            Capability(
                "specialist_assess",
                "assess_specialist",
                "Independent Reviewer",
                1,
                "analysis",
                True,
                _specialist_assess,
            ),
        )
    }
)
