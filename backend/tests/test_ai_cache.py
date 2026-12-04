"""Response_Cache (task 33.5). Req 22.4, 22.5, 9.6. Mock providers only, no network.

Property 26 (cache key) is exercised here with Hypothesis; task 33.7 may extend it.
"""

from __future__ import annotations

import datetime as dt
import logging
from uuid import uuid4

from hypothesis import given, settings
from hypothesis import strategies as st
from sqlalchemy.orm import Session

from app.ai.cache import ResponseCache, build_cache_key
from app.ai.orchestrator import AiOrchestrator
from app.ai.providers.mock import MockProvider
from app.ai.providers.rule_based import RuleBasedProvider
from app.auth.verifier import AuthUser
from app.config import Settings
from app.schemas.ai import (
    AiRecommendResponse,
    CompositionSnapshot,
    Constraints,
    DecisionMemorySummary,
    LlmInput,
    MemoryForLlm,
    Refinement,
)
from tests.test_ai_orchestrator import Harness, llm_mock, recommend_request, snapshot_dict


def make_input(bpm: int = 120, instruction: str | None = None) -> tuple[LlmInput, DecisionMemorySummary]:
    snap = CompositionSnapshot.model_validate({**snapshot_dict(), "bpm": bpm})
    memory = DecisionMemorySummary(counts_by_layer={}, feature_stats={}, blocked_features={}, recent=[])
    constraints = Constraints(
        loop_steps=64, candidate_layers=["bass", "melody", "drums", "chords"], forced_layer=None,
        blocked_features={}, allowed_citation_ids=[],
    )
    refinement = None
    if instruction is not None:
        refinement = Refinement.model_validate(
            {"instruction": instruction, "baseSuggestion": {
                "layer": "bass", "title": "t", "plainDescription": "d", "rationale": "r",
                "citedDecisionIds": [], "notes": [{"pitch": 40, "startStep": 0, "lengthSteps": 2, "velocity": 90}],
            }}
        )
    inp = LlmInput(
        schema_version=1, task="refine" if instruction else "recommend", snapshot=snap,
        memory=MemoryForLlm(counts_by_layer={}, feature_stats={}, recent=[]),
        constraints=constraints, refinement=refinement,
    )
    return inp, memory


def key_of(inp, memory, version="v1", model="gemini:m") -> str:
    return build_cache_key(inp.task, inp, memory, prompt_version=version, model=model)


# ----------------------------------------------------------------------------- key


def test_key_is_stable_and_changes_with_each_input():
    inp, mem = make_input()
    base = key_of(inp, mem)
    assert base == key_of(*make_input()) and len(base) == 64
    assert key_of(*make_input(bpm=121)) != base  # snapshot
    assert key_of(inp, mem, version="v2") != base  # prompt version
    assert key_of(inp, mem, model="gemini:other") != base  # model
    mem2 = mem.model_copy(update={"counts_by_layer": {"bass": {"accepted": 1}}})
    assert key_of(inp, mem2) != base  # memory summary
    assert key_of(*make_input(instruction="darker")) != key_of(*make_input(instruction="brighter"))  # refinement


@settings(max_examples=100, deadline=None)
@given(bpm=st.integers(60, 200), other=st.integers(60, 200), version=st.sampled_from(["v1", "v2"]))
def test_property_26_key_is_deterministic_and_input_sensitive(bpm, other, version):
    """Property 26: same inputs give the same key, different inputs give a different key."""
    a, mem = make_input(bpm=bpm)
    b, _ = make_input(bpm=other)
    assert key_of(a, mem, version) == key_of(*make_input(bpm=bpm), version)
    assert (key_of(a, mem, version) == key_of(b, mem, version)) == (bpm == other)


# ----------------------------------------------------------------------------- orchestrator wiring


def test_hit_reports_cache_hit_notice_and_skips_provider(clean_db):
    with Session(clean_db, expire_on_commit=False) as session:
        h = Harness(session, llm_mock())
        h.recommend()
        res = h.recommend()
        assert h.mock.call_count == 1
        assert [n.code for n in res.notices] == ["cache_hit"]


def test_bypass_cache_skips_lookup_and_refreshes_entry(clean_db):
    with Session(clean_db, expire_on_commit=False) as session:
        h = Harness(session, llm_mock())
        h.recommend()
        h.recommend(bypass=True)
        assert h.mock.call_count == 2
        h.recommend()  # the refreshed entry is served
        assert h.mock.call_count == 2


def test_entry_expires_after_ttl(clean_db):
    with Session(clean_db, expire_on_commit=False) as session:
        t = [dt.datetime(2030, 1, 1, tzinfo=dt.UTC)]
        mock = llm_mock()
        orch = AiOrchestrator(
            session, Settings(ai_cache_ttl_seconds=60, ai_quota_per_minute=100), mock, RuleBasedProvider(),
            clock=lambda: t[0],
        )
        user = AuthUser(uuid4(), False)
        project = uuid4()
        orch.recommend(user, project, recommend_request())
        t[0] += dt.timedelta(seconds=59)
        orch.recommend(user, project, recommend_request())
        assert mock.call_count == 1
        t[0] += dt.timedelta(seconds=2)
        orch.recommend(user, project, recommend_request())
        assert mock.call_count == 2


def test_fallback_response_is_not_cached(clean_db):
    with Session(clean_db, expire_on_commit=False) as session:
        mock = MockProvider([ValueError("bad json"), ValueError("bad json")])
        h = Harness(session, mock)
        res = h.recommend()
        assert res.provider == "rule_based"
        assert h.cache_rows() == 0


def test_key_includes_model(clean_db):
    with Session(clean_db, expire_on_commit=False) as session:
        a = Harness(session, llm_mock(model="m1"))
        a.recommend()
        b = Harness(session, llm_mock(model="m2"))
        b.recommend()
        assert b.mock.call_count == 1  # a different model does not reuse the entry
        assert a.cache_rows() == 2


def test_request_log_event_carries_version_model_latency_and_tokens(clean_db, caplog):
    with Session(clean_db, expire_on_commit=False) as session:
        h = Harness(session, llm_mock(input_tokens=5, output_tokens=7))
        with caplog.at_level(logging.INFO, logger="app.ai.orchestrator"):
            h.recommend()
        rec = next(r for r in caplog.records if getattr(r, "outcome", None) == "ok")
        assert (rec.prompt_version, rec.model) == ("v1", "mock-model")
        assert rec.llm_usage == {"input": 5, "output": 7}
        assert isinstance(rec.latency_ms, int)


def test_cache_value_round_trips(clean_db):
    with Session(clean_db, expire_on_commit=False) as session:
        h = Harness(session, llm_mock())
        res = h.recommend()
        cache = ResponseCache(session, 60)
        now = dt.datetime.now(dt.UTC)
        cache.put("k" * 64, res, now)
        got = cache.get("k" * 64, now)
        assert isinstance(got, AiRecommendResponse) and got.suggestions == res.suggestions
        assert cache.get("k" * 64, now + dt.timedelta(seconds=61)) is None
        assert cache.get("z" * 64, now) is None


def test_bypass_cache_wire_alias():
    assert recommend_request(bypass=True).bypass_cache is True

