"""Seeded random numbers (mulberry32). Port of frontend/src/theory/prng.ts.

JS `>>> 0` becomes `& 0xFFFFFFFF`, and `Math.imul` is emulated with 32-bit masks.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TypeVar

T = TypeVar("T")

_MASK = 0xFFFFFFFF


def _imul(a: int, b: int) -> int:
    """32-bit integer multiply, result as an unsigned 32-bit value."""
    return ((a & _MASK) * (b & _MASK)) & _MASK


class Rng:
    def __init__(self, seed: int) -> None:
        self._state = seed & _MASK

    def next(self) -> float:
        """Next float in [0, 1)."""
        self._state = (self._state + 0x6D2B79F5) & _MASK
        t = self._state
        t = _imul(t ^ (t >> 15), t | 1)
        t ^= (t + _imul(t ^ (t >> 7), t | 61)) & _MASK
        return ((t ^ (t >> 14)) & _MASK) / 4294967296

    def next_int(self, max_exclusive: int) -> int:
        """Integer in [0, max_exclusive)."""
        if not isinstance(max_exclusive, int) or max_exclusive < 1:
            raise ValueError("max_exclusive must be an integer >= 1")
        return int(self.next() * max_exclusive)

    def pick(self, items: Sequence[T]) -> T:
        """One element of a non-empty sequence."""
        if len(items) == 0:
            raise ValueError("cannot pick from an empty sequence")
        return items[self.next_int(len(items))]


def create_rng(seed: int) -> Rng:
    return Rng(seed)

