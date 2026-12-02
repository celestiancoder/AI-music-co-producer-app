"""Rule_Based_Provider: deterministic suggestions with no network (Req 10.3, 10.13, 8.3, 11.5).

How it works, in plain steps:
1. Pick ONE target layer. For "recommend" it is the first missing layer in the order
   drums, chords, bass, melody (bass comes after chords because it follows them). If nothing is
   missing it is the sparsest layer. For "refine" it is the layer of the base suggestion, unless
   the instruction names another layer (bass, drums, chords, melody).
2. Build every library pattern (app/theory/patterns.py) for the key, scale and chords of the song.
3. Score each one: base fit (tempo and song energy) plus decision memory
   (+0.5 per feature accepted before, -2.0 per feature rejected once, another -5.0 per feature
   rejected twice or more, see `memory_adjustment`).
4. Drop patterns with blocked features (rejected 2 or more times), unless the refinement text
   explicitly asks for that feature. If the layer has nothing left, try the next layer
   (recommend only).
5. Take the best 3. Ties are broken with a seeded random number from the snapshot, so the same
   input always gives the same output.
6. Run the Suggestion_Validator on the result as a last safety check.
"""
from __future__ import annotations

import hashlib
import re
import time
from dataclasses import dataclass, field
from typing import Any, Mapping
from uuid import UUID

from app.ai.features import extract_features, feature_keys
from app.ai.mapping import llm_drums_to_pattern, llm_notes_to_drafts
from app.ai.providers.base import ProviderError, ProviderResult
from app.ai.validator import validate_suggestions
from app.schemas.ai import (
    LAYERS,
    CompositionSnapshot,
    FallbackCause,
    LlmDrumSteps,
    LlmInput,
    LlmNote,
    LlmOutput,
    LlmSuggestion,
    NotesPattern,
)
from app.theory.chords import PITCH_CLASS_NAMES
from app.theory.patterns import (
    PatternSpec,
    build_notes,
    drum_steps,
    events_per_bar,
    patterns_for_layer,
)
from app.theory.prng import create_rng

# Order used when several layers are missing. Bass follows chords, so chords come first.
LAYER_PRIORITY: tuple[str, ...] = ("drums", "chords", "bass", "melody")
MAX_RETURNED = 3

# Scoring weights (design.md: "Rule-based provider scoring").
ACCEPTED_BONUS = 0.5
REJECTED_PENALTY = -2.0
REPEATED_REJECTION_PENALTY = -5.0
BLOCK_AT_REJECTIONS = 2
ENERGY_MISMATCH_PENALTY = 0.25
TEMPO_FIT_BONUS = 0.4
ADJUST_BONUS = 3.0

_LAYER_WORDS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("bass", re.compile(r"\bbass\b", re.I)),
    ("drums", re.compile(r"\bdrums?\b", re.I)),
    ("chords", re.compile(r"\bchords?\b", re.I)),
    ("melody", re.compile(r"\bmelody\b", re.I)),
)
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
_ADJUST_SENTENCE: dict[str, str] = {
    "busier": "You asked for something busier, so this has more going on.",
    "sparser": "You asked for something simpler, so this does less.",
    "higher": "You asked for something higher, so this sits higher.",
    "lower": "You asked for something lower, so this sits lower.",
}


# --------------------------------------------------------------------------- small helpers


def layer_from_instruction(text: str, base_layer: str) -> str:
    """Layer named in a refinement text. The base layer wins when it is named too."""
    found = [(m.start(), layer) for layer, rx in _LAYER_WORDS if (m := rx.search(text))]
    if not found or any(layer == base_layer for _, layer in found):
        return base_layer
    return min(found)[1]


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


def memory_adjustment(keys: list[str] | set[str], stats: Mapping[str, Mapping[str, int]]) -> float:
    """Score change from decision memory for one pattern.

    `stats` is `feature_stats[layer]`: feature key -> outcome -> count.
    +0.5 per feature accepted (or modified) before, -2.0 per feature rejected at least once,
    and a further -5.0 per feature rejected at least twice (Req 11.5).
    """
    total = 0.0
    for key in keys:
        outcomes = stats.get(key, {})
        if outcomes.get("accepted", 0) + outcomes.get("modified", 0) >= 1:
            total += ACCEPTED_BONUS
        rejected = outcomes.get("rejected", 0)
        if rejected >= 1:
            total += REJECTED_PENALTY
        if rejected >= BLOCK_AT_REJECTIONS:
            total += REPEATED_REJECTION_PENALTY
    return total


