"""Author-triggered chapter workflow definition and capability policy."""

from dataclasses import dataclass

from novelos_api.workflow_capabilities import CAPABILITIES, Capability

WORKFLOW_REVISION = "0013_workflows"
DEFINITION = "chapter.reviewed_draft.v1"
ANALYSIS_DEFINITION = "chapter.saved_analysis.v1"
ANALYSIS_STYLE_DEFINITION = "chapter.saved_style_analysis.v1"
ANALYSIS_RESEARCH_DEFINITION = "chapter.saved_research_analysis.v1"
ANALYSIS_FULL_DEFINITION = "chapter.saved_comprehensive_analysis.v1"
STYLE_DEFINITION = "chapter.style_review.v1"
RESEARCH_DEFINITION = "chapter.research_review.v1"
COMPREHENSIVE_DEFINITION = "chapter.comprehensive_review.v1"
SPECIALIST_DEFINITION = "story.specialist.v1"
SPECIALIST_EVALUATED_DEFINITION = "story.specialist_evaluated.v1"


@dataclass(frozen=True, slots=True)
class Step:
    id: str
    agent: str
    capability: str
    dependencies: tuple[str, ...]


def _step(identifier: str, *dependencies: str) -> Step:
    capability = CAPABILITIES[identifier]
    return Step(identifier, capability.agent, capability.id, dependencies)


CHAPTER_PLAN = (
    _step("context"),
    _step("write", "context"),
    _step("continuity", "context", "write"),
    _step("review", "write", "continuity"),
)
STYLE_PLAN = (
    *CHAPTER_PLAN[:-1],
    _step("style", "context", "write"),
    _step("review", "write", "continuity", "style"),
)
RESEARCH_PLAN = (
    *CHAPTER_PLAN[:-1],
    _step("research", "context", "write"),
    _step("review", "write", "continuity", "research"),
)
COMPREHENSIVE_PLAN = (
    *CHAPTER_PLAN[:-1],
    STYLE_PLAN[-2],
    RESEARCH_PLAN[-2],
    _step("review", "write", "continuity", "style", "research"),
)
ANALYSIS_PLAN = (_step("context"), _step("continuity", "context"))
ANALYSIS_PLANS = {
    ANALYSIS_DEFINITION: ANALYSIS_PLAN,
    ANALYSIS_STYLE_DEFINITION: (*ANALYSIS_PLAN, _step("style", "context")),
    ANALYSIS_RESEARCH_DEFINITION: (*ANALYSIS_PLAN, _step("research", "context")),
    ANALYSIS_FULL_DEFINITION: (
        *ANALYSIS_PLAN,
        _step("style", "context"),
        _step("research", "context"),
    ),
}
PLANS = {
    DEFINITION: CHAPTER_PLAN,
    STYLE_DEFINITION: STYLE_PLAN,
    RESEARCH_DEFINITION: RESEARCH_PLAN,
    COMPREHENSIVE_DEFINITION: COMPREHENSIVE_PLAN,
    **ANALYSIS_PLANS,
}
SPECIALIST_PLANS = {
    SPECIALIST_DEFINITION: (_step("context"), _step("specialist_generate", "context")),
    SPECIALIST_EVALUATED_DEFINITION: (
        _step("context"),
        _step("specialist_generate", "context"),
        _step("specialist_assess", "context", "specialist_generate"),
    ),
}


def plan_chapter_request(*, style: bool, evidence: bool) -> str:
    if style and evidence:
        return COMPREHENSIVE_DEFINITION
    if style:
        return STYLE_DEFINITION
    if evidence:
        return RESEARCH_DEFINITION
    return DEFINITION


_STEPS = {
    step.id: step
    for step in (
        *STYLE_PLAN[:-1],
        RESEARCH_PLAN[-2],
        STYLE_PLAN[-1],
    )
}


