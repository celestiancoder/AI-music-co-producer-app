"""Chord detection per bar. Port of `detectChordsPerBar` in frontend/src/theory/detect.ts.

Rules:
1. A bar is cut into segments at the bar start and at every note onset inside the bar.
2. For each segment, the pitch classes of all notes sounding at the segment start are collected.
3. A chord matches when the pitch classes contain all three tones of a triad. Extra tones
   (sevenths, doubled notes) are allowed. Fewer than three distinct pitch classes give no chord.
4. Diatonic triads of the key and scale are tried first, in degree order. Among the candidates
   in the same group, the triad whose root is the lowest sounding note wins.
5. Fallback for non-diatonic stacks: any major, minor or diminished triad on any root, again
   preferring the lowest sounding note as root.
6. Each bar lists its chord names in time order. Repeats of the same name in a row are merged.
   A bar with no detected chord is `[]`.

Notes are any objects with `pitch`, `start_tick` and `duration_tick` attributes.
Time is in ticks: 480 per quarter note, 1920 per bar.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from app.theory.chords import PITCH_CLASS_NAMES, diatonic_triads

TICKS_PER_QUARTER = 480
BAR_TICKS = TICKS_PER_QUARTER * 4

_QUALITIES = (("", 4, 7), ("m", 3, 7), ("dim", 3, 6))


class NoteLike(Protocol):
    pitch: int
    start_tick: int
    duration_tick: int


@dataclass(frozen=True)
class _Candidate:
    name: str
    root: int
    tones: tuple[int, ...]


def _fallback_candidates() -> list[_Candidate]:
    return [
        _Candidate(
            f"{PITCH_CLASS_NAMES[root]}{suffix}",
            root,
            (root, (root + third) % 12, (root + fifth) % 12),
        )
        for root in range(12)
        for suffix, third, fifth in _QUALITIES
    ]


_FALLBACK = _fallback_candidates()


def _match_chord(sounding: Sequence[NoteLike], diatonic: list[_Candidate]) -> str | None:
    pcs = {n.pitch % 12 for n in sounding}
    if len(pcs) < 3:
        return None
    lowest = sounding[0]
    for n in sounding:
        if n.pitch < lowest.pitch:
            lowest = n
    bass = lowest.pitch % 12
    for group in (diatonic, _FALLBACK):
        hits = [c for c in group if all(t in pcs for t in c.tones)]
        if hits:
            return next((c.name for c in hits if c.root == bass), hits[0].name)
    return None


def detect_chords_per_bar(
    notes: Sequence[NoteLike], bars: int, key: int, scale: str
) -> list[list[str]]:
    diatonic = [_Candidate(t.name, t.root, t.tones) for t in diatonic_triads(key, scale)]
    result: list[list[str]] = []
    for bar in range(bars):
        start = bar * BAR_TICKS
        end = start + BAR_TICKS
        in_bar = [n for n in notes if n.start_tick < end and n.start_tick + n.duration_tick > start]
        cuts = {start}
        cuts.update(n.start_tick for n in in_bar if n.start_tick > start)
        names: list[str] = []
        for t in sorted(cuts):
            sounding = [n for n in in_bar if n.start_tick <= t and n.start_tick + n.duration_tick > t]
            name = _match_chord(sounding, diatonic)
            if name is not None and (not names or names[-1] != name):
                names.append(name)
        result.append(names)
    return result