def blocked_for_layer(inp: LlmInput, layer: str) -> set[str]:
    """Features rejected at least twice for the layer (from the constraints and from the stats)."""
    blocked = set(inp.constraints.blocked_features.get(layer, []))  # type: ignore[call-overload]
    stats = inp.memory.feature_stats.get(layer, {})  # type: ignore[call-overload]
    blocked |= {k for k, o in stats.items() if o.get("rejected", 0) >= BLOCK_AT_REJECTIONS}
    return blocked


def _target_energy(snapshot: CompositionSnapshot) -> int:
    base = round((snapshot.bpm - 60) / 30) + 1
    busy_song = sum(1 for t in snapshot.tracks if t.note_count > 0) >= 4
    return max(1, min(5, base - (1 if busy_song else 0)))


def _base_fit(spec: PatternSpec, snapshot: CompositionSnapshot, target_energy: int) -> float:
    fit = spec.weight - ENERGY_MISMATCH_PENALTY * abs(spec.energy - target_energy)
    if spec.bpm_range and spec.bpm_range[0] <= snapshot.bpm <= spec.bpm_range[1]:
        fit += TEMPO_FIT_BONUS
    return fit


def _scale_label(scale: str) -> str:
    return "minor" if "minor" in scale else "major"


def _song_phrase(snapshot: CompositionSnapshot, layer: str) -> str:
    """'your chords track' when a track of another layer exists, otherwise 'your song'."""
    present = {("melody" if t.type == "lead" else t.type) for t in snapshot.tracks if t.note_count > 0}
    for kind in ("chords", "drums", "bass", "melody"):
        if kind in present and kind != layer:
            return f"your {kind} track"
    return "your song"


def _render(template: str, snapshot: CompositionSnapshot, layer: str) -> str:
    song = _song_phrase(snapshot, layer)
    return template.format(
        bpm=snapshot.bpm,
        key=PITCH_CLASS_NAMES[snapshot.key],
        scale=_scale_label(snapshot.scale),
        song=song,
        Song=song[0].upper() + song[1:],
    )


def _pattern_identity(notes: list[LlmNote] | None, drums: LlmDrumSteps | None) -> tuple[Any, ...]:
    if drums is not None:
        return ("drums", tuple(tuple(sorted(set(getattr(drums, lane)))) for lane in
                               ("kick", "snare", "closed_hat", "open_hat")))
    return ("notes", tuple(sorted((n.pitch, n.start_step, n.length_steps, n.velocity) for n in notes or [])))


def _features_of(
    layer: str, notes: list[LlmNote] | None, drums: LlmDrumSteps | None, loop_bars: int
) -> tuple[list[str], float]:
    """Feature keys and events per bar of a realized pattern, with the same code the server uses elsewhere."""
    if drums is not None:
        pattern = llm_drums_to_pattern(drums)
        keys = feature_keys(extract_features(pattern, loop_bars, layer))
        hits = sum(len(set(getattr(drums, lane))) for lane in ("kick", "snare", "closed_hat", "open_hat"))
        return keys, float(hits)
    note_pattern = NotesPattern(kind="notes", notes=llm_notes_to_drafts(notes or [], loop_bars))
    return feature_keys(extract_features(note_pattern, loop_bars, layer)), len(notes or []) / loop_bars


def suggestion_feature_keys(s: LlmSuggestion, snapshot: CompositionSnapshot) -> set[str]:
    """Feature keys of a suggestion, for the validator's blocked-feature check."""
    keys, _ = _features_of(s.layer, s.notes, s.drum_steps, snapshot.loop_bars)
    return set(keys)


@dataclass
class _Candidate:
    spec_id: str
    title: str
    description: str
    rationale: str  # already rendered
    notes: list[LlmNote] | None
    drums: LlmDrumSteps | None
    keys: list[str]
    count: float  # notes or hits per bar
    base_fit: float
    memory: float = 0.0
    bonus: float = 0.0
    identity: tuple[Any, ...] = field(default_factory=tuple)
    adjust_note: str = ""

    @property
    def score(self) -> float:
        return self.base_fit + self.memory + self.bonus


