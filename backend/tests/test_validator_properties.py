"""Property tests for the Suggestion_Validator.

Property 12 (validator rules; Req 9.2-9.5, 8.15, 18.2) and Property 34 (title and description
limits, forbidden words; Req 8.15, 8.16, 9.4).
"""

from __future__ import annotations

import copy
from typing import Any

from hypothesis import given, settings
from hypothesis import strategies as st

from app.ai.validator import validate_suggestions
from app.schemas.ai import LlmOutput
from tests.test_validator import good_bass, make_constraints, make_snapshot

SETTINGS = settings(max_examples=150, deadline=None)
LOOP_STEPS = 64
C_MAJOR_PITCHES = [p for p in range(24, 97) if p % 12 in (0, 2, 4, 5, 7, 9, 11)]
WORD = st.text(alphabet="abcdefghijklmnopqrstuvwxyz", min_size=1, max_size=8).filter(
    lambda w: w not in ("midi", "tick")
)


def verdicts_for(suggestion: dict[str, Any]):
    raw = {"schemaVersion": 1, "targetLayer": "bass", "suggestions": [suggestion]}
    return validate_suggestions(raw, make_snapshot(), make_constraints())


def with_notes(notes: list[dict[str, int]]) -> dict[str, Any]:
    return {**good_bass(), "notes": notes}


@st.composite
def valid_note(draw: st.DrawFn) -> dict[str, int]:
    start = draw(st.integers(0, LOOP_STEPS - 1))
    length = draw(st.integers(1, LOOP_STEPS - start))
    return {"pitch": draw(st.sampled_from(C_MAJOR_PITCHES)), "startStep": start, "lengthSteps": length,
            "velocity": draw(st.integers(1, 127))}


# ---- Property 12 ---------------------------------------------------------------------------


@SETTINGS
@given(st.lists(valid_note(), min_size=1, max_size=12))
def test_property_12_valid_notes_are_accepted(notes: list[dict[str, int]]) -> None:
    (v,) = verdicts_for(with_notes(notes))
    assert v.accepted and v.reasons == ()


@SETTINGS
@given(valid_note(), st.one_of(st.integers(max_value=-1), st.integers(min_value=128)))
def test_property_12_pitch_out_of_range_is_rejected(note: dict[str, int], pitch: int) -> None:
    (v,) = verdicts_for(with_notes([{**note, "pitch": pitch}]))
    assert not v.accepted and "pitch_range" in v.reasons


@SETTINGS
@given(valid_note(), st.one_of(st.integers(max_value=0), st.integers(min_value=128)))
def test_property_12_velocity_out_of_range_is_rejected(note: dict[str, int], velocity: int) -> None:
    (v,) = verdicts_for(with_notes([{**note, "velocity": velocity}]))
    assert not v.accepted and "velocity_range" in v.reasons


@SETTINGS
@given(valid_note(), st.integers(max_value=-1))
def test_property_12_negative_start_is_rejected(note: dict[str, int], start: int) -> None:
    (v,) = verdicts_for(with_notes([{**note, "startStep": start}]))
    assert not v.accepted and "start_negative" in v.reasons


@SETTINGS
@given(valid_note(), st.integers(max_value=0))
def test_property_12_non_positive_duration_is_rejected(note: dict[str, int], length: int) -> None:
    (v,) = verdicts_for(with_notes([{**note, "lengthSteps": length}]))
    assert not v.accepted and "duration_not_positive" in v.reasons


@SETTINGS
@given(valid_note(), st.data())
def test_property_12_note_outside_loop_is_rejected(note: dict[str, int], data: st.DataObject) -> None:
    start = data.draw(st.integers(0, LOOP_STEPS + 20))
    length = data.draw(st.integers(1, 40).filter(lambda n: start + n > LOOP_STEPS))
    (v,) = verdicts_for(with_notes([{**note, "startStep": start, "lengthSteps": length}]))
    assert not v.accepted and "outside_loop" in v.reasons


