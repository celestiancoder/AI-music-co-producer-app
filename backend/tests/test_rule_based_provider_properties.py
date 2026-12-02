"""Property 14: the Rule_Based_Provider returns valid suggestions without network.

**Validates: Requirements 10.2, 10.3, 10.13, 8.3, 8.15**

The pytest socket blocker stays on, so any network attempt by the provider fails these tests.
"""
from __future__ import annotations

import re
from typing import Any
from uuid import UUID

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from app.ai.providers.base import ProviderError
from app.ai.providers.rule_based import (
    RuleBasedProvider,
    requested_features,
    suggestion_feature_keys,
)
from app.ai.validator import FORBIDDEN_TERM_RE, validate_suggestions, word_count
from app.schemas.ai import FallbackCause, LlmInput
from app.theory.chords import PITCH_CLASS_NAMES, diatonic_triads

PBT = settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow, HealthCheck.data_too_large])

LAYERS = ("drums", "bass", "chords", "melody")
LANES = ("kick", "snare", "closed_hat", "open_hat")
FEATURE_KEYS = [
    "density=low", "density=medium", "density=high",
    "span=none", "span=narrow", "span=medium", "span=wide",
    "register=none", "register=low", "register=mid", "register=high",
    "rhythm=sustained", "rhythm=straight", "rhythm=syncopated", "rhythm=four_on_floor",
]
OUTCOMES = ("accepted", "rejected", "refined", "modified")
INSTRUCTIONS = [
    "try another one", "make it feel warmer", "busier", "make it simpler", "higher please", "go lower",
    "less", "more", "add drums", "more chords", "a melody", "give me bass", "less drums, more bass",
]
_LAYER_RX = {l: re.compile(rf"\b{w}\b", re.I) for l, w in
             (("bass", "bass"), ("drums", "drums?"), ("chords", "chords?"), ("melody", "melody"))}


# --------------------------------------------------------------------------- strategies


@st.composite
def snapshots(draw: st.DrawFn) -> dict[str, Any]:
    bars = draw(st.integers(1, 8))
    key = draw(st.integers(0, 11))
    scale = draw(st.sampled_from(["major", "natural_minor"]))
    tracks = []
    for _ in range(draw(st.integers(0, 8))):
        kind = draw(st.sampled_from(["drums", "bass", "chords", "melody", "lead"]))
        count = draw(st.integers(0, 64))
        if count == 0:
            tracks.append({"type": kind, "noteCount": 0, "lowestPitch": None, "highestPitch": None,
                           "avgVelocity": None, "notesPerBar": 0.0})
        else:
            lo = draw(st.integers(0, 127))
            hi = draw(st.integers(lo, 127))
            tracks.append({"type": kind, "noteCount": count, "lowestPitch": lo, "highestPitch": hi,
                           "avgVelocity": draw(st.integers(1, 127)), "notesPerBar": count / bars})
    present = {("melody" if t["type"] == "lead" else t["type"]) for t in tracks if t["noteCount"] > 0}
    names = [t.name for t in diatonic_triads(key, scale)]
    chords = [draw(st.lists(st.sampled_from(names), max_size=2)) for _ in range(bars)]
    drum_steps = {lane: sorted(draw(st.sets(st.integers(0, 16 * bars - 1), max_size=16))) for lane in LANES}
    return {
        "snapshotVersion": 1, "bpm": draw(st.integers(40, 240)), "key": key, "scale": scale, "loopBars": bars,
        "tracks": tracks, "chordsPerBar": chords, "drumSteps": drum_steps,
        "missingLayers": [l for l in LAYERS if l not in present],
    }


def _features_dict(draw: st.DrawFn) -> dict[str, str]:
    return {
        "density": draw(st.sampled_from(["low", "medium", "high"])),
        "span": draw(st.sampled_from(["none", "narrow", "medium", "wide"])),
        "register": draw(st.sampled_from(["none", "low", "mid", "high"])),
        "rhythm": draw(st.sampled_from(["sustained", "straight", "syncopated", "four_on_floor"])),
    }


