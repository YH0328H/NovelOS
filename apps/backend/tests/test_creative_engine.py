from uuid import uuid4

import pytest

from novelos_api.creative_engine import (
    Blueprint,
    BlueprintStatus,
    Classification,
    DirectionInput,
    Disposition,
    IntentInput,
)


def analysis() -> Blueprint:
    draft = Blueprint.create(uuid4(), uuid4(), uuid4(), "An isolated port. No magic.")
    return draft.analyze(
        draft.author_id,
        draft.version,
        (
            IntentInput("An isolated port.", Classification.EXPLICIT, "An isolated port.", 1),
            IntentInput("A smuggling subplot", Classification.INFERRED, "An isolated port.", 0.6),
            IntentInput("Who governs the port?", Classification.OPEN, "An isolated port.", 0.3),
            IntentInput("No magic.", Classification.CONSTRAINT, "No magic.", 1),
        ),
    )


def options(draft: Blueprint) -> tuple[DirectionInput, ...]:
    return (
        DirectionInput(
            "Isolation",
            "The port loses contact",
            "Sustained uncertainty",
            ("Slow opening",),
            ("What interrupts contact?",),
            (draft.intents[0].id,),
        ),
        DirectionInput(
            "Smuggling",
            "Hidden supply lines",
            "Rival factions",
            ("Familiar premise",),
            ("Who funds the ships?",),
            (draft.intents[1].id, draft.intents[2].id),
        ),
    )


def test_author_can_combine_directions_without_promoting_inferences() -> None:
    draft = analysis()
    proposed = draft.propose(draft.author_id, draft.version, options(draft))
    assert proposed.status is BlueprintStatus.PROPOSED
    assert proposed.confirmed_text is None
    selected = tuple(item.id for item in proposed.directions)
    text = "Isolation exposes a smuggling route, but its operators remain unknown."
    with pytest.raises(PermissionError):
        proposed.confirm(uuid4(), proposed.version, selected, text)
    with pytest.raises(ValueError, match="Stale"):
        proposed.confirm(proposed.author_id, draft.version, selected, text)
    confirmed = proposed.confirm(proposed.author_id, proposed.version, selected, text)
    assert confirmed.status is BlueprintStatus.CONFIRMED
    assert confirmed.confirmed_text == text
    assert confirmed.confirmed_at is not None
    assert confirmed.selected == selected
    assert confirmed.intents == draft.intents
    assert confirmed.source_text == draft.source_text
    assert len(confirmed.anchors) == 4
    assert confirmed.anchors[1].direction_ids == (selected[1],)
    assert confirmed.anchors[3].intent_id == draft.intents[3].id
    with pytest.raises(ValueError):
        confirmed.propose(draft.author_id, confirmed.version, options(draft))


def test_park_reject_and_regenerate_do_not_reuse_unavailable_directions() -> None:
    draft = analysis()
    actor = draft.author_id
    proposed = draft.propose(actor, draft.version, options(draft))
    first, second = (item.id for item in proposed.directions)
    parked = proposed.dispose(actor, proposed.version, first, Disposition.PARKED)
    with pytest.raises(ValueError, match="unavailable"):
        parked.confirm(actor, parked.version, (first,), "Must first resume")
    resumed = parked.dispose(actor, parked.version, first, Disposition.AVAILABLE)
    rejected = resumed.dispose(actor, resumed.version, second, Disposition.REJECTED)
    with pytest.raises(ValueError):
        rejected.dispose(actor, rejected.version, second, Disposition.AVAILABLE)
    regenerated = rejected.propose(actor, rejected.version, options(draft))
    assert regenerated.generation == 2
    assert len(regenerated.directions) == 4
    assert regenerated.directions[1].disposition is Disposition.REJECTED
    with pytest.raises(ValueError, match="unavailable"):
        regenerated.confirm(actor, regenerated.version, (first,), "Old generation")
    new_first = regenerated.directions[2].id
    assert regenerated.confirm(actor, regenerated.version, (new_first,), "New plan").selected == (
        new_first,
    )


def test_source_and_direction_validation_preserve_blueprint_scope() -> None:
    draft = analysis()
    with pytest.raises(ValueError, match="verbatim"):
        IntentInput("A monarchy", Classification.EXPLICIT, "An isolated port.", 1)
    with pytest.raises(ValueError, match="original author input"):
        draft.analyze(
            draft.author_id,
            draft.version,
            (IntentInput("Foreign source", Classification.EXPLICIT, "Foreign source", 1),),
        )
    with pytest.raises(ValueError, match="grounded"):
        draft.propose(draft.author_id, draft.version, options(analysis()))
    with pytest.raises(ValueError, match="two to four"):
        draft.propose(draft.author_id, draft.version, options(draft)[:1])
