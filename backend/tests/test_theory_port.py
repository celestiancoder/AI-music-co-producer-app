"""Small unit tests for the Python music theory port (task 23.1).

Vector parity (Property 28) is tested in test_vectors_parity.py (task 23.2).
"""

from __future__ import annotations

from dataclasses import dataclass

import pytest

from app.theory.chords import chord_pitches, diatonic_triad, diatonic_triads
from app.theory.detect import BAR_TICKS, detect_chords_per_bar
from app.theory.prng import create_rng
from app.theory.scales import is_in_scale, pitch_classes

# Same table as frontend/src/theory/prng.test.ts.
KNOWN = {
    1: [0.6270739405881613, 0.002735721180215478, 0.5274470399599522, 0.9810509674716741, 0.9683778982143849],
    42: [0.6011037519201636, 0.44829055899754167, 0.8524657934904099, 0.6697340414393693, 0.17481389874592423],
    12345: [0.9797282677609473, 0.3067522644996643, 0.484205421525985, 0.817934412509203, 0.5094283693470061],
}


@pytest.mark.parametrize("seed", list(KNOWN))
def test_prng_known_first_outputs(seed: int) -> None:
    rng = create_rng(seed)
    assert [rng.next() for _ in range(5)] == KNOWN[seed]


def test_prng_helpers() -> None:
    rng = create_rng(7)
    assert all(0 <= rng.next_int(5) < 5 for _ in range(50))
    assert rng.pick(["a", "b", "c"]) in {"a", "b", "c"}
    with pytest.raises(ValueError):
        rng.next_int(0)
    with pytest.raises(ValueError):
        rng.pick([])


def test_scales() -> None:
    assert pitch_classes(0, "major") == [0, 2, 4, 5, 7, 9, 11]
    assert pitch_classes(9, "natural_minor") == [0, 2, 4, 5, 7, 9, 11]
    assert is_in_scale(60, 0, "major")
    assert not is_in_scale(61, 0, "major")
    assert is_in_scale(-1, 0, "major")  # B below zero still works


def test_c_major_triads() -> None:
    names = [t.name for t in diatonic_triads(0, "major")]
    assert names == ["C", "Dm", "Em", "F", "G", "Am", "Bdim"]
    assert diatonic_triad(0, "major", 6).quality == "diminished"
    assert diatonic_triad(0, "major", 4).tones == (7, 11, 2)
    assert chord_pitches(diatonic_triad(0, "major", 0)) == [60, 64, 67]
    assert chord_pitches(diatonic_triad(0, "major", 4), 1) == [79, 83, 86]
    with pytest.raises(ValueError):
        diatonic_triad(0, "major", 7)


@dataclass
class N:
    pitch: int
    start_tick: int
    duration_tick: int = 480


def _chord(bar: int, pitches: list[int]) -> list[N]:
    return [N(p, bar * BAR_TICKS, BAR_TICKS) for p in pitches]


def test_detect_c_am_f_g() -> None:
    notes = (
        _chord(0, [60, 64, 67]) + _chord(1, [57, 60, 64]) + _chord(2, [53, 57, 60]) + _chord(3, [55, 59, 62])
    )
    assert detect_chords_per_bar(notes, 4, 0, "major") == [["C"], ["Am"], ["F"], ["G"]]


def test_detect_non_diatonic_and_empty_bars() -> None:
    notes = _chord(1, [60, 63, 67]) + _chord(2, [62, 65])
    assert detect_chords_per_bar(notes, 4, 0, "major") == [[], ["Cm"], [], []]


def test_detect_two_chords_in_one_bar() -> None:
    half = BAR_TICKS // 2
    notes = [N(p, 0, half) for p in (60, 64, 67)] + [N(p, half, half) for p in (62, 67, 71)]
    assert detect_chords_per_bar(notes, 1, 0, "major") == [["C", "G"]]
