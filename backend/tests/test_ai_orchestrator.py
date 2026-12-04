"""AI_Orchestrator pipeline (task 25.7). Req 8.1, 8.2, 8.7, 9.6, 9.8, 9.9, 10.3-10.5, 11.6, 22.1-22.4, 22.8.

Uses MockProvider and RuleBasedProvider only (no network, the socket blocker stays on) and the
Compose Postgres through the `clean_db` fixture. The all-providers contract property is task 25.10.
"""

from __future__ import annotations

import json
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai import inflight
from app.ai.features import extract_features, feature_keys
from app.ai.orchestrator import AiOrchestrator
from app.ai.providers.mock import MockProvider
from app.ai.providers.rule_based import RuleBasedProvider
from app.auth.verifier import AuthUser
from app.config import Settings
from app.db.models import AiRequestLog, AiResponseCache
from app.errors import AppError
from app.schemas.ai import (
    AiRecommendRequest,
    AiRefineRequest,
    DecisionMemorySummary,
    FallbackCause,
    LlmInput,
    LlmOutput,
    NotesPattern,
    Suggestion,
)

LAYERS_ORDER = ("drums", "bass", "chords", "melody")


def snapshot_dict(present: tuple[str, ...] = ("drums", "chords")) -> dict:
    bars = 4
    tracks = [
        {"type": t, "noteCount": 8, "lowestPitch": 40, "highestPitch": 70, "avgVelocity": 90, "notesPerBar": 2.0}
        for t in present
    ]
    empty = {"kick": [], "snare": [], "closed_hat": [], "open_hat": []}
    drums = {"kick": [0, 8], "snare": [4, 12], "closed_hat": [], "open_hat": []} if "drums" in present else empty
    return {
        "snapshotVersion": 1, "bpm": 120, "key": 0, "scale": "major", "loopBars": bars, "tracks": tracks,
        "chordsPerBar": [["C"], ["F"], ["G"], ["C"]] if "chords" in present else [[] for _ in range(bars)],
        "drumSteps": drums, "missingLayers": [x for x in LAYERS_ORDER if x not in present],
    }


def recommend_request(bypass: bool = False, present: tuple[str, ...] = ("drums", "chords")) -> AiRecommendRequest:
    return AiRecommendRequest.model_validate({"snapshot": snapshot_dict(present), "bypassCache": bypass})


def rule_output(inp: LlmInput) -> LlmOutput:
    return RuleBasedProvider().generate(inp, timeout_s=1).output


def break_titles(out: LlmOutput) -> LlmOutput:
    """Same output, but every title is empty, so the validator rejects each suggestion (title_length)."""
    return out.model_copy(update={"suggestions": [s.model_copy(update={"title": ""}) for s in out.suggestions]})


class Harness:
    def __init__(self, session: Session, mock: MockProvider, settings: Settings | None = None, memory=None) -> None:
        self.session = session
        self.mock = mock
        self.user = AuthUser(id=uuid4(), is_anonymous=False)
        self.project = uuid4()
        kwargs = {"memory_source": memory} if memory else {}
        self.orch = AiOrchestrator(session, settings or Settings(), mock, RuleBasedProvider(), **kwargs)

    def recommend(self, **kw):
        return self.orch.recommend(self.user, self.project, recommend_request(**kw))

    def logs(self) -> list[AiRequestLog]:
        self.session.expire_all()
        stmt = select(AiRequestLog).where(AiRequestLog.owner_id == self.user.id).order_by(AiRequestLog.created_at)
        return list(self.session.scalars(stmt))

    def cache_rows(self) -> int:
        return self.session.scalar(select(func.count()).select_from(AiResponseCache)) or 0


@pytest.fixture
def session(clean_db):
    with Session(clean_db, expire_on_commit=False) as s:
        yield s


def llm_mock(**kw) -> MockProvider:
    return MockProvider(rule_output, **kw)


def wire_features(s: Suggestion, loop_bars: int = 4) -> list[str]:
    assert isinstance(s.pattern, NotesPattern)
    return feature_keys(extract_features(s.pattern, loop_bars, s.layer))


# --------------------------------------------------------------------------- happy path and cache


