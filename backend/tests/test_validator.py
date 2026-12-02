"""Suggestion_Validator tests (task 25.2). Each rejection test violates exactly one rule.

Covers Req 9.1-9.5, 9.12, 8.3, 8.15, 8.16, 8.19 and 18.2 (a valid suggestion is accepted).
"""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest

from app.ai.validator import REASON_ORDER, validate_suggestions, word_count
from app.schemas.ai import CompositionSnapshot, Constraints, LlmOutput

EMPTY_LANES = {"kick": [], "snare": [], "closed_hat": [], "open_hat": []}


def make_snapshot() -> CompositionSnapshot:
    return CompositionSnapshot.model_validate(
        {
            "snapshotVersion": 1,
            "bpm": 120,
            "key": 0,
            "scale": "major",
            "loopBars": 4,
            "tracks": [
                {"type": "chords", "noteCount": 3, "lowestPitch": 60, "highestPitch": 67,
                 "avgVelocity": 90, "notesPerBar": 1.0}
            ],
            "chordsPerBar": [["C"], ["C"], ["C"], ["C"]],
            "drumSteps": EMPTY_LANES,
            "missingLayers": ["bass"],
        }
    )


def make_constraints(allowed: list | None = None) -> Constraints:
    return Constraints.model_validate(
        {
            "loopSteps": 64,
            "candidateLayers": ["bass"],
            "blockedFeatures": {},
            "allowedCitationIds": [str(i) for i in (allowed or [])],
        }
    )


def good_bass() -> dict[str, Any]:
    return {
        "layer": "bass",
        "title": "Steady root bass",
        "plainDescription": "A low note on each beat that follows your chords.",
        "rationale": "Your song is at 120 BPM and has no bass yet.",
        "citedDecisionIds": [],
        "notes": [
            {"pitch": 36, "startStep": 0, "lengthSteps": 4, "velocity": 90},
            {"pitch": 43, "startStep": 4, "lengthSteps": 4, "velocity": 90},
        ],
        "drumSteps": None,
    }


def run(suggestions: list[dict[str, Any]], layer: str = "bass", **kw: Any):
    raw = LlmOutput.model_validate({"schemaVersion": 1, "targetLayer": layer, "suggestions": suggestions})
    return validate_suggestions(raw, make_snapshot(), kw.pop("constraints", make_constraints()), **kw)


def mutated(**changes: Any) -> dict[str, Any]:
    s = good_bass()
    s.update(changes)
    return s


def with_note(**changes: Any) -> dict[str, Any]:
    s = good_bass()
    s["notes"] = [{**s["notes"][0], **changes}]
    return s


def test_valid_suggestion_is_accepted() -> None:
    (v,) = run([good_bass()])
    assert v.accepted and v.reasons == () and v.suggestion is not None


def test_valid_drum_suggestion_is_accepted() -> None:
    drums = {**good_bass(), "layer": "drums", "notes": None, "rationale": "A drums groove at 120 BPM.",
             "drumSteps": {**EMPTY_LANES, "kick": [0, 4, 8, 12]}}
    (v,) = run([drums], layer="drums")
    assert v.reasons == ()


def test_input_is_not_mutated() -> None:
    raw = LlmOutput.model_validate({"schemaVersion": 1, "targetLayer": "bass", "suggestions": [good_bass()]})
    before = raw.model_dump()
    validate_suggestions(raw, make_snapshot(), make_constraints())
    assert raw.model_dump() == before


def test_schema_rejection_for_mapping_input() -> None:
    bad = good_bass()
    del bad["title"]
    verdicts = validate_suggestions(
        {"schemaVersion": 1, "targetLayer": "bass", "suggestions": [bad, good_bass()]},
        make_snapshot(), make_constraints(),
    )
    assert verdicts[0].reasons == ("schema",)
    assert verdicts[1].accepted


def test_schema_rejection_for_non_response() -> None:
    (v,) = validate_suggestions({"nonsense": 1}, make_snapshot(), make_constraints())
    assert v.reasons == ("schema",)


def test_too_many_suggestions() -> None:
    many = [with_note(pitch=36 + i) for i in range(11)]
    verdicts = run(many)
    assert all(v.reasons == ("too_many_suggestions",) for v in verdicts)


