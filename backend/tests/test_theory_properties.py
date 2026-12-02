"""Hypothesis property tests for the Python music theory library (task 23.3).

Correctness Property 7 (generation in scale): the Python library has no generators yet, so
the in-scale tests here cover `is_in_scale` and diatonic chords, the building blocks.
Correctness Property 9 (determinism): only PRNG determinism applies here.
Validates: Requirements 18.1, 18.8.
"""

from __future__ import annotations

from dataclasses import dataclass

from hypothesis import given, settings, strategies as st

from app.theory.chords import chord_pitches, diatonic_triad, diatonic_triads
from app.theory.detect import BAR_TICKS, detect_chords_per_bar
from app.theory.prng import create_rng
from app.theory.scales import SCALE_INTERVALS, is_in_scale, pitch_classes

PBT = settings(max_examples=200, deadline=None)

keys = st.integers(0, 11)
scales = st.sampled_from(sorted(SCALE_INTERVALS))
pitches = st.integers(0, 127)
seeds = st.integers(0, 2**32 - 1)

EXPECTED_STACK = {"major": (4, 3), "minor": (3, 4), "diminished": (3, 3)}


@dataclass
class N:
    pitch: int
    start_tick: int
    duration_tick: int = BAR_TICKS


# --- Scale membership (Property 7 building block) ---------------------------------------


@PBT
@given(keys, scales, pitches)
def test_is_in_scale_matches_transposed_intervals(key: int, scale: str, pitch: int) -> None:
    """Property 7: in scale exactly when the pitch class is in the transposed interval set."""
    members = {(key + i) % 12 for i in SCALE_INTERVALS[scale]}
    assert is_in_scale(pitch, key, scale) == (pitch % 12 in members)


@PBT
@given(keys, scales, st.integers(0, 115))
def test_is_in_scale_periodic_every_octave(key: int, scale: str, pitch: int) -> None:
    """Property 7: membership repeats every 12 semitones."""
    assert is_in_scale(pitch, key, scale) == is_in_scale(pitch + 12, key, scale)


@PBT
@given(keys, scales)
def test_pitch_classes_has_seven_sorted_members(key: int, scale: str) -> None:
    pcs = pitch_classes(key, scale)
    assert pcs == sorted(set(pcs)) and len(pcs) == 7
    assert all(is_in_scale(p, key, scale) for p in pcs)


# --- Chord construction -----------------------------------------------------------------


@PBT
@given(keys, scales, st.integers(0, 6))
def test_diatonic_triad_properties(key: int, scale: str, degree: int) -> None:
    """Property 7: diatonic triads have 3 distinct tones, all in the scale."""
    t = diatonic_triad(key, scale, degree)
    root, third, fifth = t.tones
    assert len(set(t.tones)) == 3
    assert all(is_in_scale(p, key, scale) for p in t.tones)
    assert root == t.root == (key + SCALE_INTERVALS[scale][degree]) % 12
    assert t.quality in EXPECTED_STACK
    assert ((third - root) % 12, (fifth - third) % 12) == EXPECTED_STACK[t.quality]


@PBT
@given(keys, scales, st.integers(0, 6), st.integers(-2, 2))
def test_chord_pitches_ascending(key: int, scale: str, degree: int, shift: int) -> None:
    ps = chord_pitches(diatonic_triad(key, scale, degree), shift)
    assert ps == sorted(set(ps)) and len(ps) == 3
    assert [p % 12 for p in ps] == list(diatonic_triad(key, scale, degree).tones)


# --- PRNG (Property 9) ------------------------------------------------------------------


@PBT
@given(seeds, st.integers(1, 50))
def test_prng_deterministic_and_in_range(seed: int, n: int) -> None:
    """Property 9: the same seed gives identical sequences; next() is in [0, 1)."""
    a = [create_rng(seed).next() for _ in range(1)]
    r1, r2 = create_rng(seed), create_rng(seed)
    s1 = [r1.next() for _ in range(n)]
    s2 = [r2.next() for _ in range(n)]
    assert s1 == s2 and a[0] == s1[0]
    assert all(0.0 <= x < 1.0 for x in s1)


@PBT
@given(seeds, st.integers(1, 1000), st.lists(st.integers(), min_size=1, max_size=20))
def test_prng_next_int_and_pick(seed: int, bound: int, items: list[int]) -> None:
    """Property 9: next_int stays in range and pick returns an element, deterministically."""
    rng = create_rng(seed)
    assert all(0 <= rng.next_int(bound) < bound for _ in range(20))
    assert rng.pick(items) in items
    assert create_rng(seed).pick(items) == create_rng(seed).pick(items)


# --- Chord detection --------------------------------------------------------------------


@PBT
@given(keys, scales, st.lists(st.integers(0, 6), min_size=1, max_size=8), st.integers(-1, 1))
def test_detect_finds_every_diatonic_triad(key: int, scale: str, degrees: list[int], shift: int) -> None:
    triads = diatonic_triads(key, scale)
    notes: list[N] = []
    for bar, d in enumerate(degrees):
        notes += [N(p, bar * BAR_TICKS) for p in chord_pitches(triads[d], shift)]
    result = detect_chords_per_bar(notes, len(degrees), key, scale)
    assert len(result) == len(degrees)
    assert result == [[triads[d].name] for d in degrees]


@PBT
@given(keys, scales, st.integers(0, 16))
def test_detect_empty_bars(key: int, scale: str, bars: int) -> None:
    assert detect_chords_per_bar([], bars, key, scale) == [[] for _ in range(bars)]


# --- Plain unit tests for behaviours not covered in test_theory_port.py -----------------


def test_c_major_qualities_and_stacking() -> None:
    qualities = [t.quality for t in diatonic_triads(0, "major")]
    assert qualities == ["major", "minor", "minor", "major", "major", "minor", "diminished"]
    assert [t.name for t in diatonic_triads(9, "natural_minor")][0] == "Am"


def test_prng_same_seed_twice_identical() -> None:
    first = [create_rng(99).next() for _ in range(5)]
    assert first == [create_rng(99).next() for _ in range(5)]
    r = create_rng(99)
    seq = [r.next() for _ in range(5)]
    r = create_rng(99)
    assert seq == [r.next() for _ in range(5)]


def test_detect_length_equals_bars_without_notes() -> None:
    assert detect_chords_per_bar([], 3, 0, "major") == [[], [], []]
    assert detect_chords_per_bar([], 0, 0, "major") == []
