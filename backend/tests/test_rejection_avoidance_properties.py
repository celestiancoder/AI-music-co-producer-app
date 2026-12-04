"""Property 15: Rejection avoidance is enforced after generation (task 31.5).

**Validates: Requirements 11.5, 11.6**

(a) pure level: `summarize` blocks exactly the (layer, feature) pairs rejected at least twice and
    `enforce` never keeps a suggestion that has a blocked feature, unless the refinement text asks for it.
(b) orchestrator level: a primary MockProvider that ignores the constraints, plus the rule-based fallback.
    Needs the Compose Postgres. Every example uses a fresh user id and filters rows by it, so `clean_db`
    (which truncates) is not used.
(c) the Rule_Based_Provider scores a feature rejected twice lower than the same feature with no rejections.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai.features import extract_features, feature_keys
from app.ai.memory import summarize
from app.ai.memory_rules import enforce, requested_features
from app.ai.orchestrator import AiOrchestrator
from app.ai.providers.base import ProviderError
from app.ai.providers.mock import MockProvider
from app.ai.providers.rule_based import (
    REJECTED_PENALTY,
    REPEATED_REJECTION_PENALTY,
    RuleBasedProvider,
    _features_of,
    memory_adjustment,
)
from app.auth.verifier import AuthUser
from app.config import Settings
from app.db.models import AiRequestLog
from app.errors import AppError
from app.schemas.ai import (
    AiRecommendRequest,
    DecisionMemorySummary,
    LlmDrumSteps,
    LlmInput,
    LlmNote,
    LlmOutput,
    LlmSuggestion,
)
from app.schemas.decision import DecisionRecordOut
from tests.test_ai_orchestrator_properties import (
    FEATURE_KEYS,
    LAYERS,
    CountingRuleBased,
    snapshots,
    wire_features,
)
from tests.test_rule_based_provider import make_input, snapshot_dict

OUTCOMES = ("accepted", "rejected", "refined", "modified")
DENSITY, SPAN = ("low", "medium", "high"), ("none", "narrow", "medium", "wide")
REGISTER, RHYTHM = ("none", "low", "mid", "high"), ("sustained", "straight", "syncopated", "four_on_floor")
INSTRUCTIONS = ("", "make it busier", "less busy", "higher please", "go lower", "add something nice", "simpler")


# --------------------------------------------------------------------------- strategies


def _keys(f: dict) -> list[str]:
    return [f"density={f['density']}", f"span={f['span']}", f"register={f['register']}", f"rhythm={f['rhythm']}"]


@st.composite
def records(draw) -> list[DecisionRecordOut]:
    """Decision records, newest first. Small feature pools make repeated rejections likely."""
    out = []
    for _ in range(draw(st.integers(0, 14))):
        features = {
            "density": draw(st.sampled_from(DENSITY[::2])),
            "span": draw(st.sampled_from(SPAN[:2])),
            "register": draw(st.sampled_from(REGISTER[:3])),
            "rhythm": draw(st.sampled_from(RHYTHM)),
        }
        out.append(DecisionRecordOut.model_validate({
            "id": uuid4(), "project_id": uuid4(), "suggestion_id": "s", "layer": draw(st.sampled_from(LAYERS)),
            "outcome": draw(st.sampled_from(("rejected", "rejected", *OUTCOMES))), "provider": "rule_based",
            "features": features, "created_at": datetime(2025, 1, 1, tzinfo=UTC),
        }))
    return out


def expected_blocked(recs: list[DecisionRecordOut]) -> dict[str, list[str]]:
    """Independent count: (layer, feature) pairs with at least 2 'rejected' records."""
    counts: dict[tuple[str, str], int] = {}
    for r in recs:
        if r.outcome == "rejected":
            for k in feature_keys(r.features):
                counts[(r.layer, k)] = counts.get((r.layer, k), 0) + 1
    result: dict[str, list[str]] = {}
    for (layer, key), n in sorted(counts.items()):
        if n >= 2:
            result.setdefault(layer, []).append(key)
    return result


def stub_suggestion(layer: str, i: int) -> LlmSuggestion:
    """A minimal suggestion. `enforce` only looks at layer, citations and the features function."""
    shape = (
        {"drum_steps": LlmDrumSteps(kick=[0], snare=[], closed_hat=[], open_hat=[])}
        if layer == "drums"
        else {"notes": [LlmNote(pitch=60, start_step=0, length_steps=1, velocity=90)]}
    )
    return LlmSuggestion(
        layer=layer, title=f"s{i}", plain_description="A simple idea.", rationale="Because it fits.",
        cited_decision_ids=[], **shape,
    )


# --------------------------------------------------------------------------- (a) pure level


@settings(max_examples=200, deadline=None)
@given(recs=records())
def test_property_15_summarize_blocks_exactly_the_pairs_rejected_twice(recs):
    """Property 15 (a): blocked_features is exactly the (layer, feature) pairs with >= 2 rejections."""
    assert summarize(recs).blocked_features == expected_blocked(recs)


@settings(max_examples=200, deadline=None)
@given(
    recs=records(),
    layers=st.lists(st.sampled_from(LAYERS), min_size=1, max_size=6),
    feats=st.data(),
    text=st.sampled_from(INSTRUCTIONS) | st.text(max_size=30),
)
def test_property_15_enforce_never_keeps_a_blocked_feature_unless_requested(recs, layers, feats, text):
    """Property 15 (a): enforce drops blocked features except the ones the refinement text asks for."""
    memory = summarize(recs)
    # Half of the time bias the candidates towards blocked features so the rule is really exercised.
    pool = FEATURE_KEYS + [k for ks in memory.blocked_features.values() for k in ks] * 3
    suggestions = [stub_suggestion(layer, i) for i, layer in enumerate(layers)]
    by_title = {s.title: set(feats.draw(st.lists(st.sampled_from(pool), max_size=3))) for s in suggestions}

    result = enforce(suggestions, memory, text, lambda s: by_title[s.title])

    asked = requested_features(text)
    for s in result.kept:
        blocked = set(memory.blocked_features.get(s.layer, ())) - asked
        assert not by_title[s.title] & blocked
    # Nothing is dropped without a reason: a dropped suggestion really had a blocked feature.
    kept_titles = {s.title for s in result.kept}
    for s in suggestions:
        if s.title not in kept_titles:
            assert by_title[s.title] & (set(memory.blocked_features.get(s.layer, ())) - asked)
    assert result.memory_exhausted == (not result.kept)


@pytest.mark.parametrize(
    "text,feature", [("make it busier", "density=high"), ("simpler", "density=low"),
                     ("higher", "register=high"), ("lower", "register=low")],
)
def test_property_15_explicit_request_overrides_only_the_requested_feature(text, feature):
    """Property 15 (a) example: the override frees one feature, every other blocked feature stays blocked."""
    memory = DecisionMemorySummary(
        counts_by_layer={}, feature_stats={}, blocked_features={"bass": [feature, "span=wide"]}, recent=[]
    )
    free, still_blocked = stub_suggestion("bass", 0), stub_suggestion("bass", 1)
    feats = {"s0": {feature}, "s1": {feature, "span=wide"}}
    res = enforce([free, still_blocked], memory, text, lambda s: feats[s.title])
    assert [s.title for s in res.kept] == ["s0"]
    assert enforce([free], memory, None, lambda s: feats[s.title]).memory_exhausted


# --------------------------------------------------------------------------- (b) orchestrator level


def careless_primary(inp: LlmInput) -> LlmOutput:
    """A model that ignores the constraints and the memory: it may return blocked features."""
    cleared = inp.model_copy(update={
        "constraints": inp.constraints.model_copy(update={"blocked_features": {}}),
        "memory": inp.memory.model_copy(update={"feature_stats": {}}),
    })
    try:
        return RuleBasedProvider().generate(cleared, timeout_s=1).output
    except ProviderError as exc:  # nothing to offer even without rules
        raise exc


@pytest.fixture(scope="module")
def engine(db_engine):
    return db_engine


@settings(
    max_examples=120, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow]
)
@given(snapshot=snapshots(), recs=records())
def test_property_15_orchestrator_output_avoids_blocked_features_or_is_memory_exhausted(engine, snapshot, recs):
    """Property 15 (b): whatever the model returns, blocked features never reach the client."""
    memory = summarize(recs)
    request = AiRecommendRequest.model_validate({"snapshot": snapshot, "bypassCache": True})
    user, project = AuthUser(id=uuid4(), is_anonymous=False), uuid4()
    primary, fallback = MockProvider(careless_primary), CountingRuleBased()

    with Session(engine, expire_on_commit=False) as session:
        orch = AiOrchestrator(session, Settings(), primary, fallback, memory_source=lambda s, o, p: memory)
        try:
            response = orch.recommend(user, project, request)
        except AppError as exc:
            assert (exc.status_code, exc.code) == (409, "memory_exhausted")
            assert any(memory.blocked_features.values())
            session.expire_all()
            (log,) = session.scalars(select(AiRequestLog).where(AiRequestLog.owner_id == user.id))
            assert log.outcome == "failed"
            return

    blocked = memory.blocked_features
    assert 1 <= len(response.suggestions) <= 3
    for s in response.suggestions:
        recomputed = set(feature_keys(extract_features(s.pattern, request.snapshot.loop_bars, s.layer)))
        assert recomputed == wire_features(s, request.snapshot.loop_bars)
        assert not recomputed & set(blocked.get(s.layer, ()))


# --------------------------------------------------------------------------- (c) rule-based scoring


@settings(max_examples=200, deadline=None)
@given(
    keys=st.lists(st.sampled_from(FEATURE_KEYS), min_size=1, max_size=4, unique=True),
    rejected=st.integers(2, 6),
    pick=st.integers(0, 3),
)
def test_property_15_rejected_twice_lowers_the_score_of_that_feature(keys, rejected, pick):
    """Property 15 (c), Req 11.5: a feature rejected >= 2 times scores lower than with no rejections."""
    feature = keys[pick % len(keys)]
    stats = {feature: {"rejected": rejected}}
    delta = memory_adjustment(keys, stats) - memory_adjustment(keys, {})
    assert delta == pytest.approx(REJECTED_PENALTY + REPEATED_REJECTION_PENALTY)
    assert delta < 0
    others = [k for k in keys if k != feature]
    assert memory_adjustment(others, stats) == memory_adjustment(others, {})


@settings(max_examples=100, deadline=None)
@given(
    present=st.sets(st.sampled_from(LAYERS), max_size=3),
    layer=st.sampled_from(LAYERS),
    pick=st.integers(0, 3),
    rejected=st.integers(2, 4),
    bpm=st.integers(60, 180),
)
def test_property_15_rule_based_output_drops_a_feature_rejected_twice(present, layer, pick, rejected, bpm):
    """Property 15 (c): with identical inputs, the rejected feature leaves the output (refinement-free)."""
    snap = snapshot_dict(bpm=bpm, present=tuple(sorted(present)))
    provider = RuleBasedProvider()
    base_in = make_input(snap, forced_layer=layer, candidate_layers=list(LAYERS))
    baseline = provider.generate(base_in).output
    top = baseline.suggestions[0]
    loop_bars = snap["loopBars"]
    top_keys = _keys_of_llm(top, loop_bars)
    feature = top_keys[pick % len(top_keys)]

    stats = {layer: {feature: {"rejected": rejected}}}
    memory_in = make_input(snap, forced_layer=layer, candidate_layers=list(LAYERS), stats=stats)
    try:
        after = provider.generate(memory_in).output
    except ProviderError:
        return  # every candidate had the feature: nothing left, which is also avoidance
    for s in after.suggestions:
        assert feature not in _keys_of_llm(s, loop_bars)
    # Same input without the rejections is unchanged (the comparison is fair).
    assert provider.generate(base_in).output == baseline


def _keys_of_llm(s: LlmSuggestion, loop_bars: int) -> list[str]:
    keys, _ = _features_of(s.layer, s.notes, s.drum_steps, loop_bars)
    return keys
