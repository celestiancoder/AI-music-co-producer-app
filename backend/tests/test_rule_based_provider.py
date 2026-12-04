"""Rule_Based_Provider and the pattern library (task 25.4).

Covers Req 10.3, 10.13, 8.3 and 11.5. Design properties touched: Property 14 (valid offline output),
Property 16 (repeated rejection lowers the score) and Property 34 (title and description limits).
The socket blocker from pytest.ini stays on, so any network call would fail these tests.
"""
from __future__ import annotations

import re
import itertools
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest

from app.ai.features import extract_features, feature_keys
from app.ai.providers.base import AiProvider, ProviderError, ProviderResult
from app.ai.providers.registry import get_provider
from app.ai.providers.rule_based import (
    RuleBasedProvider,
    adjustment_from_instruction,
    create_provider,
    layer_from_instruction,
    memory_adjustment,
    requested_features,
    suggestion_feature_keys,
)
from app.ai.validator import FORBIDDEN_TERM_RE, validate_suggestions, word_count
from app.schemas.ai import (
    DrumLaneSteps,
    DrumsPattern,
    FallbackCause,
    LlmInput,
    LlmSuggestion,
    NoteDraft,
    NotesPattern,
)
from app.theory.chords import PITCH_CLASS_NAMES, diatonic_triads
from app.theory.patterns import (
    ALL_PATTERNS,
    PROGRESSIONS,
    PatternSpec,
    bass_roots,
    build_notes,
    drum_steps,
    parse_chord_name,
    patterns_for_layer,
)
from app.theory.scales import SCALE_INTERVALS, is_in_scale

EMPTY_LANES = {"kick": [], "snare": [], "closed_hat": [], "open_hat": []}
FOUR_ON_FLOOR_TITLE = "Steady four-on-the-floor beat"
ALL_DENSITIES = ["density=low", "density=medium", "density=high"]


# --------------------------------------------------------------------------- builders


def track(kind: str, notes: int = 8, bars: int = 4) -> dict[str, Any]:
    return {"type": kind, "noteCount": notes, "lowestPitch": 40, "highestPitch": 70,
            "avgVelocity": 90, "notesPerBar": notes / bars}


def snapshot_dict(
    *, bpm: int = 120, key: int = 0, scale: str = "major", bars: int = 4,
    present: tuple[str, ...] = (), chords: list[list[str]] | None = None,
) -> dict[str, Any]:
    """`present` lists the layers that already have notes. The other layers are missing."""
    drum_steps_json = {"kick": [0, 8], "snare": [4, 12], "closed_hat": [], "open_hat": []} \
        if "drums" in present else EMPTY_LANES
    return {
        "snapshotVersion": 1, "bpm": bpm, "key": key, "scale": scale, "loopBars": bars,
        "tracks": [track(t, bars=bars) for t in present],
        "chordsPerBar": chords if chords is not None else [[] for _ in range(bars)],
        "drumSteps": drum_steps_json,
        "missingLayers": [layer for layer in ("drums", "bass", "chords", "melody") if layer not in present],
    }


def recent_decision(layer: str, outcome: str, features: dict[str, str], decision_id: UUID | None = None) -> dict[str, Any]:
    return {"id": str(decision_id or uuid4()), "layer": layer, "outcome": outcome,
            "features": features, "createdAt": "2025-01-01T12:00:00Z"}


def make_input(
    snap: dict[str, Any] | None = None, *, task: str = "recommend", stats: dict | None = None,
    recent: list[dict] | None = None, blocked: dict | None = None, allowed_ids: list[str] | None = None,
    forced_layer: str | None = None, instruction: str | None = None, base: dict | None = None,
    candidate_layers: list[str] | None = None,
) -> LlmInput:
    snap = snap or snapshot_dict()
    payload: dict[str, Any] = {
        "schemaVersion": 1, "task": task, "snapshot": snap,
        "memory": {"countsByLayer": {}, "featureStats": stats or {}, "recent": recent or []},
        "constraints": {
            "loopSteps": snap["loopBars"] * 16,
            "candidateLayers": candidate_layers or snap["missingLayers"] or ["drums", "bass", "chords", "melody"],
            "forcedLayer": forced_layer, "blockedFeatures": blocked or {},
            "allowedCitationIds": allowed_ids or [],
        },
    }
    if task == "refine":
        payload["refinement"] = {"instruction": instruction, "baseSuggestion": base or base_bass()}
    return LlmInput.model_validate(payload)