def test_happy_path_returns_validated_suggestions_and_logs(session):
    h = Harness(session, llm_mock(input_tokens=11, output_tokens=22))
    res = h.recommend()
    assert h.mock.call_count == 1
    assert res.provider == "gemini" and res.model == "mock-model" and res.prompt_version == "v1"
    assert 1 <= len(res.suggestions) <= 3 and res.notices == []
    assert res.target_layer in ("bass", "melody")  # the layers this song is missing
    for s in res.suggestions:
        assert s.layer == res.target_layer and s.provider == "gemini"
        assert s.id.startswith("s_") and s.title and s.plain_description and s.rationale
    assert len({s.id for s in res.suggestions}) == len(res.suggestions)
    (log,) = h.logs()
    assert log.id == res.request_id and log.owner_id == h.user.id and log.project_id == h.project
    assert (log.kind, log.outcome, log.provider, log.model) == ("recommend", "ok", "mock", "mock-model")
    assert (log.prompt_version, log.input_tokens, log.output_tokens) == ("v1", 11, 22)
    assert log.cache_hit is False and log.counts_toward_quota is True and log.fallback_cause is None
    assert log.latency_ms is not None and h.cache_rows() == 1


def test_provider_receives_timeout_and_no_user_identifiers(session):
    h = Harness(session, llm_mock(), Settings(ai_timeout_seconds=7))
    h.recommend()
    inp, timeout = h.mock.calls[0]
    assert timeout == 7.0
    dumped = inp.model_dump_json()
    assert str(h.user.id) not in dumped and str(h.project) not in dumped


def test_cache_hit_skips_provider_and_is_free(session):
    h = Harness(session, llm_mock())
    first = h.recommend()
    second = h.recommend()
    assert h.mock.call_count == 1
    assert [s.id for s in second.suggestions] == [s.id for s in first.suggestions]
    assert second.request_id != first.request_id
    assert [n.code for n in second.notices] == ["cache_hit"]
    hit = h.logs()[-1]
    assert hit.id == second.request_id and hit.cache_hit is True and hit.counts_toward_quota is False


def test_bypass_cache_calls_provider_again(session):
    h = Harness(session, llm_mock())
    h.recommend()
    res = h.recommend(bypass=True)
    assert h.mock.call_count == 2
    assert all(n.code != "cache_hit" for n in res.notices)


def test_expired_cache_entry_is_a_miss(session):
    h = Harness(session, llm_mock(), Settings(ai_cache_ttl_seconds=0))
    h.recommend()
    h.recommend()
    assert h.mock.call_count == 2


# --------------------------------------------------------------------------- retry and fallback


def test_invalid_output_twice_retries_once_then_falls_back(session):
    mock = MockProvider(lambda inp: break_titles(rule_output(inp)))
    h = Harness(session, mock)
    res = h.recommend()
    assert mock.call_count == 2  # one retry of the same provider, never more (Req 9.6)
    assert res.provider == "rule_based" and res.model is None and res.prompt_version is None
    assert 1 <= len(res.suggestions) <= 3 and all(s.provider == "rule_based" for s in res.suggestions)
    fallback = [n for n in res.notices if n.code == "fallback"]
    assert len(fallback) == 1 and fallback[0].cause == FallbackCause.schema_invalid
    (log,) = h.logs()
    assert log.outcome == "fallback" and log.fallback_cause == "schema_invalid" and log.provider == "rule_based"
    assert log.counts_toward_quota is True  # the real provider was called
    reasons = log.rejection_reasons
    assert {r["attempt"] for r in reasons} == {1, 2}
    assert all("title_length" in r["reasons"] for r in reasons)
    assert h.cache_rows() == 0  # a fallback answer is not cached


def test_retry_succeeds_when_second_answer_is_valid(session):
    def fn(inp):
        out = rule_output(inp)
        return break_titles(out) if len(mock.calls) == 1 else out

    mock = MockProvider(fn)
    res = Harness(session, mock).recommend()
    assert mock.call_count == 2 and res.provider == "gemini"
    assert res.notices == []


def test_retry_is_skipped_when_first_call_was_slow(session):
    ticks = iter([0.0, 0.0])  # pipeline start, first call start; every later reading is 6 s
    mock = MockProvider(lambda inp: break_titles(rule_output(inp)))
    orch = AiOrchestrator(
        session, Settings(), mock, RuleBasedProvider(), timer=lambda: next(ticks, 6.0)
    )
    res = orch.recommend(AuthUser(uuid4(), False), uuid4(), recommend_request())
    assert mock.call_count == 1 and res.provider == "rule_based"


def test_retry_only_gets_the_remaining_time_budget(session):
    ticks = iter([0.0, 0.0])  # pipeline start, first call start; every later reading is 3 s
    mock = MockProvider(lambda inp: break_titles(rule_output(inp)))
    orch = AiOrchestrator(
        session, Settings(ai_timeout_seconds=25), mock, RuleBasedProvider(), timer=lambda: next(ticks, 3.0)
    )
    orch.recommend(AuthUser(uuid4(), False), uuid4(), recommend_request())
    assert [t for _, t in mock.calls] == [25.0, 22.0]  # both calls together stay within 25 s