def compose(raw: object) -> tuple[Step, ...]:
    if type(raw) is not dict:
        raise ValueError("Invalid workflow steps")
    if "specialist_generate" in raw or "specialist_assess" in raw:
        plan = SPECIALIST_PLANS[
            SPECIALIST_EVALUATED_DEFINITION if "specialist_assess" in raw else SPECIALIST_DEFINITION
        ]
        if raw.keys() != {step.id for step in plan} or any(
            not isinstance(raw[step.id], list)
            or any(not isinstance(dependency, str) for dependency in raw[step.id])
            or sorted(raw[step.id]) != sorted(step.dependencies)
            for step in plan
        ):
            raise ValueError("Invalid specialist workflow dependencies")
        return plan
    analysis = "write" not in raw and "review" not in raw
    required_steps = {"context", "continuity"}
    allowed_steps = _STEPS.keys() - {"write", "review"} if analysis else _STEPS.keys()
    if not analysis:
        required_steps |= {"write", "review"}
    if not required_steps <= raw.keys() <= allowed_steps:
        raise ValueError("Invalid workflow steps")
    dependencies = {}
    for key, edges in raw.items():
        if not isinstance(edges, list) or any(not isinstance(edge, str) for edge in edges):
            raise ValueError("Invalid workflow dependencies")
        selected = set(edges)
        if len(selected) != len(edges) or not selected <= raw.keys() - {key, "review"}:
            raise ValueError("Invalid workflow dependency")
        required = set(_STEPS[key].dependencies)
        if analysis:
            required.discard("write")
        if key == "review":
            required = raw.keys() - {"context", "review"}
        if not required <= selected:
            raise ValueError("Workflow is missing a required dependency")
        dependencies[key] = selected
    result: list[Step] = []
    completed: set[str] = set()
    while len(result) < len(raw):
        ready = next(
            (
                key
                for key in _STEPS
                if key not in completed and key in dependencies and dependencies[key] <= completed
            ),
            None,
        )
        if ready is None:
            raise ValueError("Cyclic workflow dependencies")
        step = _STEPS[ready]
        result.append(Step(ready, step.agent, step.capability, tuple(sorted(dependencies[ready]))))
        completed.add(ready)
    return tuple(result)


def is_analysis_plan(plan: tuple[Step, ...]) -> bool:
    return bool(plan) and not any(step.id in ("write", "review") for step in plan)


def is_specialist_plan(plan: tuple[Step, ...]) -> bool:
    return any(step.id == "specialist_generate" for step in plan)


def resolve_capability(step: Step, plan: tuple[Step, ...]) -> Capability | None:
    registered = CAPABILITIES.get(step.id)
    if (
        step not in plan
        or registered is None
        or (step.agent, step.capability) != (registered.agent, registered.id)
    ):
        return None
    return registered


def describe_steps(plan: tuple[Step, ...]) -> list[dict]:
    return [
        {
            "id": step.id,
            "agent": step.agent,
            "capability": step.capability,
            "dependencies": step.dependencies,
            "tools": CAPABILITIES[step.id].tools,
        }
        for step in plan
    ]


def capability_ids(plan: tuple[Step, ...]) -> list[str]:
    return [
        identifier
        for step in plan
        for identifier in (step.capability, *CAPABILITIES[step.id].tools)
    ]


def task_policy(step: Step, plan: tuple[Step, ...]) -> tuple[str, str]:
    registered = resolve_capability(step, plan)
    if registered is None:
        return "DENY", "SCOPE_OR_CAPABILITY_NOT_GRANTED"
    if registered.execute is None:
        return "REQUIRE_APPROVAL", "AUTHOR_DECIDES_RESULT"
    if is_analysis_plan(plan):
        return "ALLOW", "AUTHOR_REQUESTED_ANALYSIS_ONLY"
    return "ALLOW", "AUTHOR_REQUESTED_DRAFT_ONLY"


def policy(step: Step, active_author: bool, definition: str = DEFINITION) -> tuple[str, str]:
    if not active_author:
        return "DENY", "SCOPE_OR_CAPABILITY_NOT_GRANTED"
    return task_policy(step, PLANS.get(definition, ()))
