"""Unit tests for app.ai.memory_rules.enforce (Req 11.5, 11.6, 11.7; design "Decision memory").

The rejection-avoidance property test (Correctness Property for Req 11.6) is a separate task.
"""

from __future__ import annotations

import copy
from datetime import UTC, datetime
from uuid import uuid4

from app.ai import memory_rules
from app.ai.memory_rules import BLOCKED_FEATURE, CITATION_FILTERED, enforce, requested_features
from app.schemas.ai import DecisionMemorySummary, LlmNote, PatternFeatures, LlmSuggestion, RecentDecision


def sugg(layer: str = "bass", cited: list | None = None, pitch: int = 40) -> LlmSuggestion:
    return LlmSuggestion(
        layer=layer, title="T", plain_description="D", rationale="R at 120 BPM",
        cited_decision_ids=cited or [],
        notes=[LlmNote(pitch=pitch, start_step=0, length_steps=2, velocity=90)],
    )


def memory(blocked: dict[str, list[str]] | None = None, recent_ids: list | None = None) -> DecisionMemorySummary:
    recent = [
        RecentDecision(id=i, layer="bass", outcome="rejected", features=PatternFeatures(density="low", span="none", register="none", rhythm="sustained"),
            created_at=datetime(2025, 1, 1, tzinfo=UTC))
        for i in recent_ids or []
    ]
    return DecisionMemorySummary(counts_by_layer={}, feature_stats={}, blocked_features=blocked or {}, recent=recent)


def feats(by_pitch: dict[int, set[str]]):
    """Fake feature function keyed on the first note's pitch."""
    return lambda s: by_pitch[s.notes[0].pitch]  # type: ignore[index]


HIGH = {"density=high"}


def test_blocked_suggestion_is_dropped_and_others_kept() -> None:
    a, b = sugg(pitch=40), sugg(pitch=41)
    res = enforce([a, b], memory({"bass": ["density=high"]}), None, feats({40: HIGH, 41: {"density=low"}}))
    assert res.kept == [b]
    assert res.reasons == {0: (BLOCKED_FEATURE,)}
    assert res.dropped_indices == [0]
    assert not res.memory_exhausted


def test_all_blocked_sets_memory_exhausted() -> None:
    res = enforce([sugg(pitch=40), sugg(pitch=41)], memory({"bass": ["density=high"]}), None,
                  feats({40: HIGH, 41: HIGH}))
    assert res.kept == [] and res.memory_exhausted


def test_empty_input_is_not_exhausted() -> None:
    assert not enforce([], memory({"bass": ["density=high"]}), None, feats({})).memory_exhausted


def test_refinement_overrides_only_the_requested_feature() -> None:
    mem = memory({"bass": ["density=high", "register=low"]})
    only_high, low_reg = sugg(pitch=40), sugg(pitch=41)
    fn = feats({40: HIGH, 41: {"register=low"}})
    res = enforce([only_high, low_reg], mem, "make it busier", fn)
    assert res.kept == [only_high]  # density=high asked for, register=low still blocked
    assert res.reasons == {1: (BLOCKED_FEATURE,)}


def test_ambiguous_refinement_keeps_block() -> None:
    res = enforce([sugg()], memory({"bass": ["density=high"]}), "make it nicer", feats({40: HIGH}))
    assert res.kept == [] and res.memory_exhausted


def test_other_layers_unaffected() -> None:
    res = enforce([sugg(layer="melody")], memory({"bass": ["density=high"]}), None, feats({40: HIGH}))
    assert len(res.kept) == 1 and res.reasons == {}


def test_citations_are_filtered_to_recent_ids() -> None:
    known, fake = uuid4(), uuid4()
    res = enforce([sugg(cited=[known, fake])], memory(recent_ids=[known]), None, feats({40: set()}))
    assert res.kept[0].cited_decision_ids == [known]
    assert res.reasons == {0: (CITATION_FILTERED,)}


def test_valid_citations_untouched() -> None:
    known = uuid4()
    s = sugg(cited=[known])
    res = enforce([s], memory(recent_ids=[known]), None, feats({40: set()}))
    assert res.kept == [s] and res.reasons == {}


def test_inputs_are_not_mutated() -> None:
    known, fake = uuid4(), uuid4()
    s = sugg(cited=[known, fake])
    mem = memory({"bass": ["density=high"]}, [known])
    s_before, mem_before = s.model_copy(deep=True), mem.model_copy(deep=True)
    enforce([s], mem, "busier", feats({40: HIGH}))
    assert s == s_before and mem == mem_before
    assert s.cited_decision_ids == [known, fake]


def test_enforce_is_deterministic() -> None:
    items = [sugg(pitch=40), sugg(pitch=41)]
    mem = memory({"bass": ["density=high"]})
    fn = feats({40: HIGH, 41: set()})
    assert enforce(items, mem, "x", fn) == enforce(copy.deepcopy(items), mem, "x", fn)


def test_requested_features_map_and_reexport() -> None:
    from app.ai.providers import rule_based

    assert requested_features("busier") == {"density=high"}
    assert requested_features("hello") == frozenset()
    assert rule_based.requested_features is memory_rules.requested_features
