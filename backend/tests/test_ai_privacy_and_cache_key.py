"""Task 33.7: cache key property, LLM input privacy, and the real-request guard.

Property 26 (cache key identifies the request inputs), Req 22.4, 17.1, 17.2, 22.7, 18.11.
Only a fake SDK client and the mock/rule-based providers are used. The pytest socket blocker stays on.
"""

from __future__ import annotations

import json
import socket
from types import SimpleNamespace
from uuid import uuid4

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from pytest_socket import SocketBlockedError, SocketConnectBlockedError
from sqlalchemy.orm import Session

from app.ai.cache import build_cache_key
from app.ai.orchestrator import AiOrchestrator
from app.ai.prompts import make_renderer
from app.ai.providers.base import ProviderError
from app.ai.providers.gemini import GeminiProvider
from app.ai.providers.mock import MockProvider
from app.ai.providers.rule_based import RuleBasedProvider
from app.auth.verifier import AuthUser
from app.config import Settings
from app.schemas.ai import (
    AiRefineRequest,
    CompositionSnapshot,
    Constraints,
    DecisionMemorySummary,
    FallbackCause,
    LlmInput,
    MemoryForLlm,
    Refinement,
)
from tests.test_ai_orchestrator import recommend_request, rule_output, snapshot_dict

LAYER_SETS = [("drums",), ("drums", "chords"), ("drums", "bass", "chords")]


# ----------------------------------------------------------------------------- Property 26


def build(spec: tuple) -> tuple[LlmInput, DecisionMemorySummary, str, str]:
    bpm, key, present, bass_accepted, instruction, version, model = spec
    snap = CompositionSnapshot.model_validate({**snapshot_dict(present), "bpm": bpm, "key": key})
    counts = {"bass": {"accepted": bass_accepted}} if bass_accepted is not None else {}
    memory = DecisionMemorySummary(counts_by_layer=counts, feature_stats={}, blocked_features={}, recent=[])
    refinement = None
    if instruction is not None:
        refinement = Refinement.model_validate({
            "instruction": instruction,
            "baseSuggestion": {
                "layer": "bass", "title": "t", "plainDescription": "d", "rationale": "r",
                "citedDecisionIds": [], "notes": [{"pitch": 40, "startStep": 0, "lengthSteps": 2, "velocity": 90}],
            },
        })
    inp = LlmInput(
        schema_version=1, task="refine" if instruction is not None else "recommend", snapshot=snap,
        memory=MemoryForLlm(counts_by_layer=counts, feature_stats={}, recent=[]),
        constraints=Constraints(
            loop_steps=64, candidate_layers=["bass", "melody", "drums", "chords"], forced_layer=None,
            blocked_features={}, allowed_citation_ids=[],
        ),
        refinement=refinement,
    )
    return inp, memory, version, model


def key_for(spec: tuple) -> str:
    inp, memory, version, model = build(spec)
    return build_cache_key(inp.task, inp, memory, prompt_version=version, model=model)


specs = st.tuples(
    st.integers(60, 200),  # bpm
    st.integers(0, 11),  # key
    st.sampled_from(LAYER_SETS),  # layers present in the snapshot
    st.one_of(st.none(), st.integers(1, 3)),  # memory summary
    st.one_of(st.none(), st.text(st.characters(min_codepoint=32, max_codepoint=0x2FF), min_size=1, max_size=40)),
    st.sampled_from(["v1", "v2", "v3"]),  # prompt version
    st.sampled_from(["gemini:a", "gemini:b", None]),  # model
)
FIELDS = ["bpm", "key", "layers", "memory", "refinement", "prompt_version", "model"]


@settings(max_examples=150, deadline=None)
@given(a=specs, b=specs)
def test_property_26_key_equal_iff_all_inputs_equal(a, b):
    """Property 26: the key is equal if and only if snapshot, memory, refinement text, version and model are equal."""
    assert (key_for(a) == key_for(b)) == (a == b)
    assert key_for(a) == key_for(a)  # deterministic


@settings(max_examples=100, deadline=None)
@given(a=specs, field=st.sampled_from(range(len(FIELDS))), other=specs)
def test_property_26_changing_one_component_changes_the_key(a, field, other):
    """Property 26: replacing exactly one component with a different value always gives a different key."""
    if a[field] == other[field]:
        return
    changed = a[:field] + (other[field],) + a[field + 1 :]
    assert key_for(changed) != key_for(a), FIELDS[field]


@settings(max_examples=100, deadline=None)
@given(a=specs)
def test_property_26_key_is_independent_of_user_and_project(a):
    """Property 26: the key function takes no user or project id, and no id appears in what it hashes."""
    inp, memory, version, model = build(a)
    k1 = build_cache_key(inp.task, inp, memory, prompt_version=version, model=model)
    # Build the same inputs again; nothing user-specific can differ, so the key is the same.
    inp2, memory2, _, _ = build(a)
    assert k1 == build_cache_key(inp2.task, inp2, memory2, prompt_version=version, model=model)
    assert len(k1) == 64


def test_property_26_two_users_and_projects_share_one_key(clean_db):
    """Property 26: the same request from another user and project is a cache hit (no provider call)."""
    mock = MockProvider(rule_output)
    with Session(clean_db, expire_on_commit=False) as session:
        for _ in range(2):
            orch = AiOrchestrator(session, Settings(), mock, RuleBasedProvider())
            orch.recommend(AuthUser(uuid4(), False), uuid4(), recommend_request())
    assert mock.call_count == 1