def test_ten_suggestions_are_tolerated() -> None:
    verdicts = run([with_note(pitch=36 + i * 2 % 12 + 12 * (i // 6)) for i in range(10)])
    assert "too_many_suggestions" not in {r for v in verdicts for r in v.reasons}


REJECTIONS: list[tuple[str, dict[str, Any]]] = [
    ("layer_mismatch", mutated(layer="melody")),
    ("pattern_shape", mutated(notes=None)),
    ("pitch_range", with_note(pitch=132)),  # 132 is a C by pitch class, so only the range rule fails
    ("velocity_range", with_note(velocity=128)),
    ("start_negative", with_note(startStep=-1)),
    ("duration_not_positive", with_note(lengthSteps=0)),
    ("outside_loop", with_note(startStep=62, lengthSteps=4)),
    ("scale_fit", with_note(pitch=37)),
    ("rationale_length", mutated(rationale="Your song is at 120 BPM " + "word " * 60)),
    ("title_length", mutated(title="")),
    ("title_length", mutated(title="one two three four five six seven eight nine")),
    ("plain_description_length", mutated(plainDescription=" ")),
    ("plain_description_length", mutated(plainDescription=" ".join(["word"] * 21))),
    ("forbidden_term", mutated(title="Midi bass line")),
    ("forbidden_term", mutated(plainDescription="Plays one note per tick.")),
    ("rationale_no_reference", mutated(rationale="This sounds nice and fits well.")),
    ("bad_citation", mutated(citedDecisionIds=[str(uuid4())])),
]


@pytest.mark.parametrize(("reason", "suggestion"), REJECTIONS)
def test_each_rule_rejects_alone(reason: str, suggestion: dict[str, Any]) -> None:
    layer = suggestion["layer"]
    verdicts = run([suggestion], layer="bass" if layer == "melody" else layer)
    (v,) = verdicts
    assert v.reasons == (reason,)
    assert v.suggestion is None


def test_chord_tone_counts_for_scale_fit() -> None:
    # C major key; chord Am in bar 0 is diatonic, so use a chord with a non-scale tone instead.
    snap = make_snapshot().model_copy(update={"chords_per_bar": [["Cm"], ["C"], ["C"], ["C"]]})
    s = with_note(pitch=39)  # D# is only in the Cm chord
    raw = LlmOutput.model_validate({"schemaVersion": 1, "targetLayer": "bass", "suggestions": [s]})
    (v,) = validate_suggestions(raw, snap, make_constraints())
    assert v.accepted


def test_scale_fit_allows_ten_percent_misses() -> None:
    notes = [{"pitch": 36, "startStep": i, "lengthSteps": 1, "velocity": 90} for i in range(9)]
    notes.append({"pitch": 37, "startStep": 9, "lengthSteps": 1, "velocity": 90})
    (v,) = run([mutated(notes=notes)])
    assert v.accepted


def test_drum_step_out_of_pattern_is_rejected() -> None:
    drums = {**good_bass(), "layer": "drums", "notes": None, "rationale": "A drums groove at 120 BPM.",
             "drumSteps": {**EMPTY_LANES, "kick": [16]}}
    (v,) = run([drums], layer="drums")
    assert v.reasons == ("outside_loop",)


def test_duplicate_pattern_rejects_the_second() -> None:
    a, b = run([good_bass(), mutated(title="Another title")])
    assert a.accepted
    assert b.reasons == ("duplicate_pattern",)


def test_cited_id_in_allowed_list_is_accepted() -> None:
    cid = uuid4()
    (v,) = run([mutated(citedDecisionIds=[str(cid)])], constraints=make_constraints([cid]))
    assert v.accepted


def test_blocked_feature_rejects() -> None:
    (v,) = run([good_bass()], memory_blocked={"bass": {"density=high"}},
               features_fn=lambda s, snap: {"density=high"})
    assert v.reasons == ("blocked_feature",)


def test_blocked_feature_for_other_layer_is_ignored() -> None:
    (v,) = run([good_bass()], memory_blocked={"drums": {"density=high"}},
               features_fn=lambda s, snap: {"density=high"})
    assert v.accepted


def test_reasons_follow_the_fixed_order() -> None:
    bad = with_note(pitch=200, velocity=0)
    bad.update(title="", rationale="nothing here")
    (v,) = run([bad])
    assert list(v.reasons) == [r for r in REASON_ORDER if r in v.reasons]
    assert {"pitch_range", "velocity_range", "title_length", "rationale_no_reference"} <= set(v.reasons)


def test_empty_rationale_fails_length() -> None:
    # An empty rationale cannot cite the snapshot either, so both reasons appear.
    (v,) = run([mutated(rationale="")])
    assert v.reasons == ("rationale_length", "rationale_no_reference")


def test_forbidden_term_word_boundaries() -> None:
    assert run([mutated(title="Ticket bass")])[0].accepted
    assert run([mutated(title="TICK bass")])[0].reasons == ("forbidden_term",)


def test_word_count() -> None:
    assert word_count("  ") == 0
    assert word_count(" a  b ") == 2