def _base_suggestion(draw: st.DrawFn, bars: int) -> dict[str, Any]:
    common = {"title": "Base idea", "plainDescription": "A starting pattern.",
              "rationale": "Your song is at 120 BPM.", "citedDecisionIds": []}
    if draw(st.booleans()):
        steps = lambda: sorted(draw(st.sets(st.integers(0, 15), max_size=8)))  # noqa: E731
        return {**common, "layer": "drums", "notes": None,
                "drumSteps": {"kick": steps(), "snare": steps(), "closed_hat": steps(), "open_hat": steps()}}
    per_bar = draw(st.sampled_from([1, 2, 4, 8]))
    pitch = draw(st.integers(24, 60))
    notes = [{"pitch": pitch, "startStep": b * 16 + s * (16 // per_bar), "lengthSteps": 16 // per_bar, "velocity": 90}
             for b in range(bars) for s in range(per_bar)]
    return {**common, "layer": "bass", "notes": notes, "drumSteps": None}


@st.composite
def llm_inputs(draw: st.DrawFn, task: str | None = None) -> LlmInput:
    snap = draw(snapshots())
    task = task or draw(st.sampled_from(["recommend", "refine"]))
    layer_pool = st.sampled_from(LAYERS)

    recent = []
    for i in range(draw(st.integers(0, 10))):
        recent.append({"id": str(UUID(int=draw(st.integers(1, 2**64)))), "layer": draw(layer_pool),
                       "outcome": draw(st.sampled_from(OUTCOMES)), "features": _features_dict(draw),
                       "createdAt": "2025-01-01T12:00:00Z"})
    recent = list({r["id"]: r for r in recent}.values())

    stats: dict[str, Any] = {}
    counts: dict[str, Any] = {}
    for layer in LAYERS:
        feats = draw(st.lists(st.sampled_from(FEATURE_KEYS), max_size=6, unique=True))
        if feats:
            stats[layer] = {f: {o: n for o in OUTCOMES if (n := draw(st.integers(0, 3)))} for f in feats}
    blocked = {layer: draw(st.lists(st.sampled_from(FEATURE_KEYS), max_size=4, unique=True))
               for layer in LAYERS if draw(st.booleans())}
    allowed_ids = [r["id"] for r in recent if draw(st.booleans())]

    payload: dict[str, Any] = {
        "schemaVersion": 1, "task": task, "snapshot": snap,
        "memory": {"countsByLayer": counts, "featureStats": stats, "recent": recent},
        "constraints": {
            "loopSteps": snap["loopBars"] * 16,
            "candidateLayers": snap["missingLayers"] or list(LAYERS),
            "forcedLayer": None, "blockedFeatures": blocked, "allowedCitationIds": allowed_ids,
        },
    }
    if task == "refine":
        payload["refinement"] = {"instruction": draw(st.sampled_from(INSTRUCTIONS)),
                                 "baseSuggestion": _base_suggestion(draw, snap["loopBars"])}
    return LlmInput.model_validate(payload)


def generate_or_none(inp: LlmInput):
    """Output, or None when the decision memory leaves nothing (a documented ProviderError)."""
    try:
        return RuleBasedProvider().generate(inp, timeout_s=1.0).output
    except ProviderError as err:
        assert err.cause == FallbackCause.empty_candidates
        return None


def blocked_set(inp: LlmInput, layer: str) -> set[str]:
    blocked = set(inp.constraints.blocked_features.get(layer, []))  # type: ignore[call-overload]
    stats = inp.memory.feature_stats.get(layer, {})  # type: ignore[call-overload]
    blocked |= {k for k, o in stats.items() if o.get("rejected", 0) >= 2}
    return blocked


# --------------------------------------------------------------------------- properties


@PBT
@given(inp=llm_inputs())
def test_property_14_output_is_valid_and_plain(inp: LlmInput) -> None:
    """Property 14: 1..10 suggestions, all pass the validator, plain text limits, cites a snapshot value."""
    out = generate_or_none(inp)
    if out is None:
        return
    snap = inp.snapshot
    assert 1 <= len(out.suggestions) <= 10
    layer = out.target_layer
    # Req 11.6 / design "Explicit request override": a feature the refinement text asks for is not blocked.
    instruction = inp.refinement.instruction if inp.refinement else ""
    blocked = blocked_set(inp, layer) - requested_features(instruction)
    verdicts = validate_suggestions(
        out, snap, inp.constraints, memory_blocked={layer: blocked},
        features_fn=suggestion_feature_keys,
    )
    assert all(v.accepted for v in verdicts), [v for v in verdicts if not v.accepted]
    values = {str(snap.bpm), PITCH_CLASS_NAMES[snap.key], "minor" if "minor" in snap.scale else "major"}
    for s in out.suggestions:
        assert s.layer == layer
        assert 1 <= word_count(s.title) <= 8
        assert 1 <= word_count(s.plain_description) <= 20
        assert 1 <= word_count(s.rationale) <= 60
        for text in (s.title, s.plain_description, s.rationale):
            assert not FORBIDDEN_TERM_RE.search(text)
        assert any(v in s.rationale for v in values), s.rationale


@PBT
@given(inp=llm_inputs())
def test_property_14_is_deterministic(inp: LlmInput) -> None:
    """Property 14: the same input twice gives identical output, and the input is not changed."""
    before = inp.model_dump_json()
    first = generate_or_none(inp)
    second = generate_or_none(inp)
    assert (first is None) == (second is None)
    if first is not None and second is not None:
        assert first.model_dump() == second.model_dump()
    assert inp.model_dump_json() == before


@PBT
@given(inp=llm_inputs())
def test_property_14_blocked_features_and_citations(inp: LlmInput) -> None:
    """Property 14 (Req 11.6): no blocked feature unless asked for; cited ids come from memory.recent."""
    out = generate_or_none(inp)
    if out is None:
        return
    instruction = inp.refinement.instruction if inp.refinement else ""
    blocked = blocked_set(inp, out.target_layer) - requested_features(instruction)
    recent_ids = {d.id for d in inp.memory.recent}
    allowed = set(inp.constraints.allowed_citation_ids)
    for s in out.suggestions:
        assert not blocked & suggestion_feature_keys(s, inp.snapshot)
        assert set(s.cited_decision_ids) <= recent_ids
        assert set(s.cited_decision_ids) <= allowed


@PBT
@given(inp=llm_inputs(task="refine"))
def test_property_14_refine_keeps_base_layer_unless_another_is_named(inp: LlmInput) -> None:
    """Property 14: refine keeps the base layer unless the instruction names another layer."""
    out = generate_or_none(inp)
    if out is None:
        return
    assert inp.refinement is not None
    base = inp.refinement.base_suggestion.layer
    named = {l for l, rx in _LAYER_RX.items() if rx.search(inp.refinement.instruction)}
    if not named or base in named:
        assert out.target_layer == base
    else:
        assert out.target_layer in named
