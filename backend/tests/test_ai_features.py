"""Tests for ai/features.py and ai/mapping.py (Req 11.1, 10.11)."""

from __future__ import annotations

import uuid

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.ai.features import extract_features, feature_keys
from app.ai.mapping import (
    draft_to_llm_note,
    llm_drums_to_pattern,
    llm_note_to_draft,
    new_suggestion_id,
    steps_to_ticks,
    ticks_to_steps,
)
from app.schemas.ai import DrumLaneSteps, DrumsPattern, LlmDrumSteps, LlmNote, NoteDraft, NotesPattern


def notes(*specs: tuple[int, int, int]) -> NotesPattern:
    """(pitch, start_tick, duration_tick)"""
    return NotesPattern(
        kind="notes", notes=[NoteDraft(pitch=p, start_tick=s, duration_tick=d, velocity=90) for p, s, d in specs]
    )


def drums(kick=(), snare=(), ch=(), oh=(), step_count=16) -> DrumsPattern:
    return DrumsPattern(
        kind="drums",
        step_count=step_count,
        steps=DrumLaneSteps(kick=list(kick), snare=list(snare), closed_hat=list(ch), open_hat=list(oh)),
    )


def bass_n(n: int, bars: int = 1) -> NotesPattern:
    return notes(*[(40, i * 120, 120) for i in range(n)])


# ---- density thresholds (bass: up to 4 low, up to 8 medium)
@pytest.mark.parametrize("n,expected", [(4, "low"), (5, "medium"), (8, "medium"), (9, "high")])
def test_density_bass_boundaries(n, expected):
    assert extract_features(bass_n(n), 1, "bass").density == expected


def test_density_is_per_bar():
    assert extract_features(bass_n(8), 2, "bass").density == "low"


@pytest.mark.parametrize("n,expected", [(8, "low"), (9, "medium"), (16, "medium"), (17, "high")])
def test_density_drums_boundaries(n, expected):
    steps = list(range(n))
    assert extract_features(drums(ch=steps), 1).density == expected


# ---- span
@pytest.mark.parametrize("hi,expected", [(40, "narrow"), (47, "narrow"), (48, "medium"), (54, "medium"), (55, "wide")])
def test_span_boundaries(hi, expected):
    assert extract_features(notes((40, 0, 120), (hi, 480, 120)), 1).span == expected


# ---- register (median)
@pytest.mark.parametrize("p,expected", [(47, "low"), (48, "mid"), (71, "mid"), (72, "high")])
def test_register_boundaries(p, expected):
    assert extract_features(notes((p, 0, 120)), 1).register_ == expected


# ---- rhythm
def test_rhythm_values_reachable():
    assert extract_features(notes((40, 0, 1920)), 1).rhythm == "sustained"
    assert extract_features(notes((40, 0, 959), (40, 480, 959)), 1).rhythm == "straight"
    assert extract_features(notes((40, 0, 120), (40, 480, 120)), 1).rhythm == "straight"
    assert extract_features(notes((40, 0, 120), (40, 240, 120)), 1).rhythm == "syncopated"  # 50 percent
    assert extract_features(drums(kick=[0, 4, 8, 12]), 1).rhythm == "four_on_floor"
    assert extract_features(drums(kick=[0, 8], snare=[4, 12]), 1).rhythm == "straight"
    assert extract_features(drums(kick=[0, 3, 10]), 1).rhythm == "syncopated"


def test_sustained_boundary_is_960():
    assert extract_features(notes((40, 0, 960)), 1).rhythm == "sustained"
    assert extract_features(notes((40, 0, 959)), 1).rhythm == "straight"


def test_syncopation_boundary_is_40_percent():
    five = [(40, 0, 120), (40, 480, 120), (40, 960, 120), (40, 240, 120), (40, 720, 120)]  # 2 of 5 off beat
    assert extract_features(notes(*five), 1).rhythm == "syncopated"
    six = five[:3] + [(40, 1440, 120), (40, 240, 120), (40, 720, 120)]  # 2 of 6 off beat
    assert extract_features(notes(*six), 1).rhythm == "straight"


def test_drum_features_and_empty():
    f = extract_features(drums(kick=[0, 4, 8, 12]), 4)
    assert (f.span, f.register_) == ("none", "none")
    e = extract_features(notes(), 4)
    assert (e.density, e.span, e.register_, e.rhythm) == ("low", "none", "none", "straight")


def test_32_step_drums_need_all_beats_for_four_on_floor():
    assert extract_features(drums(kick=list(range(0, 32, 4)), step_count=32), 2).rhythm == "four_on_floor"
    assert extract_features(drums(kick=[0, 4, 8, 12], step_count=32), 2).rhythm != "four_on_floor"


def test_feature_keys():
    f = extract_features(notes((40, 0, 1920), (60, 0, 1920)), 1, "bass")
    assert feature_keys(f) == ["density=low", "span=wide", "register=mid", "rhythm=sustained"]


@settings(max_examples=100)
@given(
    st.lists(
        st.tuples(st.integers(0, 127), st.integers(0, 1919), st.integers(1, 1920)), max_size=30
    ),
    st.integers(1, 8),
)
def test_features_deterministic_and_enumerated(specs, bars):
    p = notes(*specs)
    a, b = extract_features(p, bars, "melody"), extract_features(p, bars, "melody")
    assert a == b
    assert a.density in ("low", "medium", "high")
    assert all("=" in k for k in feature_keys(a))


# ---- mapping
def test_unit_constants():
    assert steps_to_ticks(1) == 120
    assert steps_to_ticks(16) == 1920


@settings(max_examples=100)
@given(st.integers(0, 127))
def test_steps_ticks_round_trip(step):
    assert ticks_to_steps(steps_to_ticks(step)) == step


def test_note_conversion_and_clamping():
    d = llm_note_to_draft(LlmNote(pitch=40, start_step=2, length_steps=3, velocity=90), 1)
    assert (d.start_tick, d.duration_tick) == (240, 360)
    c = llm_note_to_draft(LlmNote(pitch=40, start_step=14, length_steps=10, velocity=90), 1)
    assert c.start_tick + c.duration_tick == 1920
    c2 = llm_note_to_draft(LlmNote(pitch=40, start_step=99, length_steps=0, velocity=90), 2)
    assert (c2.start_tick, c2.duration_tick) == (31 * 120, 120)
    back = draft_to_llm_note(d)
    assert (back.start_step, back.length_steps) == (2, 3)


def test_drum_conversion():
    p = llm_drums_to_pattern(LlmDrumSteps(kick=[8, 0, 0, 20], snare=[4], closed_hat=[], open_hat=[]), 16)
    assert p.steps.kick == [0, 8] and p.step_count == 16
    assert llm_drums_to_pattern(LlmDrumSteps(kick=[20], snare=[], closed_hat=[], open_hat=[]), 32).steps.kick == [20]


def test_suggestion_id_injectable():
    u = uuid.UUID(int=5)
    assert new_suggestion_id(lambda: u) == "s_" + u.hex
    assert new_suggestion_id() != new_suggestion_id()