class RuleBasedProvider:
    """AiProvider that needs no network and no API key."""

    name = "rule_based"

    def generate(self, inp: LlmInput, *, timeout_s: float = 0.0) -> ProviderResult:
        started = time.perf_counter()
        for layer in self._layer_order(inp):
            suggestions = self._suggestions_for_layer(inp, layer)
            if suggestions:
                output = LlmOutput(schema_version=1, target_layer=layer, suggestions=suggestions)  # type: ignore[arg-type]
                return ProviderResult(
                    output=output,
                    provider=self.name,
                    model=None,
                    latency_ms=int((time.perf_counter() - started) * 1000),
                )
        raise ProviderError(FallbackCause.empty_candidates, "no pattern is left after the decision memory rules")

    # ----------------------------------------------------------------- layer choice

    def _layer_order(self, inp: LlmInput) -> list[str]:
        forced = inp.constraints.forced_layer
        if inp.task == "refine":
            assert inp.refinement is not None
            base = inp.refinement.base_suggestion.layer
            return [forced or layer_from_instruction(inp.refinement.instruction, base)]
        if forced:
            return [forced]
        allowed = [layer for layer in LAYER_PRIORITY if layer in (inp.constraints.candidate_layers or LAYERS)]
        missing = [layer for layer in allowed if layer in inp.snapshot.missing_layers]
        weight: dict[str, float] = {layer: 0.0 for layer in LAYERS}
        for t in inp.snapshot.tracks:
            weight["melody" if t.type == "lead" else t.type] += t.notes_per_bar
        sparse_first = sorted((layer for layer in allowed if layer not in missing),
                              key=lambda layer: (weight[layer], LAYER_PRIORITY.index(layer)))
        return missing + sparse_first

    # ----------------------------------------------------------------- candidates

    def _library_candidates(self, inp: LlmInput, layer: str) -> list[_Candidate]:
        snap = inp.snapshot
        energy = _target_energy(snap)
        out: list[_Candidate] = []
        for spec in patterns_for_layer(layer):
            notes: list[LlmNote] | None = None
            drums: LlmDrumSteps | None = None
            if layer == "drums":
                drums = LlmDrumSteps(**drum_steps(spec))
            else:
                notes = [
                    LlmNote(pitch=n.pitch, start_step=n.start_step, length_steps=n.length_steps, velocity=n.velocity)
                    for n in build_notes(spec, snap.key, snap.scale, snap.loop_bars, snap.chords_per_bar)
                ]
            keys, count = _features_of(layer, notes, drums, snap.loop_bars)
            assert abs(count - events_per_bar(spec)) < 1e-9
            out.append(_Candidate(
                spec_id=spec.id, title=spec.title, description=spec.description,
                rationale=_render(spec.rationale, snap, layer), notes=notes, drums=drums, keys=keys,
                count=count, base_fit=_base_fit(spec, snap, energy),
                identity=_pattern_identity(notes, drums),
            ))
        return out

    def _shifted_candidate(self, inp: LlmInput, layer: str, adjust: str) -> _Candidate | None:
        """'higher' or 'lower': the base notes moved one octave."""
        assert inp.refinement is not None
        base = inp.refinement.base_suggestion
        if adjust not in ("higher", "lower") or base.layer != layer or not base.notes:
            return None
        delta = 12 if adjust == "higher" else -12
        lo, hi = inp.constraints.pitch_range
        if any(not lo <= n.pitch + delta <= hi for n in base.notes):
            return None
        notes = [n.model_copy(update={"pitch": n.pitch + delta}) for n in base.notes]
        snap = inp.snapshot
        keys, count = _features_of(layer, notes, None, snap.loop_bars)
        word = "higher" if delta > 0 else "lower"
        return _Candidate(
            spec_id=f"refine_{word}",
            title=f"Same idea, an octave {word}",
            description=f"The same notes moved {word} so the part sounds {'brighter' if delta > 0 else 'deeper'}.",
            rationale=_render(
                f"Moving these notes {word} keeps the {{key}} {{scale}} tune at {{bpm}} BPM but changes how {{song}} feels.",
                snap, layer),
            notes=notes, drums=None, keys=keys, count=count, base_fit=1.0,
            identity=_pattern_identity(notes, None),
        )

    # ----------------------------------------------------------------- one layer

    def _suggestions_for_layer(self, inp: LlmInput, layer: str) -> list[LlmSuggestion]:
        snap = inp.snapshot
        stats = inp.memory.feature_stats.get(layer, {})  # type: ignore[call-overload]
        instruction = inp.refinement.instruction if inp.refinement else ""
        adjust = adjustment_from_instruction(instruction) if inp.refinement else None
        base = inp.refinement.base_suggestion if inp.refinement else None

        cands = self._library_candidates(inp, layer)
        shifted = self._shifted_candidate(inp, layer, adjust) if adjust else None
        if shifted is not None:
            shifted.bonus = ADJUST_BONUS * 2
            cands.append(shifted)

        # Refine: ask for more or fewer notes than the base, and avoid repeating the base.
        base_count: float | None = None
        base_identity: tuple[Any, ...] | None = None
        if base is not None and base.layer == layer:
            base_keys_count = _features_of(layer, base.notes, base.drum_steps, snap.loop_bars)
            base_count = base_keys_count[1]
            base_identity = _pattern_identity(base.notes, base.drum_steps)
        if base_identity is not None and len(cands) > 1:
            cands = [c for c in cands if c.identity != base_identity] or cands
        for c in cands:
            c.memory = memory_adjustment(c.keys, stats)
            if base_count is not None and adjust in ("busier", "sparser"):
                diff = (c.count - base_count) * (1 if adjust == "busier" else -1)
                c.bonus += (ADJUST_BONUS - 0.05 * diff) if diff > 0 else -ADJUST_BONUS
            if adjust:
                c.adjust_note = _ADJUST_SENTENCE[adjust]

        blocked = blocked_for_layer(inp, layer) - requested_features(instruction)
        allowed = [c for c in cands if not blocked & set(c.keys)]
        if not allowed:
            return []

        rng = create_rng(self._seed(inp, layer, instruction))
        ties = {c.spec_id: rng.next() for c in cands}
        ranked = sorted(allowed, key=lambda c: (-round(c.score, 6), ties[c.spec_id]))
        picked: list[_Candidate] = []
        seen: set[tuple[Any, ...]] = set()
        for c in ranked:
            if c.identity not in seen:
                seen.add(c.identity)
                picked.append(c)
            if len(picked) == MAX_RETURNED:
                break

        suggestions = [self._to_suggestion(inp, layer, c, cands) for c in picked]
        verdicts = validate_suggestions(
            LlmOutput(schema_version=1, target_layer=layer, suggestions=suggestions),  # type: ignore[arg-type]
            snap, inp.constraints, memory_blocked={layer: blocked}, features_fn=suggestion_feature_keys,
        )
        return [v.suggestion for v in verdicts if v.suggestion is not None]

    @staticmethod
    def _seed(inp: LlmInput, layer: str, instruction: str) -> int:
        digest = hashlib.sha256()
        digest.update(inp.snapshot.model_dump_json(by_alias=True).encode())
        digest.update(f"|{inp.task}|{layer}|{instruction}".encode())
        return int.from_bytes(digest.digest()[:4], "big")

    # ----------------------------------------------------------------- suggestion text and citations

    def _to_suggestion(self, inp: LlmInput, layer: str, chosen: _Candidate, pool: list[_Candidate]) -> LlmSuggestion:
        cited, memory_sentences = self._citations(inp, layer, chosen, pool)
        parts = [chosen.rationale, chosen.adjust_note, *memory_sentences]
        return LlmSuggestion(
            layer=layer,  # type: ignore[arg-type]
            title=chosen.title,
            plain_description=chosen.description,
            rationale=" ".join(p for p in parts if p),
            cited_decision_ids=cited,
            notes=chosen.notes,
            drum_steps=chosen.drums,
        )

    @staticmethod
    def _citations(
        inp: LlmInput, layer: str, chosen: _Candidate, pool: list[_Candidate]
    ) -> tuple[list[UUID], list[str]]:
        """Recent decisions that changed the ranking. Only ids in allowedCitationIds are cited."""
        stats = inp.memory.feature_stats.get(layer, {})  # type: ignore[call-overload]
        allowed = set(inp.constraints.allowed_citation_ids)
        accepted_feats = {k for k, o in stats.items() if o.get("accepted", 0) + o.get("modified", 0) >= 1}
        penalized = {k for k, o in stats.items() if o.get("rejected", 0) >= 1}
        mine = set(chosen.keys)
        # Patterns that fit the song better than the chosen one, but were pushed down by a rejection.
        pushed_down = [set(c.keys) & penalized for c in pool if c is not chosen and c.base_fit > chosen.base_fit]
        cited: list[UUID] = []
        liked = disliked = False
        for d in inp.memory.recent:
            if d.layer != layer or d.id not in allowed or d.id in cited:
                continue
            keys = set(feature_keys(d.features))
            if d.outcome in ("accepted", "modified") and keys & mine & accepted_feats:
                cited.append(d.id)
                liked = True
            elif d.outcome == "rejected":
                pen = keys & penalized
                if pen and not pen & mine and any(pen & p for p in pushed_down):
                    cited.append(d.id)
                    disliked = True
        sentences: list[str] = []
        if liked:
            sentences.append(f"You accepted a similar {layer} idea before, so this stays close to it.")
        if disliked:
            sentences.append(f"You turned down a different {layer} style earlier, so this steers away from it.")
        return cited[:4], sentences


def create_provider(settings: Any = None) -> RuleBasedProvider:
    """Factory used by the provider registry (`AI_PROVIDER=rule_based`). Needs no settings."""
    return RuleBasedProvider()
