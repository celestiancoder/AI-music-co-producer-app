"""Pattern features for decision memory (design.md: "Decision memory architecture > Pattern features").

Pure and deterministic. No I/O. The same function is used for decision records, for the
memory rules that block features, and for the rule-based provider's scoring, so all three agree.

Feature values (all thresholds are in the tables below, tune them there):

* density  low / medium / high. Notes per bar (pitched) or hits per bar (drums, all lanes),
           compared with per-layer limits: up to `low_max` is low, up to `medium_max` is medium.
* span     none / narrow / medium / wide. Highest minus lowest pitch in semitones.
           "none" for drums and for empty patterns. narrow up to 7, medium up to 14, else wide.
* register none / low / mid / high. Median pitch. low below 48, mid 48 to 71, high 72 and up.
           "none" for drums and for empty patterns.
* rhythm   sustained / straight / syncopated / four_on_floor.
           four_on_floor (drums): kick on every beat (steps 0, 4, 8, 12 of each bar).
           sustained (notes): mean duration is at least a half note (960 ticks).
           syncopated: at least 40 percent of onsets are off a quarter-note boundary.
           Otherwise straight. For drums, closed hi-hat hits are not counted as onsets for
           syncopation, because 8th and 16th hats are off-beat in almost every beat.
"""

from __future__ import annotations

from typing import Literal, NamedTuple

from app.ai.mapping import TICKS_PER_STEP
from app.schemas.ai import DrumsPattern, NotesPattern, PatternFeatures

TICKS_PER_QUARTER = 480
TICKS_PER_BAR = 1920
STEPS_PER_BEAT = 4
STEPS_PER_BAR = 16


class DensityLimits(NamedTuple):
    low_max: float  # density is "low" when per-bar count <= low_max
    medium_max: float  # "medium" when <= medium_max, otherwise "high"


# Per-layer density limits (events per bar). "default" is used when the layer is unknown.
DENSITY_LIMITS: dict[str, DensityLimits] = {
    "bass": DensityLimits(4, 8),
    "chords": DensityLimits(6, 12),
    "melody": DensityLimits(6, 12),
    "drums": DensityLimits(8, 16),
    "default": DensityLimits(4, 8),
}

SPAN_NARROW_MAX = 7
SPAN_MEDIUM_MAX = 14
REGISTER_LOW_BELOW = 48  # median < 48 is low
REGISTER_HIGH_FROM = 72  # median >= 72 is high
SUSTAINED_MIN_MEAN_TICKS = 960
SYNCOPATED_MIN_SHARE = 0.4

FEATURE_NAMES: tuple[str, ...] = ("density", "span", "register", "rhythm")


def _density(per_bar: float, layer: str | None) -> Literal["low", "medium", "high"]:
    limits = DENSITY_LIMITS.get(layer or "default", DENSITY_LIMITS["default"])
    if per_bar <= limits.low_max:
        return "low"
    if per_bar <= limits.medium_max:
        return "medium"
    return "high"


def _median(values: list[int]) -> float:
    s = sorted(values)
    n = len(s)
    mid = n // 2
    return float(s[mid]) if n % 2 else (s[mid - 1] + s[mid]) / 2


def _syncopated(off_beat: int, total: int) -> bool:
    # Integer form of off_beat / total >= 0.4, exact at the boundary.
    return total > 0 and off_beat * 5 >= total * 2


def _drum_features(p: DrumsPattern) -> PatternFeatures:
    bars = p.step_count / STEPS_PER_BAR
    hits = sum(len(set(getattr(p.steps, lane))) for lane in ("kick", "snare", "closed_hat", "open_hat"))
    kick = set(p.steps.kick)
    beats = set(range(0, p.step_count, STEPS_PER_BEAT))
    if beats and beats <= kick:
        rhythm: Literal["sustained", "straight", "syncopated", "four_on_floor"] = "four_on_floor"
    else:
        onsets = [s for lane in ("kick", "snare", "open_hat") for s in set(getattr(p.steps, lane))]
        off = sum(1 for s in onsets if s % STEPS_PER_BEAT != 0)
        rhythm = "syncopated" if _syncopated(off, len(onsets)) else "straight"
    return PatternFeatures(
        density=_density(hits / bars, "drums"), span="none", register="none", rhythm=rhythm
    )


def _note_features(p: NotesPattern, loop_bars: int, layer: str | None) -> PatternFeatures:
    notes = p.notes
    if not notes:
        return PatternFeatures(density="low", span="none", register="none", rhythm="straight")
    pitches = [n.pitch for n in notes]
    diff = max(pitches) - min(pitches)
    span = "narrow" if diff <= SPAN_NARROW_MAX else "medium" if diff <= SPAN_MEDIUM_MAX else "wide"
    median = _median(pitches)
    register = "low" if median < REGISTER_LOW_BELOW else "high" if median >= REGISTER_HIGH_FROM else "mid"
    mean_duration = sum(n.duration_tick for n in notes) / len(notes)
    off = sum(1 for n in notes if n.start_tick % TICKS_PER_QUARTER != 0)
    if mean_duration >= SUSTAINED_MIN_MEAN_TICKS:
        rhythm = "sustained"
    elif _syncopated(off, len(notes)):
        rhythm = "syncopated"
    else:
        rhythm = "straight"
    return PatternFeatures(
        density=_density(len(notes) / max(loop_bars, 1), layer),
        span=span,
        register=register,
        rhythm=rhythm,
    )


def extract_features(
    pattern: NotesPattern | DrumsPattern, loop_bars: int, layer: str | None = None
) -> PatternFeatures:
    """Compute the enumerated features of a candidate pattern.

    `loop_bars` divides the note count for density. Drums use their own step_count instead.
    `layer` picks the density limits; when None the "default" row is used.
    """
    if isinstance(pattern, DrumsPattern):
        return _drum_features(pattern)
    return _note_features(pattern, loop_bars, layer)


def feature_keys(features: PatternFeatures) -> list[str]:
    """Keys used by decision memory and blocked rules, e.g. ['density=high', 'span=wide', ...]."""
    return [
        f"density={features.density}",
        f"span={features.span}",
        f"register={features.register_}",
        f"rhythm={features.rhythm}",
    ]


__all__ = ["DENSITY_LIMITS", "extract_features", "feature_keys", "TICKS_PER_STEP"]
