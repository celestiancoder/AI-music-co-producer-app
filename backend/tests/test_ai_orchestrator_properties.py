"""Property 13: Orchestrator output contract holds for any provider behavior (task 25.10).

**Validates: Requirements 8.2, 9.5, 9.6, 9.8, 10.5, 11.6**

Uses MockProvider as the primary and a counting RuleBasedProvider as the fallback (no network,
the socket blocker stays on) and the Compose Postgres. Every example uses a fresh user id, so rows
are filtered by that id and `clean_db` (which truncates) is not used.
"""

from __future__ import annotations

import json
from uuid import UUID, uuid4

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai.features import extract_features, feature_keys
from app.ai.orchestrator import AiOrchestrator, _to_llm_suggestion
from app.ai.providers.base import ProviderError
from app.ai.providers.mock import MockProvider
from app.ai.providers.rule_based import RuleBasedProvider
from app.ai.validator import validate_suggestions, word_count
from app.auth.verifier import AuthUser
from app.config import Settings
from app.db.models import AiRequestLog
from app.errors import AppError
from app.schemas.ai import (
    AiRecommendRequest,
    AiRecommendResponse,
    DecisionMemorySummary,
    DrumsPattern,
    FallbackCause,
    LlmDrumSteps,
    LlmInput,
    LlmNote,
    LlmOutput,
    LlmSuggestion,
    NotesPattern,
)

MARKER = "ZQXJ"  # appears only in content that must never reach the client
LAYERS = ("drums", "bass", "chords", "melody")
FEATURE_KEYS = [
    f"{name}={value}"
    for name, values in {
        "density": ("low", "medium", "high"),
        "span": ("none", "narrow", "medium", "wide"),
        "register": ("none", "low", "mid", "high"),
        "rhythm": ("sustained", "straight", "syncopated", "four_on_floor"),
    }.items()
    for value in values
]
MUTATIONS = (
    "pitch", "velocity", "long_title", "forbidden", "wrong_layer", "outside_loop",
    "long_rationale", "bad_citation", "bad_shape",
)


# --------------------------------------------------------------------------- helpers


class CountingRuleBased(RuleBasedProvider):
    def __init__(self) -> None:
        self.calls = 0

    def generate(self, inp, *, timeout_s):  # type: ignore[override]
        self.calls += 1
        return super().generate(inp, timeout_s=timeout_s)


def careless_output(inp: LlmInput) -> LlmOutput:
    """A model that ignores blocked features. The orchestrator must still enforce them."""
    cleared = inp.model_copy(
        update={"constraints": inp.constraints.model_copy(update={"blocked_features": {}})}
    )
    return RuleBasedProvider().generate(cleared, timeout_s=1).output


def mutate(s: LlmSuggestion, kind: str, loop_steps: int) -> LlmSuggestion:
    """Make one suggestion invalid in a specific way and tag it with MARKER."""
    update: dict = {"plain_description": f"{s.plain_description} {MARKER}"}
    notes = [n.model_copy() for n in s.notes] if s.notes else None
    drums = s.drum_steps.model_copy(deep=True) if s.drum_steps else None
    if kind == "pitch":
        if notes:
            notes[0] = notes[0].model_copy(update={"pitch": 200})
        elif drums:
            drums.closed_hat = [99]
    elif kind == "velocity":
        if notes:
            notes[0] = notes[0].model_copy(update={"velocity": 0})
        elif drums:
            drums.closed_hat = [-1]
    elif kind == "outside_loop":
        if notes:
            notes[0] = notes[0].model_copy(update={"start_step": loop_steps + 3})
        elif drums:
            drums.kick = [16]
    elif kind == "long_title":
        update["title"] = "one two three four five six seven eight nine"
    elif kind == "forbidden":
        update["title"] = "Raw MIDI groove"
    elif kind == "wrong_layer":
        update["layer"] = next(x for x in LAYERS if x != s.layer)
    elif kind == "long_rationale":
        update["rationale"] = " ".join(["word"] * 61)
    elif kind == "bad_citation":
        update["cited_decision_ids"] = [uuid4()]
    elif kind == "bad_shape":
        notes = notes or [LlmNote(pitch=60, start_step=0, length_steps=1, velocity=90)]
        drums = drums or LlmDrumSteps(kick=[0], snare=[], closed_hat=[], open_hat=[])
    update["notes"], update["drum_steps"] = notes, drums
    return s.model_copy(update=update)


def variant(s: LlmSuggestion, i: int) -> LlmSuggestion:
    """A different but still valid-looking copy of `s`."""
    if s.notes:
        return s.model_copy(update={"notes": [n.model_copy(update={"velocity": 40 + i}) for n in s.notes]})
    assert s.drum_steps is not None
    drums = s.drum_steps.model_copy(deep=True)
    drums.open_hat = sorted({*drums.open_hat, i % 16})
    drums.snare = sorted({*drums.snare, (i * 3 + 1) % 16})
    return s.model_copy(update={"drum_steps": drums})