@SETTINGS
@given(st.lists(valid_note(), min_size=1, max_size=8), st.integers(min_value=0, max_value=7))
def test_property_12_validator_never_mutates_input_and_is_deterministic(
    notes: list[dict[str, int]], bad_index: int
) -> None:
    notes = copy.deepcopy(notes)
    notes[bad_index % len(notes)]["velocity"] = 500  # mix valid and invalid notes
    raw = LlmOutput.model_validate(
        {"schemaVersion": 1, "targetLayer": "bass", "suggestions": [with_notes(notes)]}
    )
    mapping = {"schemaVersion": 1, "targetLayer": "bass", "suggestions": [with_notes(notes)]}
    before_raw, before_map = raw.model_dump(), copy.deepcopy(mapping)
    snapshot, constraints = make_snapshot(), make_constraints()
    first = validate_suggestions(raw, snapshot, constraints)
    second = validate_suggestions(raw, snapshot, constraints)
    third = validate_suggestions(mapping, snapshot, constraints)
    assert first == second == third
    assert raw.model_dump() == before_raw
    assert mapping == before_map
    assert not first[0].accepted


# ---- Property 34 ---------------------------------------------------------------------------


@SETTINGS
@given(st.lists(WORD, min_size=9, max_size=20))
def test_property_34_long_title_is_rejected(words: list[str]) -> None:
    (v,) = verdicts_for({**good_bass(), "title": " ".join(words)})
    assert "title_length" in v.reasons


@SETTINGS
@given(st.lists(WORD, min_size=1, max_size=8))
def test_property_34_title_within_limit_is_accepted(words: list[str]) -> None:
    (v,) = verdicts_for({**good_bass(), "title": " ".join(words)})
    assert v.accepted


@SETTINGS
@given(st.lists(WORD, min_size=21, max_size=40))
def test_property_34_long_description_is_rejected(words: list[str]) -> None:
    (v,) = verdicts_for({**good_bass(), "plainDescription": " ".join(words)})
    assert "plain_description_length" in v.reasons


@SETTINGS
@given(st.lists(WORD, min_size=1, max_size=20))
def test_property_34_description_within_limit_is_accepted(words: list[str]) -> None:
    (v,) = verdicts_for({**good_bass(), "plainDescription": " ".join(words)})
    assert v.accepted


@SETTINGS
@given(st.lists(WORD, min_size=57, max_size=90))
def test_property_34_long_rationale_is_rejected(words: list[str]) -> None:
    (v,) = verdicts_for({**good_bass(), "rationale": "Your song is at 120 BPM " + " ".join(words)})
    assert "rationale_length" in v.reasons


def _random_case(term: str, flips: list[bool]) -> str:
    return "".join(c.upper() if f else c for c, f in zip(term, flips, strict=True))


@SETTINGS
@given(
    st.sampled_from(["midi", "tick"]),
    st.lists(st.booleans(), min_size=4, max_size=4),
    st.lists(WORD, max_size=3),
    st.lists(WORD, max_size=3),
    st.sampled_from(["title", "plainDescription"]),
)
def test_property_34_standalone_forbidden_word_is_rejected(
    term: str, flips: list[bool], before: list[str], after: list[str], field: str
) -> None:
    text = " ".join([*before, _random_case(term, flips), *after])
    (v,) = verdicts_for({**good_bass(), field: text})
    assert "forbidden_term" in v.reasons and not v.accepted


@SETTINGS
@given(
    st.sampled_from(["midi", "tick"]),
    st.text(alphabet="abcdefghijklmnopqrstuvwxyz", max_size=4),
    st.text(alphabet="abcdefghijklmnopqrstuvwxyz", max_size=4),
    st.sampled_from(["title", "plainDescription"]),
)
def test_property_34_words_containing_the_substring_are_not_forbidden(
    term: str, prefix: str, suffix: str, field: str
) -> None:
    word = prefix + term + suffix
    if word.lower() == term:
        word = term + "s"  # "ticks" and "midis" are not the standalone word either
    (v,) = verdicts_for({**good_bass(), field: f"Plays {word} nicely"})
    assert "forbidden_term" not in v.reasons