def base_bass(count: int = 4) -> dict[str, Any]:
    return {
        "layer": "bass", "title": "Steady root bass", "plainDescription": "A low note on each beat.",
        "rationale": "Your song is at 120 BPM and has no bass yet.", "citedDecisionIds": [],
        # `count` notes in each of the 4 bars
        "notes": [{"pitch": 36, "startStep": bar * 16 + s * (16 // count), "lengthSteps": 16 // count, "velocity": 90}
                  for bar in range(4) for s in range(count)],
        "drumSteps": None,
    }


def base_drums(kick: list[int], snare: list[int], closed_hat: list[int], open_hat: list[int] | None = None) -> dict[str, Any]:
    return {
        "layer": "drums", "title": "Some beat", "plainDescription": "A beat.",
        "rationale": "Your song is at 120 BPM.", "citedDecisionIds": [], "notes": None,
        "drumSteps": {"kick": kick, "snare": snare, "closed_hat": closed_hat, "open_hat": open_hat or []},
    }


def run(inp: LlmInput) -> list[LlmSuggestion]:
    return RuleBasedProvider().generate(inp, timeout_s=1.0).output.suggestions


def validator_verdicts(inp: LlmInput, out):
    layer = out.target_layer
    blocked = {layer: set(inp.constraints.blocked_features.get(layer, []))}
    return validate_suggestions(out, inp.snapshot, inp.constraints, memory_blocked=blocked,
                                features_fn=suggestion_feature_keys)


def hit_count(s: LlmSuggestion) -> int:
    assert s.drum_steps is not None
    return sum(len(getattr(s.drum_steps, lane)) for lane in EMPTY_LANES)


SCENARIOS = {
    "empty": (),
    "drums_only": ("drums",),
    "chords_only": ("chords",),
    "full": ("drums", "chords", "bass", "melody"),
}


# --------------------------------------------------------------------------- pattern library


def _drafts(notes) -> list[NoteDraft]:
    return [NoteDraft(pitch=n.pitch, start_tick=n.start_step * 120, duration_tick=n.length_steps * 120,
                      velocity=n.velocity) for n in notes]


def _chords_for(key: int, scale: str, bars: int) -> list[list[str]]:
    names = [t.name for t in diatonic_triads(key, scale)]
    prog = PROGRESSIONS[scale]
    return [[names[prog[b % len(prog)]]] for b in range(bars)]


@pytest.mark.parametrize("spec", ALL_PATTERNS, ids=lambda s: s.id)
def test_library_text_limits_and_unique_ids(spec: PatternSpec) -> None:
    assert 1 <= word_count(spec.title) <= 8
    assert 1 <= word_count(spec.description) <= 20
    assert not FORBIDDEN_TERM_RE.search(spec.title) and not FORBIDDEN_TERM_RE.search(spec.description)
    assert len({p.id for p in ALL_PATTERNS}) == len(ALL_PATTERNS)
    # Each layer offers enough patterns for 3 different suggestions.
    assert all(len(patterns_for_layer(layer)) >= 3 for layer in ("drums", "bass", "chords", "melody"))


@pytest.mark.parametrize("spec", ALL_PATTERNS, ids=lambda s: s.id)
def test_declared_tags_match_extract_features(spec: PatternSpec) -> None:
    """Every key, scale and chord situation gives the tags the pattern declares."""
    for key, scale, bars in itertools.product(range(12), SCALE_INTERVALS, (1, 4, 8)):
        if spec.layer == "drums":
            pattern: Any = DrumsPattern(kind="drums", step_count=16, steps=DrumLaneSteps(**drum_steps(spec)))
            contexts: list[list[list[str]] | None] = [None]
        else:
            contexts = [None, _chords_for(key, scale, bars), [["Bdim"]] * bars, [[], ["F#m"]] + [[]] * (bars - 2)][:4]
        for chords in contexts:
            if spec.layer != "drums":
                notes = build_notes(spec, key, scale, bars, chords)
                pattern = NotesPattern(kind="notes", notes=_drafts(notes))
            keys = set(feature_keys(extract_features(pattern, bars, spec.layer)))
            assert set(spec.tags) <= keys, (spec.id, key, scale, bars, chords, keys)


@pytest.mark.parametrize("key,scale", [(k, s) for k in range(12) for s in SCALE_INTERVALS])
def test_pitched_patterns_are_in_key(key: int, scale: str) -> None:
    chords = _chords_for(key, scale, 4)
    for spec in ALL_PATTERNS:
        if spec.layer == "drums":
            continue
        for ctx in (None, chords):
            for n in build_notes(spec, key, scale, 4, ctx):
                assert 0 <= n.pitch <= 127 and 1 <= n.velocity <= 127
                assert n.start_step >= 0 and n.start_step + n.length_steps <= 64
                assert is_in_scale(n.pitch, key, scale), (spec.id, n)


def test_bass_follows_chord_roots_and_falls_back_to_the_key() -> None:
    spec = patterns_for_layer("bass")[0]
    notes = build_notes(spec, 0, "major", 4, [["C"], ["G"], ["Am"], ["F"]])
    assert [n.pitch % 12 for n in notes] == [0, 7, 9, 5]
    assert all(n.pitch < 48 for n in notes)
    assert {n.pitch % 12 for n in build_notes(spec, 2, "natural_minor", 2, None)} == {2}
    assert bass_roots(0, [[], ["Am"], []]) == [(9, 7), (9, 7), (9, 7)]  # gaps reuse the known chord
    assert bass_roots(5, [[], []]) == [(5, 7), (5, 7)]
    assert parse_chord_name("F#dim") == (6, 6) and parse_chord_name("Cmaj7") is None


def test_chords_cycle_the_progression_in_key() -> None:
    spec = patterns_for_layer("chords")[0]
    notes = build_notes(spec, 0, "major", 4, None)
    roots = [min(n.pitch for n in notes if n.start_step == b * 16) % 12 for b in range(4)]
    assert roots == [0, 7, 9, 5]  # C G Am F
    assert all(53 <= n.pitch <= 70 for n in notes)


# --------------------------------------------------------------------------- provider basics


def test_factory_and_registry() -> None:
    provider = create_provider(SimpleNamespace())
    assert isinstance(provider, AiProvider) and provider.name == "rule_based"
    assert isinstance(get_provider(SimpleNamespace(ai_provider="rule_based")), RuleBasedProvider)


@pytest.mark.parametrize("scenario", list(SCENARIOS))
def test_valid_output_for_empty_drums_only_chords_only_and_full_projects(scenario: str) -> None:
    present = SCENARIOS[scenario]
    chords = [["C"], ["G"], ["Am"], ["F"]] if "chords" in present else None
    inp = make_input(snapshot_dict(present=present, chords=chords))
    result = RuleBasedProvider().generate(inp, timeout_s=1.0)
    assert isinstance(result, ProviderResult) and result.provider == "rule_based" and result.model is None
    out = result.output
    assert 1 <= len(out.suggestions) <= 10
    assert all(s.layer == out.target_layer for s in out.suggestions)
    assert all(v.accepted for v in validator_verdicts(inp, out))


def test_target_layer_priority_and_sparsest_layer() -> None:
    def layer(**kw: Any) -> str:
        return RuleBasedProvider().generate(make_input(snapshot_dict(**kw)), timeout_s=1).output.target_layer

    assert layer(present=()) == "drums"
    assert layer(present=("drums",)) == "chords"
    assert layer(present=("drums", "chords")) == "bass"
    assert layer(present=("drums", "chords", "bass")) == "melody"
    # Nothing missing: the layer with the fewest notes per bar is chosen.
    snap = snapshot_dict(present=("drums", "chords", "bass", "melody"))
    snap["tracks"] = [
        {**track("drums"), "notesPerBar": 10.0}, {**track("chords"), "notesPerBar": 3.0},
        {**track("bass"), "notesPerBar": 1.0}, {**track("melody"), "notesPerBar": 6.0},
    ]
    assert RuleBasedProvider().generate(make_input(snap), timeout_s=1).output.target_layer == "bass"
    forced = make_input(snapshot_dict(), forced_layer="melody")
    assert RuleBasedProvider().generate(forced, timeout_s=1).output.target_layer == "melody"


def test_returns_three_different_suggestions_with_plain_text() -> None:
    for present in SCENARIOS.values():
        inp = make_input(snapshot_dict(present=present))
        out = RuleBasedProvider().generate(inp, timeout_s=1).output
        assert 1 <= len(out.suggestions) <= 10 and len(out.suggestions) == 3
        assert len({s.title for s in out.suggestions}) == 3
        for s in out.suggestions:
            assert 1 <= word_count(s.title) <= 8
            assert 1 <= word_count(s.plain_description) <= 20
            assert 1 <= word_count(s.rationale) <= 60
            assert not FORBIDDEN_TERM_RE.search(s.title + " " + s.plain_description)
            assert (s.drum_steps is None) != (s.notes is None)


def test_rationale_cites_a_snapshot_value() -> None:
    inp = make_input(snapshot_dict(bpm=97, key=3, scale="natural_minor", present=("chords",),
                                   chords=[["D#m"]] * 4))
    for s in run(inp):
        assert "97 BPM" in s.rationale and "D#" in s.rationale and "minor" in s.rationale


def test_rationale_does_not_name_another_track_as_the_target() -> None:
    """Every layer: "<other layer> track" must not appear as the thing being changed."""
    for present in SCENARIOS.values():
        for forced in ("drums", "chords", "bass", "melody"):
            inp = make_input(snapshot_dict(present=present, chords=[["C"]] * 4))
            inp.constraints.forced_layer = forced  # type: ignore[assignment]
            for s in run(inp):
                assert not re.search(r"\b(drums?|chords?|bass|melody|lead)\s+track\b", s.rationale, re.I), s.rationale


def test_is_deterministic_and_input_is_not_mutated() -> None:
    inp = make_input(snapshot_dict(present=("drums", "chords"), chords=[["C"]] * 4))
    before = inp.model_dump_json()
    first = RuleBasedProvider().generate(inp, timeout_s=1).output
    second = RuleBasedProvider().generate(inp, timeout_s=9).output
    assert first.model_dump() == second.model_dump()
    assert inp.model_dump_json() == before


def test_every_valid_snapshot_gets_valid_suggestions() -> None:
    """Runs the Suggestion_Validator over the output for 12 keys x 2 scales x 3 loop sizes x 4 scenarios."""
    checked = 0
    for key, scale, bars, scenario in itertools.product(range(12), SCALE_INTERVALS, (1, 4, 8), SCENARIOS):
        present = SCENARIOS[scenario]
        chords = _chords_for(key, scale, bars) if "chords" in present else None
        inp = make_input(snapshot_dict(bpm=60 + key * 15, key=key, scale=scale, bars=bars, present=present,
                                       chords=chords))
        out = RuleBasedProvider().generate(inp, timeout_s=1).output
        assert len(out.suggestions) == 3, (key, scale, bars, scenario)
        assert all(v.accepted for v in validator_verdicts(inp, out)), (key, scale, bars, scenario)
        checked += 1
    assert checked == 12 * 2 * 3 * 4


def test_every_refine_instruction_gets_valid_suggestions() -> None:
    bases = {"bass": base_bass(), "drums": base_drums([0, 8], [4, 12], [])}
    words = ["busier", "make it simpler", "higher please", "go lower", "something different", "less", "add drums",
             "more chords", "a melody"]
    for (name, base), text, scenario in itertools.product(bases.items(), words, SCENARIOS):
        inp = make_input(snapshot_dict(present=SCENARIOS[scenario]), task="refine", instruction=text, base=base)
        out = RuleBasedProvider().generate(inp, timeout_s=1).output
        assert all(v.accepted for v in validator_verdicts(inp, out)), (name, text, scenario)


# --------------------------------------------------------------------------- memory (Req 11.5)


def test_repeated_rejection_scores_lower_than_none() -> None:
    """Property 16 as a unit check: >= 2 rejections score lower than zero, and lower than one."""
    keys = ["density=high", "rhythm=syncopated"]
    zero = memory_adjustment(keys, {})
    once = memory_adjustment(keys, {"density=high": {"rejected": 1}})
    twice = memory_adjustment(keys, {"density=high": {"rejected": 2}})
    assert twice < once < zero
    assert memory_adjustment(keys, {"density=high": {"accepted": 1}}) == zero + 0.5
    assert memory_adjustment(keys, {"density=high": {"rejected": 5, "accepted": 1}}) < zero


def test_memory_moves_a_rejected_pattern_down() -> None:
    plain = run(make_input(snapshot_dict(bpm=120)))
    assert plain[0].title == FOUR_ON_FLOOR_TITLE
    stats = {"drums": {"rhythm=four_on_floor": {"rejected": 1}}}  # one rejection: lowered, not blocked
    after = run(make_input(snapshot_dict(bpm=120), stats=stats))
    assert after[0].title != FOUR_ON_FLOOR_TITLE
    liked = {"drums": {"rhythm=straight": {"accepted": 3}}}  # +0.5 lifts the backbeat above the four-on-the-floor
    assert run(make_input(snapshot_dict(bpm=120), stats=liked))[0].title == "Classic backbeat"


def test_blocked_features_are_never_produced() -> None:
    for blocked in (["rhythm=four_on_floor"], ["density=medium"], ["density=medium", "rhythm=syncopated"]):
        inp = make_input(snapshot_dict(), blocked={"drums": blocked})
        suggestions = run(inp)
        assert suggestions
        for s in suggestions:
            assert not set(blocked) & suggestion_feature_keys(s, inp.snapshot)
    # The stats alone also block a feature that was rejected twice.
    inp = make_input(snapshot_dict(), stats={"drums": {"rhythm=four_on_floor": {"rejected": 2}}})
    assert all("rhythm=four_on_floor" not in suggestion_feature_keys(s, inp.snapshot) for s in run(inp))


def test_blocked_layer_hands_over_to_the_next_layer_and_refine_gives_up() -> None:
    inp = make_input(snapshot_dict(), blocked={"drums": ALL_DENSITIES})
    assert RuleBasedProvider().generate(inp, timeout_s=1).output.target_layer == "chords"
    refine = make_input(snapshot_dict(), task="refine", instruction="try another one",
                        base=base_drums([0, 8], [4, 12], []), blocked={"drums": ALL_DENSITIES})
    with pytest.raises(ProviderError) as err:
        RuleBasedProvider().generate(refine, timeout_s=1)
    assert err.value.cause == FallbackCause.empty_candidates


def test_decisions_are_cited_when_memory_changed_the_choice() -> None:
    rejected_id, accepted_id, stranger_id = uuid4(), uuid4(), uuid4()
    four = {"density": "medium", "span": "none", "register": "none", "rhythm": "four_on_floor"}
    back = {"density": "medium", "span": "none", "register": "none", "rhythm": "straight"}
    stats = {"drums": {"rhythm=four_on_floor": {"rejected": 1}, "rhythm=straight": {"accepted": 1}}}
    recent = [recent_decision("drums", "rejected", four, rejected_id),
              recent_decision("drums", "accepted", back, accepted_id),
              recent_decision("drums", "rejected", four, stranger_id)]
    inp = make_input(snapshot_dict(bpm=120), stats=stats, recent=recent,
                     allowed_ids=[str(rejected_id), str(accepted_id)])
    suggestions = run(inp)
    cited = {c for s in suggestions for c in s.cited_decision_ids}
    assert rejected_id in cited and accepted_id in cited and stranger_id not in cited
    assert all(v.accepted for v in validator_verdicts(inp, RuleBasedProvider().generate(inp, timeout_s=1).output))
    assert any("turned down" in s.rationale for s in suggestions)
    assert any("accepted a similar" in s.rationale for s in suggestions)
    # Without memory nothing is cited.
    assert all(not s.cited_decision_ids for s in run(make_input(snapshot_dict(bpm=120))))


# --------------------------------------------------------------------------- refine


def test_keyword_helpers() -> None:
    assert layer_from_instruction("add a Bass line", "drums") == "bass"
    assert layer_from_instruction("less drums, more bass", "bass") == "bass"  # base layer named: keep it
    assert layer_from_instruction("make it pop", "chords") == "chords"
    assert adjustment_from_instruction("a bit busier") == "busier"
    assert adjustment_from_instruction("less busy") == "sparser"
    assert adjustment_from_instruction("simpler") == "sparser"
    assert adjustment_from_instruction("hello") is None
    assert requested_features("busier") == {"density=high"}
    assert requested_features("hello") == frozenset()


def test_refine_keeps_the_base_layer_and_changes_it_on_keyword() -> None:
    snap = snapshot_dict(present=("drums", "chords"))
    kept = RuleBasedProvider().generate(
        make_input(snap, task="refine", instruction="make it feel warmer"), timeout_s=1).output
    assert kept.target_layer == "bass" and all(s.layer == "bass" for s in kept.suggestions)
    moved = RuleBasedProvider().generate(
        make_input(snap, task="refine", instruction="actually give me drums"), timeout_s=1).output
    assert moved.target_layer == "drums" and all(s.drum_steps is not None for s in moved.suggestions)
    forced = RuleBasedProvider().generate(
        make_input(snap, task="refine", instruction="actually give me drums", forced_layer="bass"), timeout_s=1).output
    assert forced.target_layer == "bass"


def test_refine_busier_and_sparser_change_the_pattern() -> None:
    snap = snapshot_dict(present=("drums", "chords"))
    base = base_bass(count=4)
    busier = run(make_input(snap, task="refine", instruction="busier", base=base))
    sparser = run(make_input(snap, task="refine", instruction="simpler", base=base))
    assert len(busier[0].notes or []) / 4 > 4
    assert len(sparser[0].notes or []) / 4 < 4
    # Similar words map to the same variants.
    assert [s.title for s in run(make_input(snap, task="refine", instruction="more", base=base))] \
        == [s.title for s in busier]
    # The base pattern itself is not offered back.
    drums = base_drums([0, 8], [4, 12], [])
    again = run(make_input(snapshot_dict(), task="refine", instruction="vary it", base=drums))
    assert all(s.drum_steps.kick != [0, 8] or s.drum_steps.snare != [4, 12] or s.drum_steps.closed_hat
               for s in again if s.drum_steps)


def test_refine_higher_and_lower_move_the_base_notes_one_octave() -> None:
    snap = snapshot_dict(present=("drums", "chords"))
    base = base_bass()
    for word, delta in (("higher", 12), ("lower", -12)):
        top = run(make_input(snap, task="refine", instruction=word, base=base))[0]
        base_notes = LlmSuggestion.model_validate(base).notes or []
        assert [n.pitch for n in top.notes or []] == [n.pitch + delta for n in base_notes]


def test_explicit_request_overrides_a_block_for_this_call_only() -> None:
    groove = base_drums([0, 3, 6, 10], [4, 12], list(range(0, 16, 2)))  # 14 hits, medium
    blocked = {"drums": ["density=high"]}
    asked = make_input(snapshot_dict(), task="refine", instruction="busier", base=groove, blocked=blocked)
    top = run(asked)[0]
    assert "density=high" in suggestion_feature_keys(top, asked.snapshot) and hit_count(top) > 14
    other = make_input(snapshot_dict(), task="refine", instruction="try another", base=groove, blocked=blocked)
    assert all("density=high" not in suggestion_feature_keys(s, other.snapshot) for s in run(other))