def render(behaviour: tuple, inp: LlmInput):
    """Turn one generated behaviour into what the provider does for this call."""
    tag = behaviour[0]
    if tag == "valid":
        return careless_output(inp)
    if tag == "cause":
        return behaviour[1]
    if tag == "raise":
        raise behaviour[1]
    if tag == "garbage_text":
        return json.loads("{" + MARKER + behaviour[1])  # never valid JSON: raises ValueError
    if tag == "garbage_json":
        return LlmOutput.model_validate({"unexpected": behaviour[1], "note": MARKER})  # ValidationError
    assert tag == "mutated"
    _, kinds, extra = behaviour
    out = careless_output(inp)
    loop_steps = inp.constraints.loop_steps
    items = list(out.suggestions)
    for i, kind in enumerate(kinds[: len(items)]):
        if kind is not None:
            items[i] = mutate(items[i], kind, loop_steps)
    if extra == "dup":
        items.append(items[0].model_copy(update={"plain_description": f"{items[0].plain_description} {MARKER}"}))
    elif extra in ("many4", "many11"):
        n = 4 if extra == "many4" else 11
        items = [items[0]] + [variant(items[0], i) for i in range(n - 1)]
    return out.model_copy(update={"suggestions": items})


payload_text = st.text(max_size=30).filter(lambda t: True)
behaviour_strategy = st.one_of(
    st.just(("valid",)),
    st.tuples(
        st.just("mutated"),
        st.lists(st.sampled_from((*MUTATIONS, None)), min_size=1, max_size=3),
        st.sampled_from((None, "dup", "many4", "many11")),
    ),
    st.tuples(st.just("garbage_text"), payload_text),
    st.tuples(st.just("garbage_json"), st.one_of(st.integers(), payload_text, st.lists(st.integers(), max_size=3))),
    st.tuples(st.just("cause"), st.sampled_from(list(FallbackCause))),
    st.tuples(st.just("raise"), st.sampled_from(
        [ProviderError(c, "boom") for c in FallbackCause] + [RuntimeError("crash"), ConnectionError("down")]
    )),
)
sequence_strategy = st.lists(behaviour_strategy, min_size=1, max_size=2)


@st.composite
def snapshots(draw) -> dict:
    bars = draw(st.integers(1, 8))
    present = tuple(draw(st.sets(st.sampled_from(LAYERS))))
    tracks = [
        {"type": t, "noteCount": 8, "lowestPitch": 40, "highestPitch": 70, "avgVelocity": 90, "notesPerBar": 2.0}
        for t in LAYERS if t in present
    ]
    steps = list(range(0, 16 * bars, 4)) if "drums" in present else []
    chords = draw(st.lists(st.sampled_from(["C", "F", "G", "Am", "Dm"]), min_size=bars, max_size=bars))
    return {
        "snapshotVersion": 1, "bpm": draw(st.integers(40, 240)), "key": draw(st.integers(0, 11)),
        "scale": draw(st.sampled_from(["major", "natural_minor"])), "loopBars": bars, "tracks": tracks,
        "chordsPerBar": [[c] if "chords" in present else [] for c in chords],
        "drumSteps": {"kick": steps, "snare": steps[1::2], "closed_hat": [], "open_hat": []},
        "missingLayers": [x for x in LAYERS if x not in present],
    }


blocked_strategy = st.dictionaries(
    st.sampled_from(LAYERS), st.lists(st.sampled_from(FEATURE_KEYS), max_size=8, unique=True), max_size=4
)


def wire_features(s, loop_bars: int) -> set[str]:
    return set(feature_keys(extract_features(s.pattern, loop_bars, s.layer)))


def assert_wire_suggestions_valid(res: AiRecommendResponse, snapshot_model, blocked: dict) -> None:
    """(a), (b), (d): every returned suggestion passes the validator after conversion back."""
    assert 1 <= len(res.suggestions) <= 3
    loop_ticks = snapshot_model.loop_bars * 1920
    for s in res.suggestions:
        assert s.layer == res.target_layer
        assert 1 <= word_count(s.rationale) <= 60
        assert 1 <= word_count(s.title) <= 8 and 1 <= word_count(s.plain_description) <= 20
        if isinstance(s.pattern, NotesPattern):
            assert s.pattern.notes
            for n in s.pattern.notes:
                assert 0 <= n.pitch <= 127 and 1 <= n.velocity <= 127
                assert n.start_tick >= 0 and n.duration_tick >= 1 and n.start_tick + n.duration_tick <= loop_ticks
        else:
            assert isinstance(s.pattern, DrumsPattern)
            for lane in ("kick", "snare", "closed_hat", "open_hat"):
                assert all(0 <= i < s.pattern.step_count for i in getattr(s.pattern.steps, lane))
        assert not (wire_features(s, snapshot_model.loop_bars) & set(blocked.get(s.layer, ())))  # (d)

    inp = AiOrchestrator._build_input(
        "recommend", snapshot_model,
        DecisionMemorySummary(counts_by_layer={}, feature_stats={}, blocked_features={}, recent=[]), None, None,
    )
    back = LlmOutput(
        schema_version=1, target_layer=res.target_layer, suggestions=[_to_llm_suggestion(s) for s in res.suggestions]
    )
    verdicts = validate_suggestions(back, snapshot_model, inp.constraints)
    assert [v.reasons for v in verdicts] == [() for _ in verdicts]


