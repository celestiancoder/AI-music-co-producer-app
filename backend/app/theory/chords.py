"""Diatonic triads built from scale degrees. Port of frontend/src/theory/chords.ts."""

from __future__ import annotations

from dataclasses import dataclass

from app.theory.scales import SCALE_INTERVALS

PITCH_CLASS_NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")

# MIDI note of C in octave 4 (middle C).
OCTAVE_4_C = 60

_SUFFIX = {"major": "", "minor": "m", "diminished": "dim"}


@dataclass(frozen=True)
class Triad:
    degree: int  # 0-based scale degree (0 = I, 6 = vii)
    root: int
    quality: str  # 'major' | 'minor' | 'diminished'
    tones: tuple[int, int, int]  # root, third, fifth as pitch classes
    name: str  # e.g. 'C', 'Am', 'Bdim', 'F#m'


def _triad_intervals(scale: str, degree: int) -> tuple[int, int]:
    s = SCALE_INTERVALS[scale]

    def at(d: int) -> int:
        return s[d % 7] + (12 if d >= 7 else 0)

    root = at(degree)
    return at(degree + 2) - root, at(degree + 4) - root


def _quality_of(third: int, fifth: int) -> str:
    if third == 3 and fifth == 6:
        return "diminished"
    return "minor" if third == 3 else "major"


def diatonic_triad(key: int, scale: str, degree: int) -> Triad:
    """The triad on a scale degree (0..6) of the key and scale."""
    if not isinstance(degree, int) or degree < 0 or degree > 6:
        raise ValueError("degree must be an integer from 0 to 6")
    offset = SCALE_INTERVALS[scale][degree]
    third, fifth = _triad_intervals(scale, degree)
    root = (key + offset) % 12
    quality = _quality_of(third, fifth)
    return Triad(
        degree=degree,
        root=root,
        quality=quality,
        tones=(root, (root + third) % 12, (root + fifth) % 12),
        name=f"{PITCH_CLASS_NAMES[root]}{_SUFFIX[quality]}",
    )


def diatonic_triads(key: int, scale: str) -> list[Triad]:
    """All 7 diatonic triads of the key and scale, in degree order."""
    return [diatonic_triad(key, scale, d) for d in range(7)]


def chord_pitches(triad: Triad, octave_shift: int = 0) -> list[int]:
    """MIDI pitches with the root in octave 4 (60..71), third and fifth stacked above."""
    root = OCTAVE_4_C + triad.root + 12 * octave_shift
    _, third, fifth = triad.tones
    return [root, root + (third - triad.root) % 12, root + (fifth - triad.root) % 12]