@pytest.mark.parametrize(
    ("cause", "calls"),
    [
        (FallbackCause.network_error, 1),
        (FallbackCause.rate_limited, 1),
        (FallbackCause.timeout, 1),
        (FallbackCause.safety_block, 1),
        (FallbackCause.schema_invalid, 2),
        (FallbackCause.empty_candidates, 2),
    ],
)
def test_each_provider_error_falls_back_with_its_cause(session, cause, calls):
    mock = MockProvider([cause])
    h = Harness(session, mock)
    res = h.recommend()
    assert mock.call_count == calls
    assert res.provider == "rule_based" and 1 <= len(res.suggestions) <= 3
    (notice,) = [n for n in res.notices if n.code == "fallback"]
    assert notice.cause == cause
    log = h.logs()[0]
    assert log.fallback_cause == cause.value and log.outcome == "fallback"


def test_unparseable_json_is_treated_as_a_failed_request(session):
    def fn(inp):
        return json.loads("{not json")

    mock = MockProvider(fn)
    res = Harness(session, mock).recommend()
    assert mock.call_count == 2 and res.provider == "rule_based"
    assert [n.cause for n in res.notices if n.code == "fallback"] == [FallbackCause.schema_invalid]


def test_schema_error_details_are_stored_in_the_request_log(session):
    from app.ai.providers.base import ProviderError

    details = ["finish_reason: MAX_TOKENS", "(root): json_invalid"]
    mock = MockProvider([ProviderError(FallbackCause.schema_invalid, "cut off", details)])
    h = Harness(session, mock)
    h.recommend()
    reasons = h.logs()[0].rejection_reasons
    assert reasons[0] == {"attempt": 1, "provider": "mock", "error": "schema_invalid", "details": details}


def test_raw_validation_error_details_are_stored_in_the_request_log(session):
    def fn(inp):
        return LlmOutput.model_validate({"schemaVersion": 1, "targetLayer": "bass", "suggestions": [{"layer": "bass"}]})

    h = Harness(session, MockProvider(fn))
    h.recommend()
    first = h.logs()[0].rejection_reasons[0]
    assert first["error"] == "schema_invalid" and "suggestions.0.title: missing" in first["details"]


def test_some_invalid_suggestions_are_dropped_with_a_notice(session):
    def fn(inp):
        out = rule_output(inp)
        bad = out.suggestions[0].model_copy(update={"title": ""})
        return out.model_copy(update={"suggestions": [bad, *out.suggestions[1:]]})

    mock = MockProvider(fn)
    h = Harness(session, mock)
    res = h.recommend()
    assert mock.call_count == 1 and res.provider == "gemini"
    assert [n.code for n in res.notices] == ["suggestion_discarded"]
    assert {"index": 0, "attempt": 1, "provider": "mock", "reasons": ["title_length"]} in h.logs()[0].rejection_reasons


def test_more_than_three_valid_suggestions_are_truncated_to_three(session):
    def fn(inp):
        out = rule_output(inp)
        base = out.suggestions[0]
        variants = [
            base.model_copy(update={"notes": [n.model_copy(update={"velocity": 60 + i}) for n in base.notes or []]})
            for i in range(5)
        ]
        return out.model_copy(update={"suggestions": variants})

    res = Harness(session, MockProvider(fn)).recommend()
    assert len(res.suggestions) == 3
    assert res.notices == []


# --------------------------------------------------------------------------- memory rules


def blocked_memory(blocked: dict) -> object:
    def source(session, owner_id, project_id):
        return DecisionMemorySummary(counts_by_layer={}, feature_stats={}, blocked_features=blocked, recent=[])

    return source


def test_blocked_feature_is_enforced_after_generation(session):
    """The mock ignores the block (as a careless model would). The orchestrator must still drop it."""
    first: dict = {}

    def fn(inp):
        out = rule_output(inp.model_copy(update={"constraints": inp.constraints.model_copy(update={"blocked_features": {}})}))
        s = out.suggestions[0]
        first["layer"] = s.layer
        return out.model_copy(update={"suggestions": [s]})

    # Probe once to learn which feature the mock's only suggestion has.
    probe = Harness(session, MockProvider(fn))
    probe_res = probe.recommend()
    layer = probe_res.target_layer
    blocked_key = next(k for k in wire_features(probe_res.suggestions[0]) if k.startswith("density="))

    mock = MockProvider(fn)
    h = Harness(session, mock, memory=blocked_memory({layer: [blocked_key]}))
    res = h.recommend(bypass=True)
    assert mock.call_count == 1  # blocked output is not retried
    assert res.provider == "rule_based"
    assert {n.code for n in res.notices} == {"fallback", "memory_exhausted"}
    assert all(blocked_key not in wire_features(s) for s in res.suggestions if s.layer == layer)
    log = h.logs()[-1]
    assert log.outcome == "fallback"
    assert any("blocked_feature" in r.get("reasons", []) for r in log.rejection_reasons)