@pytest.fixture(scope="module")
def engine(db_engine):
    return db_engine


# --------------------------------------------------------------------------- Property 13


@settings(
    max_examples=120, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow]
)
@given(snapshot=snapshots(), sequence=sequence_strategy, blocked=blocked_strategy)
def test_property_13_orchestrator_contract_holds_for_any_provider_behaviour(engine, snapshot, sequence, blocked):
    """Property 13: the client only gets validated suggestions or a clean fallback / error."""
    request = AiRecommendRequest.model_validate({"snapshot": snapshot, "bypassCache": True})
    memory = DecisionMemorySummary(counts_by_layer={}, feature_stats={}, blocked_features=blocked, recent=[])
    user, project = AuthUser(id=uuid4(), is_anonymous=False), uuid4()
    primary = MockProvider(lambda inp: render(sequence[min(len(primary.calls), len(sequence)) - 1], inp))
    fallback = CountingRuleBased()

    with Session(engine, expire_on_commit=False) as session:
        orch = AiOrchestrator(
            session, Settings(), primary, fallback, memory_source=lambda s, o, p: memory
        )
        response: AiRecommendResponse | None = None
        error: AppError | None = None
        try:
            response = orch.recommend(user, project, request)
        except AppError as exc:
            error = exc

        session.expire_all()
        logs = list(session.scalars(select(AiRequestLog).where(AiRequestLog.owner_id == user.id)))

    # (c) call budget
    assert primary.call_count <= 2 and fallback.calls <= 1
    # (f) exactly one log row for the request
    assert len(logs) == 1
    (log,) = logs

    if error is not None:
        # (a) the only allowed failures, and a 'failed' log row
        assert (error.status_code, error.code) in {(502, "ai_unavailable"), (409, "memory_exhausted")}
        assert log.outcome == "failed"
        return

    assert response is not None
    snapshot_model = request.snapshot
    # (a), (b), (d)
    assert_wire_suggestions_valid(response, snapshot_model, blocked)
    # (e) nothing from invalid or garbage payloads reaches the client
    assert MARKER not in response.model_dump_json(by_alias=True)
    assert MARKER not in json.dumps([n.message for n in response.notices])
    # (f) the request id is the log id
    assert log.id == response.request_id and isinstance(response.request_id, UUID)
    # (g) fallback notice with a machine-readable cause
    fallback_notices = [n for n in response.notices if n.code == "fallback"]
    if response.provider == "rule_based":
        assert fallback.calls == 1 and response.model is None
        assert len(fallback_notices) == 1 and isinstance(fallback_notices[0].cause, FallbackCause)
        assert log.outcome == "fallback" and log.fallback_cause == fallback_notices[0].cause.value
        assert all(s.provider == "rule_based" for s in response.suggestions)
    else:
        assert fallback.calls == 0 and not fallback_notices and log.fallback_cause is None
        assert all(s.provider == "gemini" for s in response.suggestions)


@settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(snapshot=snapshots(), cause=st.sampled_from(list(FallbackCause)))
def test_property_13_provider_error_cause_is_reported_as_fallback_cause(engine, snapshot, cause):
    """Property 13 (g): a failing primary provider's cause is the cause on the fallback notice."""
    request = AiRecommendRequest.model_validate({"snapshot": snapshot, "bypassCache": True})
    primary, fallback = MockProvider([cause]), CountingRuleBased()
    with Session(engine, expire_on_commit=False) as session:
        res = AiOrchestrator(session, Settings(), primary, fallback).recommend(
            AuthUser(id=uuid4(), is_anonymous=False), uuid4(), request
        )
    assert res.provider == "rule_based" and fallback.calls == 1
    assert [n.cause for n in res.notices if n.code == "fallback"] == [cause]
    assert primary.call_count == (2 if cause in (FallbackCause.schema_invalid, FallbackCause.empty_candidates) else 1)


def test_property_13_strategies_reject_invalid_json_and_schema() -> None:
    """Property 13 sanity: the garbage behaviours really raise instead of returning output."""
    with pytest.raises(ValueError):
        json.loads("{" + MARKER)
    with pytest.raises(ValidationError):
        LlmOutput.model_validate({"unexpected": 1})
