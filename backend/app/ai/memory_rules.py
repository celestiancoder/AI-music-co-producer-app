"""Decision memory enforcement (Req 11.5, 11.6, 11.7; design.md "Decision memory architecture").

Pure and I/O free. It never mutates its inputs.

Prompts are not guarantees, so after the model answers, `enforce` applies the memory rules in code:

* A suggestion whose own features (computed here, never the model's claim) include a feature that
  the user rejected at least twice for that layer is dropped (Req 11.6).
* If the refinement text explicitly asks for a feature (for example "busier" asks for
  `density=high`), that one feature is allowed for this call only (explicit request override).
  Other blocked features stay blocked, and other layers are not affected.
* `citedDecisionIds` is cut down to ids of decisions that are in the memory summary's `recent`
  list (Req 11.7). Ids the model made up are removed. The validator already rejects unknown
  ids, so for validated input this is a safety net.
* If every candidate was removed because of memory, `memory_exhausted` is True so the caller can
  tell the user instead of silently breaking the rule.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from app.schemas.ai import DecisionMemorySummary, LlmSuggestion

BLOCKED_FEATURE = "blocked_feature"
CITATION_FILTERED = "citation_filtered"

# Checked in this order, so "less busy" counts as sparser.
_ADJUST_WORDS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("sparser", re.compile(r"\b(sparser|sparse|simpler|simple|less|fewer|minimal|emptier|calmer)\b", re.I)),
    ("busier", re.compile(r"\b(busier|busy|more|denser|fuller|livelier)\b", re.I)),
    ("higher", re.compile(r"\b(higher|brighter)\b", re.I)),
    ("lower", re.compile(r"\b(lower|deeper)\b", re.I)),
)
# Features the user explicitly asks for with these words (design.md: explicit request override).
_ADJUST_FEATURES: dict[str, frozenset[str]] = {
    "busier": frozenset({"density=high"}),
    "sparser": frozenset({"density=low"}),
    "higher": frozenset({"register=high"}),
    "lower": frozenset({"register=low"}),
}


def adjustment_from_instruction(text: str) -> str | None:
    """'busier', 'sparser', 'higher', 'lower' or None."""
    for name, rx in _ADJUST_WORDS:
        if rx.search(text):
            return name
    return None


def requested_features(text: str) -> frozenset[str]:
    """Feature keys the refinement text explicitly asks for. They are allowed even when blocked."""
    adjust = adjustment_from_instruction(text)
    return _ADJUST_FEATURES.get(adjust, frozenset()) if adjust else frozenset()


def effective_blocked(memory: DecisionMemorySummary, refinement_text: str | None) -> dict[str, set[str]]:
    """Blocked features per layer, minus the features the refinement text explicitly asks for."""
    asked = requested_features(refinement_text) if refinement_text else frozenset()
    return {layer: set(keys) - asked for layer, keys in memory.blocked_features.items()}


@dataclass(frozen=True)
class EnforceResult:
    """Outcome of `enforce`.

    kept: suggestions that stay, in input order (citations already filtered).
    reasons: input index -> reason codes, for dropped suggestions (`blocked_feature`) and for kept
        ones whose citations were cut (`citation_filtered`). Indices without a problem are absent.
    memory_exhausted: there was at least one candidate and memory rules removed all of them.
    """

    kept: list[LlmSuggestion]
    reasons: dict[int, tuple[str, ...]]
    memory_exhausted: bool

    @property
    def dropped_indices(self) -> list[int]:
        return [i for i, r in self.reasons.items() if BLOCKED_FEATURE in r]


def enforce(
    suggestions: Sequence[LlmSuggestion],
    memory: DecisionMemorySummary,
    refinement_text: str | None,
    features_fn: Callable[[LlmSuggestion], set[str]],
) -> EnforceResult:
    """Apply the decision memory rules to already validated suggestions."""
    blocked = effective_blocked(memory, refinement_text)
    recent_ids = {d.id for d in memory.recent}

    kept: list[LlmSuggestion] = []
    reasons: dict[int, tuple[str, ...]] = {}
    for i, s in enumerate(suggestions):
        if features_fn(s) & blocked.get(s.layer, set()):
            reasons[i] = (BLOCKED_FEATURE,)
            continue
        cited = [cid for cid in s.cited_decision_ids if cid in recent_ids]
        if len(cited) != len(s.cited_decision_ids):
            reasons[i] = (CITATION_FILTERED,)
            s = s.model_copy(update={"cited_decision_ids": cited})
        kept.append(s)

    exhausted = bool(suggestions) and not kept
    return EnforceResult(kept=kept, reasons=reasons, memory_exhausted=exhausted)