# ----------------------------------------------------------------------------- LLM input privacy


USER_ID = uuid4()
PROJECT_ID = uuid4()
EMAIL = "zelda.secretuser@example.com"
PROJECT_NAME = "Midnight-Zebra-Opus"
INSTRUCTION = "make it QXZ-moodier"


class CapturingClient:
    """Fake google-genai client. Records every request and answers with a rule-based output."""

    def __init__(self) -> None:
        self.calls: list[dict] = []
        self.last_input: LlmInput | None = None
        self.models = self

    def generate_content(self, **kw):
        self.calls.append(kw)
        assert self.last_input is not None
        out = rule_output(self.last_input).model_dump_json(by_alias=True)
        part = SimpleNamespace(text=out, thought=False)
        cand = SimpleNamespace(finish_reason=SimpleNamespace(name="STOP"), content=SimpleNamespace(parts=[part]))
        usage = SimpleNamespace(prompt_token_count=1, candidates_token_count=2)
        return SimpleNamespace(candidates=[cand], prompt_feedback=None, usage_metadata=usage)


def gemini_with_capture(client: CapturingClient) -> GeminiProvider:
    inner = make_renderer("v1")

    def render(inp: LlmInput):
        client.last_input = inp
        return inner(inp)

    return GeminiProvider(api_key="test-key", model="gemini-test", render=render, client=client)


def everything_sent(call: dict) -> str:
    cfg = call["config"]
    return "\n".join([str(call["contents"]), str(cfg.system_instruction), str(call["model"])])


def test_llm_request_has_no_user_or_project_identifiers(clean_db):
    """Req 17.1, 22.7: the request sent to Gemini holds only the snapshot, memory summary and constraints."""
    client = CapturingClient()
    with Session(clean_db, expire_on_commit=False) as session:
        orch = AiOrchestrator(session, Settings(), gemini_with_capture(client), RuleBasedProvider())
        res = orch.recommend(AuthUser(USER_ID, False), PROJECT_ID, recommend_request())
    assert res.provider == "gemini" and len(client.calls) == 1
    sent = everything_sent(client.calls[0])
    for secret in (str(USER_ID), str(PROJECT_ID), EMAIL, PROJECT_NAME, USER_ID.hex, PROJECT_ID.hex):
        assert secret not in sent
    data = json.loads(client.last_input.model_dump_json(by_alias=True))
    assert set(data) == {"schemaVersion", "task", "snapshot", "memory", "constraints", "refinement"}
    assert data["refinement"] is None


def test_refinement_text_appears_only_inside_the_input_data(clean_db):
    """Req 17.2, 18.11: user text goes into the input JSON only, never into the system instruction."""
    client = CapturingClient()
    with Session(clean_db, expire_on_commit=False) as session:
        orch = AiOrchestrator(session, Settings(), gemini_with_capture(client), RuleBasedProvider())
        first = orch.recommend(AuthUser(USER_ID, False), PROJECT_ID, recommend_request())
        req = AiRefineRequest.model_validate({
            "snapshot": snapshot_dict(),
            "baseSuggestion": first.suggestions[0].model_dump(mode="json", by_alias=True),
            "instruction": INSTRUCTION,
        })
        orch.refine(AuthUser(USER_ID, False), PROJECT_ID, req)
    call = client.calls[-1]
    assert INSTRUCTION not in str(call["config"].system_instruction)
    assert str(call["contents"]).count(INSTRUCTION) == 1
    data = json.loads(client.last_input.model_dump_json(by_alias=True))
    assert data["refinement"]["instruction"] == INSTRUCTION
    sent = everything_sent(call)
    for secret in (str(USER_ID), str(PROJECT_ID), EMAIL, PROJECT_NAME):
        assert secret not in sent


# ----------------------------------------------------------------------------- real-request guard


def test_socket_blocker_stops_a_raw_connection_to_the_gemini_host():
    """Req 22.7: a real network connection from a test fails, the blocker is on."""
    with pytest.raises((SocketBlockedError, SocketConnectBlockedError)):
        socket.create_connection(("generativelanguage.googleapis.com", 443), timeout=1)


def test_real_genai_client_call_is_blocked_and_mapped_to_a_fallback_cause():
    """The real SDK client with a fake key cannot reach Gemini. The provider reports network_error (or timeout)."""
    provider = GeminiProvider(api_key="test-key", model="gemini-test", render=make_renderer("v1"))
    inp = LlmInput(
        schema_version=1, task="recommend",
        snapshot=CompositionSnapshot.model_validate(snapshot_dict()),
        memory=MemoryForLlm(counts_by_layer={}, feature_stats={}, recent=[]),
        constraints=Constraints(
            loop_steps=64, candidate_layers=["bass", "melody"], forced_layer=None, blocked_features={},
            allowed_citation_ids=[],
        ),
    )
    with pytest.raises(ProviderError) as ei:
        provider.generate(inp, timeout_s=2)
    assert ei.value.cause in (FallbackCause.network_error, FallbackCause.timeout)
    assert "test-key" not in str(ei.value)
