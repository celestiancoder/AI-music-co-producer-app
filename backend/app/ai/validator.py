"""Suggestion_Validator (design.md "Output validation rules"; Req 9.1-9.5, 9.12, 8.3, 8.15, 8.16, 8.19).

Pure and I/O free. It never mutates its inputs. The LLM works in 16th-step units, so every
range check here is on steps (loop length = loopBars * 16 steps). Converting to ticks is a
separate step done only after a suggestion is accepted.

Each suggestion gets a `Verdict`. A suggestion that fails any check is discarded entirely;
the verdict lists every failed reason code, in the fixed order of `REASON_ORDER`.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from pydantic import ValidationError

from app.schemas.ai import (
    STEPS_PER_BAR,
    CompositionSnapshot,
    Constraints,
    LlmOutput,
    LlmSuggestion,
)
from app.schemas.project import DRUM_LANES
from app.theory.chords import PITCH_CLASS_NAMES
from app.theory.scales import SCALE_INTERVALS

REASON_ORDER: tuple[str, ...] = (
    "schema",
    "too_many_suggestions",
    "layer_mismatch",
    "pattern_shape",
    "pitch_range",
    "velocity_range",
    "start_negative",
    "duration_not_positive",
    "outside_loop",
    "scale_fit",
    "rationale_length",
    "title_length",
    "plain_description_length",
    "forbidden_term",
    "rationale_no_reference",
    "bad_citation",
    "duplicate_pattern",
    "blocked_feature",
)

MAX_TOLERATED_SUGGESTIONS = 10
SCALE_FIT_MIN_RATIO = 0.9
RATIONALE_MAX_WORDS = 60
TITLE_MAX_WORDS = 8
PLAIN_DESCRIPTION_MAX_WORDS = 20
# Crude, testable proxy for "no raw MIDI or tick values" (design.md, Beginner-text checks).
FORBIDDEN_TERM_RE = re.compile(r"\b(midi|tick)\b", re.IGNORECASE)
_CHORD_SUFFIX_INTERVALS = {"": (0, 4, 7), "m": (0, 3, 7), "dim": (0, 3, 6)}

# Takes a suggestion and the snapshot, returns feature keys such as "density=high".
FeatureFn = Callable[[LlmSuggestion, CompositionSnapshot], set[str]]


@dataclass(frozen=True)
class Verdict:
    """Result for one suggestion. `suggestion` is set only when `reasons` is empty."""

    index: int
    suggestion: LlmSuggestion | None
    reasons: tuple[str, ...]

    @property
    def accepted(self) -> bool:
        return not self.reasons


def word_count(text: str) -> int:
    """The one shared word counter."""
    return len(text.split())


def _chord_pitch_classes(name: str) -> set[int]:
    """Pitch classes of a chord name such as 'C', 'Dm', 'F#dim'. Unknown names give an empty set."""
    for root, pc_name in sorted(enumerate(PITCH_CLASS_NAMES), key=lambda p: -len(p[1])):
        if name.startswith(pc_name):
            offsets = _CHORD_SUFFIX_INTERVALS.get(name[len(pc_name):])
            if offsets is not None:
                return {(root + o) % 12 for o in offsets}
    return set()


def _pattern_key(s: LlmSuggestion) -> tuple[Any, ...]:
    if s.drum_steps is not None:
        return ("drums", tuple((lane, tuple(sorted(set(getattr(s.drum_steps, lane))))) for lane in DRUM_LANES))
    notes = s.notes or []
    return ("notes", tuple(sorted((n.pitch, n.start_step, n.length_steps, n.velocity) for n in notes)))


def _scale_fit_ok(s: LlmSuggestion, snapshot: CompositionSnapshot) -> bool:
    notes = s.notes or []
    if not notes:
        return True
    scale_offsets = SCALE_INTERVALS[snapshot.scale]
    bars = len(snapshot.chords_per_bar)
    fits = 0
    for n in notes:
        pc = n.pitch % 12
        if (pc - snapshot.key) % 12 in scale_offsets:
            fits += 1
            continue
        bar = min(max(n.start_step // STEPS_PER_BAR, 0), bars - 1)
        if any(pc in _chord_pitch_classes(c) for c in snapshot.chords_per_bar[bar]):
            fits += 1
    return fits / len(notes) >= SCALE_FIT_MIN_RATIO


def _references_snapshot(rationale: str, snapshot: CompositionSnapshot) -> bool:
    low = rationale.lower()
    if re.search(rf"(?<![\w.]){snapshot.bpm}(?![\w])", rationale):
        return True
    # Key letters are case-sensitive so the article "a" is not mistaken for the key A.
    key_name = re.escape(PITCH_CLASS_NAMES[snapshot.key])
    if re.search(rf"(?<![\w#]){key_name}(?![\w#])", rationale):
        return True
    scale_words = {snapshot.scale.replace("_", " "), snapshot.scale}
    scale_words.add("minor" if "minor" in snapshot.scale else "major")
    words: set[str] = scale_words | {t.type for t in snapshot.tracks}
    return any(re.search(rf"\b{re.escape(w)}\b", low) for w in words)


def _check_notes(s: LlmSuggestion, loop_steps: int, c: Constraints) -> set[str]:
    out: set[str] = set()
    for n in s.notes or []:
        if not c.pitch_range[0] <= n.pitch <= c.pitch_range[1]:
            out.add("pitch_range")
        if not c.velocity_range[0] <= n.velocity <= c.velocity_range[1]:
            out.add("velocity_range")
        if n.start_step < 0:
            out.add("start_negative")
        if n.length_steps < 1:
            out.add("duration_not_positive")
        if n.start_step >= loop_steps or (n.length_steps >= 1 and n.start_step + n.length_steps > loop_steps):
            out.add("outside_loop")
    return out


def _check_drums(s: LlmSuggestion) -> set[str]:
    out: set[str] = set()
    if s.drum_steps is not None:
        for lane in DRUM_LANES:
            steps = getattr(s.drum_steps, lane)
            if any(i < 0 or i >= STEPS_PER_BAR for i in steps):
                out.add("outside_loop")
    return out


def _validate_one(
    s: LlmSuggestion,
    target_layer: str,
    snapshot: CompositionSnapshot,
    constraints: Constraints,
    memory_blocked: Mapping[str, set[str]],
    features_fn: FeatureFn | None,
    seen_patterns: set[tuple[Any, ...]],
) -> list[str]:
    failed: set[str] = set()
    loop_steps = snapshot.loop_bars * STEPS_PER_BAR

    if s.layer != target_layer or (constraints.forced_layer and s.layer != constraints.forced_layer):
        failed.add("layer_mismatch")

    has_notes, has_drums = s.notes is not None, s.drum_steps is not None
    shape_ok = has_notes != has_drums
    if shape_ok:
        if s.layer == "drums":
            shape_ok = has_drums
        else:
            shape_ok = has_notes and len(s.notes or []) > 0
    if not shape_ok:
        failed.add("pattern_shape")
    else:
        failed |= _check_notes(s, loop_steps, constraints) | _check_drums(s)
        if s.layer in ("bass", "melody") and not _scale_fit_ok(s, snapshot):
            failed.add("scale_fit")

    if not 1 <= word_count(s.rationale) <= RATIONALE_MAX_WORDS:
        failed.add("rationale_length")
    if not 1 <= word_count(s.title) <= TITLE_MAX_WORDS:
        failed.add("title_length")
    if not 1 <= word_count(s.plain_description) <= PLAIN_DESCRIPTION_MAX_WORDS:
        failed.add("plain_description_length")
    if FORBIDDEN_TERM_RE.search(s.title) or FORBIDDEN_TERM_RE.search(s.plain_description):
        failed.add("forbidden_term")
    if not _references_snapshot(s.rationale, snapshot):
        failed.add("rationale_no_reference")
    allowed = set(constraints.allowed_citation_ids)
    if any(cid not in allowed for cid in s.cited_decision_ids):
        failed.add("bad_citation")

    key = _pattern_key(s)
    if key in seen_patterns:
        failed.add("duplicate_pattern")
    seen_patterns.add(key)

    if features_fn is not None:
        if features_fn(s, snapshot) & set(memory_blocked.get(s.layer, ())):
            failed.add("blocked_feature")

    return [r for r in REASON_ORDER if r in failed]


def validate_suggestions(
    raw: LlmOutput | Mapping[str, Any],
    snapshot: CompositionSnapshot,
    constraints: Constraints,
    memory_blocked: Mapping[str, set[str]] | None = None,
    features_fn: FeatureFn | None = None,
) -> list[Verdict]:
    """Validate a model response, one `Verdict` per suggestion, in input order.

    `raw` is an `LlmOutput` or the parsed JSON (a mapping). With a mapping, a suggestion that does
    not fit the schema gets the reason `schema` and the others are still checked. A response
    that is not a mapping with a `suggestions` list yields a single `schema` verdict.
    """
    blocked = memory_blocked or {}
    items: list[LlmSuggestion | None]
    if isinstance(raw, LlmOutput):
        target_layer, items = raw.target_layer, list(raw.suggestions)
    else:
        try:
            head = LlmOutput.model_validate({**raw, "suggestions": []})
            rows = raw["suggestions"]
            if not isinstance(rows, list):
                raise TypeError("suggestions must be a list")
        except (ValidationError, TypeError, KeyError, ValueError):
            return [Verdict(0, None, ("schema",))]
        target_layer = head.target_layer
        items = []
        for row in rows:
            try:
                items.append(LlmSuggestion.model_validate(row))
            except ValidationError:
                items.append(None)

    if len(items) > MAX_TOLERATED_SUGGESTIONS:
        return [
            Verdict(i, None, ("schema", "too_many_suggestions") if s is None else ("too_many_suggestions",))
            for i, s in enumerate(items)
        ]

    seen: set[tuple[Any, ...]] = set()
    verdicts: list[Verdict] = []
    for i, s in enumerate(items):
        if s is None:
            verdicts.append(Verdict(i, None, ("schema",)))
            continue
        reasons = _validate_one(s, target_layer, snapshot, constraints, blocked, features_fn, seen)
        verdicts.append(Verdict(i, None if reasons else s, tuple(reasons)))
    return verdicts
