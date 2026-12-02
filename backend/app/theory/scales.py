"""Scale tables and in-scale test. Port of frontend/src/theory/scales.ts."""

from __future__ import annotations

# Semitone offsets from the key's root (the root is 0).
SCALE_INTERVALS: dict[str, tuple[int, ...]] = {
    "major": (0, 2, 4, 5, 7, 9, 11),
    "natural_minor": (0, 2, 3, 5, 7, 8, 10),
}


def pitch_classes(key: int, scale: str) -> list[int]:
    """Sorted in-scale pitch classes (0..11) of the scale built on `key`."""
    return sorted((key + offset) % 12 for offset in SCALE_INTERVALS[scale])


def is_in_scale(pitch: int, key: int, scale: str) -> bool:
    """True when the MIDI pitch belongs to the scale built on `key`."""
    return (pitch - key) % 12 in SCALE_INTERVALS[scale]
