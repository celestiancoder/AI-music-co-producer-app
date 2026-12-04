"""Property 16: Repeated rejection lowers the rule-based score (task 31.6).

**Validates: Requirements 11.5**

Pure Python: no database and no network (the pytest socket blocker stays on, no Gemini call).

What is measured. A candidate's score lives inside the Rule_Based_Provider (base fit + decision memory
+ refine bonus). `ScoreSpy` reads it from the real scoring path: `_to_suggestion` is handed the whole
scored pool, so the spy records every candidate's score, base fit and feature keys and otherwise behaves
exactly like the provider.

Blocking. A feature rejected twice is also blocked (Req 11.6) and removed before anything is returned,
so with blocking on, the score of such a pattern is never observable. design.md ("Rule-based provider
scoring") says the score matters "when blocking is relaxed in tests of Req 11.5", so the score checks
switch `blocked_for_layer` off. The refined-is-neutral output check and the determinism check run the
provider unpatched.

"Otherwise identical inputs": each comparison changes one count, feature_stats[layer][feature][outcome],
and keeps the snapshot, task, refinement, constraints and every other count the same.
"""
from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import Any
from unittest.mock import patch

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from app.ai.providers import rule_based
from app.ai.providers.base import ProviderError
from app.ai.providers.rule_based import RuleBasedProvider
from app.schemas.ai import FallbackCause, LlmInput, LlmOutput
from tests.test_rule_based_provider_properties import LAYERS, OUTCOMES, llm_inputs

PBT = settings(max_examples=100, deadline=None,
               suppress_health_check=[HealthCheck.too_slow, HealthCheck.data_too_large])
REPEATED = 2  # Req 11.5: "rejected at least 2 times"


# --------------------------------------------------------------------------- helpers


@dataclass(frozen=True)
class Scored:
    score: float
    base_fit: float
    keys: frozenset[str]


class ScoreSpy(RuleBasedProvider):
    """The real provider, plus a record of every scored candidate of the layer it built."""

    def __init__(self) -> None:
        self.pool: dict[str, Scored] = {}

    def _to_suggestion(self, inp: LlmInput, layer: str, chosen: Any, pool: list[Any]) -> Any:
        self.pool = {c.spec_id: Scored(c.score, c.base_fit, frozenset(c.keys)) for c in pool}
        return super()._to_suggestion(inp, layer, chosen, pool)


def output_of(provider: RuleBasedProvider, inp: LlmInput) -> LlmOutput | None:
    """Output, or None when the decision memory leaves nothing (the documented empty_candidates error)."""
    try:
        return provider.generate(inp, timeout_s=1.0).output
    except ProviderError as err:
        assert err.cause == FallbackCause.empty_candidates
        return None


def scores(inp: LlmInput) -> dict[str, Scored]:
    """Every candidate's score for the forced layer, with blocking relaxed (design.md, Req 11.5)."""
    spy = ScoreSpy()
    with patch.object(rule_based, "blocked_for_layer", lambda _inp, _layer: set()):
        output_of(spy, inp)  # the scores are recorded before the final validator pass
    assert spy.pool, "the provider scored no candidates"
    return spy.pool


def forced(inp: LlmInput, layer: str) -> LlmInput:
    """The same input with the target layer fixed, so both sides of a comparison score the same layer."""
    return inp.model_copy(update={"constraints": inp.constraints.model_copy(update={"forced_layer": layer})})


def with_count(
    inp: LlmInput, layer: str, feature: str, outcome: str, *, add: int = 0, set_to: int | None = None
) -> LlmInput:
    """The same input with one decision-memory count changed: feature_stats[layer][feature][outcome]."""
    stats = copy.deepcopy(inp.memory.feature_stats)
    outcomes = stats.setdefault(layer, {}).setdefault(feature, {})  # type: ignore[call-overload]
    value = outcomes.get(outcome, 0) + add if set_to is None else set_to
    if value:
        outcomes[outcome] = value
    else:
        outcomes.pop(outcome, None)
    return inp.model_copy(update={"memory": inp.memory.model_copy(update={"feature_stats": stats})})


def rejected_count(inp: LlmInput, layer: str, feature: str) -> int:
    return inp.memory.feature_stats.get(layer, {}).get(feature, {}).get("rejected", 0)  # type: ignore[call-overload]


def draw_feature(data: st.DataObject, pool: dict[str, Scored]) -> str:
    """A feature that at least one candidate of the layer has, so the comparison is never trivial."""
    keys = sorted(set().union(*(s.keys for s in pool.values())))
    return data.draw(st.sampled_from(keys), label="feature")


def assert_same_candidates(before: dict[str, Scored], after: dict[str, Scored]) -> None:
    """Memory changes only the memory part of the score: same patterns, same base fit, same features."""
    assert before.keys() == after.keys()
    for spec, s in before.items():
        assert (after[spec].base_fit, after[spec].keys) == (s.base_fit, s.keys), spec


