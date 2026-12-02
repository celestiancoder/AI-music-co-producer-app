"""Property 28: TypeScript and Python agree on shared test vectors (Python side).

Validates: Requirements 9.11.
"""

from __future__ import annotations

from types import SimpleNamespace

from app.theory.chords import diatonic_triad
from app.theory.detect import detect_chords_per_bar
from app.theory.prng import create_rng
from app.theory.scales import is_in_scale


def test_property_28_prng_vectors(load_vectors):
    vectors = load_vectors("prng")
    assert len(vectors) >= 5
    for v in vectors:
        rng = create_rng(v["input"]["seed"])
        actual = [rng.next() for _ in range(v["input"]["count"])]
        assert actual == v["expected"], v["name"]


def test_property_28_in_scale_vectors(load_vectors):
    vectors = load_vectors("in_scale")
    class_vectors = 0
    for v in vectors:
        key, scale = v["input"]["key"], v["input"]["scale"]
        if "pitch" in v["input"]:
            assert is_in_scale(v["input"]["pitch"], key, scale) is v["expected"], v["name"]
        else:
            class_vectors += 1
            pcs = v["expected"]["pitchClasses"]
            for p in range(128):
                assert is_in_scale(p, key, scale) == (p % 12 in pcs), f"{v['name']} pitch {p}"
    assert class_vectors == 24


def test_property_28_chord_vectors(load_vectors):
    vectors = load_vectors("chords")
    assert len(vectors) == 12 * 2 * 7
    for v in vectors:
        i = v["input"]
        t = diatonic_triad(i["key"], i["scale"], i["degree"])
        actual = {"root": t.root, "quality": t.quality, "tones": list(t.tones), "name": t.name}
        assert actual == v["expected"], v["name"]


def test_property_28_detect_vectors(load_vectors):
    vectors = load_vectors("detect")
    assert len(vectors) >= 6
    for v in vectors:
        i = v["input"]
        notes = [
            SimpleNamespace(pitch=n["pitch"], start_tick=n["startTick"], duration_tick=n["durationTick"])
            for n in i["notes"]
        ]
        actual = detect_chords_per_bar(notes, i["bars"], i["key"], i["scale"])
        assert actual == v["expected"], v["name"]


def test_property_28_informational_vectors_are_not_required(load_vectors):
    """The Python side does not implement the progression/bass generators (Req 9.11)."""
    for file_name in ("progression", "bass"):
        vectors = load_vectors(file_name)
        assert vectors, file_name
        for v in vectors:
            assert v.get("required") is False, f"{file_name}: {v['name']} must be required=false"