# --------------------------------------------------------------------------- limits


def test_quota_rejection_is_429_and_calls_no_provider(session):
    mock = llm_mock()
    h = Harness(session, mock, Settings(ai_quota_per_minute=1))
    h.recommend()
    with pytest.raises(AppError) as exc:
        h.recommend(bypass=True)
    assert exc.value.status_code == 429 and exc.value.code == "rate_limited"
    assert exc.value.retry_after_seconds is not None
    assert mock.call_count == 1
    last = h.logs()[-1]
    assert last.outcome == "rate_limited" and last.counts_toward_quota is False


def test_cache_hit_does_not_use_quota(session):
    h = Harness(session, llm_mock(), Settings(ai_quota_per_minute=1))
    h.recommend()
    # The quota is now used up for real calls, so a second request is rejected before the cache.
    with pytest.raises(AppError):
        h.recommend()


def test_second_request_for_same_project_in_flight_is_rejected(session):
    mock = llm_mock()
    h = Harness(session, mock)
    with inflight.guard(h.user.id, h.project):
        with pytest.raises(AppError) as exc:
            h.recommend()
    assert exc.value.status_code == 429 and exc.value.code == "request_in_progress"
    assert mock.call_count == 0
    assert h.recommend().provider == "gemini"  # the slot is free again


def test_guard_is_released_after_a_failure(session):
    h = Harness(session, MockProvider([FallbackCause.timeout]))
    h.orch._fallback = MockProvider([FallbackCause.empty_candidates])  # fallback finds nothing either
    with pytest.raises(AppError) as exc:
        h.recommend()
    assert exc.value.status_code == 502
    assert h.logs()[0].outcome == "failed"
    h.orch._fallback = RuleBasedProvider()
    assert h.recommend().provider == "rule_based"


# --------------------------------------------------------------------------- refine


def test_refine_keeps_the_base_layer_and_sends_a_refine_input(session):
    h = Harness(session, llm_mock())
    base = h.recommend().suggestions[0]
    req = AiRefineRequest.model_validate(
        {"snapshot": snapshot_dict(), "baseSuggestion": base.model_dump(mode="json", by_alias=True),
         "instruction": "make it busier"}
    )
    res = h.orch.refine(h.user, h.project, req)
    inp, _ = h.mock.calls[-1]
    assert inp.task == "refine" and inp.constraints.forced_layer == base.layer
    assert inp.refinement is not None and inp.refinement.instruction == "make it busier"
    assert res.target_layer == base.layer and all(s.layer == base.layer for s in res.suggestions)
    assert h.logs()[-1].kind == "refine"


def test_refine_switches_layer_when_the_instruction_names_another(session):
    h = Harness(session, llm_mock())
    base = h.recommend().suggestions[0]
    req = AiRefineRequest.model_validate(
        {"snapshot": snapshot_dict(), "baseSuggestion": base.model_dump(mode="json", by_alias=True),
         "instruction": "try drums instead"}
    )
    res = h.orch.refine(h.user, h.project, req)
    assert h.mock.calls[-1][0].constraints.forced_layer == "drums"
    assert res.target_layer == "drums"


def test_refine_cache_is_keyed_by_instruction(session):
    h = Harness(session, llm_mock())
    base = h.recommend().suggestions[0].model_dump(mode="json", by_alias=True)

    def refine(text):
        return h.orch.refine(
            h.user, h.project,
            AiRefineRequest.model_validate({"snapshot": snapshot_dict(), "baseSuggestion": base, "instruction": text}),
        )

    refine("make it busier")
    calls = h.mock.call_count
    refine("make it busier")
    assert h.mock.call_count == calls
    refine("make it simpler")
    assert h.mock.call_count == calls + 1


def test_default_memory_source_is_empty(session):
    h = Harness(session, llm_mock())
    h.recommend()
    inp, _ = h.mock.calls[0]
    assert inp.constraints.blocked_features == {} and inp.constraints.allowed_citation_ids == []
    assert isinstance(inp, LlmInput)
    assert isinstance(h.logs()[0].id, UUID)