# --------------------------------------------------------------------------- properties


@PBT
@given(inp=llm_inputs(), layer=st.sampled_from(LAYERS), rejections=st.integers(REPEATED, 6), data=st.data())
def test_property_16_rejected_twice_scores_lower_than_zero_rejections(
    inp: LlmInput, layer: str, rejections: int, data: st.DataObject
) -> None:
    """Property 16: a feature rejected >= 2 times for a layer gives every pattern with it a lower score than
    zero rejections, for an otherwise identical snapshot and memory. Patterns without it keep their score."""
    inp = forced(inp, layer)
    feature = draw_feature(data, scores(inp))
    zero = scores(with_count(inp, layer, feature, "rejected", set_to=0))
    many = scores(with_count(inp, layer, feature, "rejected", set_to=rejections))
    assert_same_candidates(zero, many)
    assert any(feature in s.keys for s in zero.values())
    for spec, s in zero.items():
        if feature in s.keys:
            assert many[spec].score < s.score, (spec, feature, rejections)
        else:
            assert many[spec].score == s.score, spec


@PBT
@given(inp=llm_inputs(), layer=st.sampled_from(LAYERS), data=st.data())
def test_property_16_one_more_rejection_never_raises_the_score(
    inp: LlmInput, layer: str, data: st.DataObject
) -> None:
    """Property 16: one more rejection of a feature never raises the score of a pattern with that feature,
    and lowers it while the count is below 2 (design: -2.0 at the first rejection, a further -5.0 at the
    second). Patterns without the feature keep their score."""
    inp = forced(inp, layer)
    before = scores(inp)
    feature = draw_feature(data, before)
    prior = rejected_count(inp, layer, feature)
    after = scores(with_count(inp, layer, feature, "rejected", add=1))
    assert_same_candidates(before, after)
    for spec, s in before.items():
        if feature in s.keys:
            assert after[spec].score <= s.score, (spec, feature, prior)
            if prior < REPEATED:
                assert after[spec].score < s.score, (spec, feature, prior)
        else:
            assert after[spec].score == s.score, spec


@PBT
@given(inp=llm_inputs(), layer=st.sampled_from(LAYERS), outcome=st.sampled_from(["accepted", "modified"]),
       data=st.data())
def test_property_16_accepted_outcomes_never_lower_the_score(
    inp: LlmInput, layer: str, outcome: str, data: st.DataObject
) -> None:
    """Property 16 counterpart: one more accepted decision (or modified, which counts as acceptance) never
    lowers the score of a pattern with that feature. Patterns without the feature keep their score."""
    inp = forced(inp, layer)
    before = scores(inp)
    feature = draw_feature(data, before)
    after = scores(with_count(inp, layer, feature, outcome, add=1))
    assert_same_candidates(before, after)
    for spec, s in before.items():
        if feature in s.keys:
            assert after[spec].score >= s.score, (spec, feature, outcome)
        else:
            assert after[spec].score == s.score, spec


@PBT
@given(inp=llm_inputs(), layer=st.sampled_from(LAYERS), times=st.integers(1, 3), data=st.data())
def test_property_16_refined_is_neutral(inp: LlmInput, layer: str, times: int, data: st.DataObject) -> None:
    """Property 16 counterpart (design: "`refined` is neutral"): refined decisions change no score, and with
    blocking on they change nothing in the output either."""
    inp = forced(inp, layer)
    before = scores(inp)
    feature = draw_feature(data, before)
    variant = with_count(inp, layer, feature, "refined", add=times)
    assert scores(variant) == before
    assert output_of(RuleBasedProvider(), variant) == output_of(RuleBasedProvider(), inp)


@PBT
@given(inp=llm_inputs(), layer=st.sampled_from(LAYERS), outcome=st.sampled_from(OUTCOMES), data=st.data())
def test_property_16_scoring_is_deterministic(
    inp: LlmInput, layer: str, outcome: str, data: st.DataObject
) -> None:
    """Property 16 precondition: the same input gives the same scores and the same output on fresh providers,
    the input is not changed, and the tie-break seed ignores decision memory, so a memory change can move
    a pattern only through its score."""
    inp = forced(inp, layer)
    before_json = inp.model_dump_json()
    first, second = ScoreSpy(), ScoreSpy()
    assert output_of(first, inp) == output_of(second, inp)
    assert first.pool == second.pool
    relaxed = scores(inp)
    assert scores(inp) == relaxed
    assert inp.model_dump_json() == before_json

    variant = with_count(inp, layer, draw_feature(data, relaxed), outcome, add=1)
    instruction = inp.refinement.instruction if inp.refinement else ""
    assert RuleBasedProvider._seed(variant, layer, instruction) == RuleBasedProvider._seed(inp, layer, instruction)
