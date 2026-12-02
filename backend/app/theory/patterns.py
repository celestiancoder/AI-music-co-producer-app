"""Pattern library for the Rule_Based_Provider (design.md: "Rule-based provider scoring").

Pure data and pure functions. Nothing here imports UI, audio, network, database or app.ai code.
Time is in 16th steps (1 bar = 16 steps). The provider converts steps to ticks later.

Every pattern describes ONE bar. Pitched patterns are built for a key and scale, so every pitch
is in key:
* bass follows the chord root of each bar (taken from `chords_per_bar`), or the key root when the
  song has no chords yet.
* chords are diatonic triads of the key (a four-chord loop, one chord per bar).
* melody uses only notes of the scale.

`tags` are the feature keys (see ai/features.py, for example "density=low") that the pattern ALWAYS
has, whatever the key. Span is not declared because it depends on the chords of the song. The
tests check that every declared tag matches what `extract_features` computes.

Voicing windows keep the register stable in every key:
bass roots are MIDI 31..42, chord roots 53..64 and the melody tonic 60..71.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import NamedTuple

from app.theory.chords import PITCH_CLASS_NAMES, diatonic_triad
from app.theory.scales import SCALE_INTERVALS

STEPS_PER_BAR = 16
BASS_ROOT_FLOOR = 31
CHORD_ROOT_FLOOR = 53
MELODY_TONIC_FLOOR = 60

# One chord per bar, as scale degrees (0 = I). The loop repeats when it has more bars.
PROGRESSIONS: dict[str, tuple[int, ...]] = {
    "major": (0, 4, 5, 3),
    "natural_minor": (0, 5, 2, 6),
}

DRUM_LANE_NAMES = ("kick", "snare", "closed_hat", "open_hat")


class PitchedNote(NamedTuple):
    pitch: int
    start_step: int
    length_steps: int
    velocity: int


# (start_step, length_steps, role, velocity). Roles:
#   bass:    "root", "fifth"
#   chords:  "chord" (all three tones), "t0", "t1", "t2" (single tones of the triad)
#   melody:  "d0", "d1", ... (scale degree, counted from the key note, d7 is the octave)
Event = tuple[int, int, str, int]


@dataclass(frozen=True)
class PatternSpec:
    id: str
    layer: str  # "drums" | "bass" | "chords" | "melody"
    title: str  # 1..8 words
    description: str  # 1..20 words, plain language
    rationale: str  # template, see RATIONALE_FIELDS
    tags: tuple[str, ...]  # feature keys this pattern always has
    weight: float = 1.0  # base preference
    energy: int = 3  # 1 (calm) .. 5 (busy), compared with the tempo of the song
    bpm_range: tuple[int, int] | None = None  # tempo range where the pattern fits especially well
    drums: tuple[tuple[str, tuple[int, ...]], ...] = ()  # for layer "drums": lane -> steps in one bar
    events: tuple[Event, ...] = ()  # for pitched layers


# Placeholders a rationale template may use. {Song} is {song} with a capital first letter.
RATIONALE_FIELDS = ("bpm", "key", "scale", "song", "Song")


def _drums(
    kick: tuple[int, ...] = (),
    snare: tuple[int, ...] = (),
    closed_hat: tuple[int, ...] = (),
    open_hat: tuple[int, ...] = (),
) -> tuple[tuple[str, tuple[int, ...]], ...]:
    return (("kick", kick), ("snare", snare), ("closed_hat", closed_hat), ("open_hat", open_hat))


_EVEN = tuple(range(0, 16, 2))

DRUM_PATTERNS: tuple[PatternSpec, ...] = (
    PatternSpec(
        id="drums_four_on_floor", layer="drums", energy=3, bpm_range=(112, 200),
        title="Steady four-on-the-floor beat",
        description="A kick drum on every beat, a clap on two and four, and light hi-hats.",
        rationale="{Song} runs at {bpm} BPM in {key} {scale}, so a kick on every beat gives it a steady, danceable pulse.",
        tags=("density=medium", "rhythm=four_on_floor"),
        drums=_drums(kick=(0, 4, 8, 12), snare=(4, 12), closed_hat=(2, 6, 10, 14)),
    ),
    PatternSpec(
        id="drums_backbeat", layer="drums", energy=3,
        title="Classic backbeat",
        description="Kick, snare and steady hi-hats in the most familiar rhythm.",
        rationale="At {bpm} BPM, the familiar kick and snare pattern gives {song} a solid base in {key} {scale}.",
        tags=("density=medium", "rhythm=straight"),
        drums=_drums(kick=(0, 8, 10), snare=(4, 12), closed_hat=_EVEN),
    ),
    PatternSpec(
        id="drums_half_time", layer="drums", energy=2, bpm_range=(40, 95),
        title="Laid-back half-time groove",
        description="The snare lands once per bar, so the beat feels slow and heavy.",
        rationale="{Song} is at {bpm} BPM in {key} {scale}. A slow snare makes the beat feel relaxed and heavy.",
        tags=("density=low", "rhythm=straight"),
        drums=_drums(kick=(0, 10), snare=(8,), closed_hat=(0, 4, 8, 12)),
    ),
    PatternSpec(
        id="drums_sparse", layer="drums", energy=1, weight=0.8,
        title="Simple minimal beat",
        description="Just kick and snare, leaving lots of room for the other parts.",
        rationale="A simple beat leaves room for {song} at {bpm} BPM in {key} {scale} to stand out.",
        tags=("density=low", "rhythm=straight"),
        drums=_drums(kick=(0, 8), snare=(4, 12)),
    ),
    PatternSpec(
        id="drums_syncopated", layer="drums", energy=4,
        title="Bouncy off-beat groove",
        description="Kicks that land between the beats make the groove feel bouncy.",
        rationale="At {bpm} BPM in {key} {scale}, kicks between the beats give {song} a bouncy feel.",
        tags=("density=medium", "rhythm=syncopated"),
        drums=_drums(kick=(0, 3, 6, 10), snare=(4, 12), closed_hat=_EVEN),
    ),
    PatternSpec(
        id="drums_busy_hats", layer="drums", energy=5, weight=0.8,
        title="Busy hi-hat groove",
        description="Fast hi-hats on almost every step add energy and keep things moving.",
        rationale="Busy hi-hats add energy at {bpm} BPM in {key} {scale} and keep {song} moving.",
        tags=("density=high", "rhythm=syncopated"),
        drums=_drums(
            kick=(0, 6, 10), snare=(4, 12),
            closed_hat=(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15), open_hat=(14,),
        ),
    ),
)

BASS_PATTERNS: tuple[PatternSpec, ...] = (
    PatternSpec(
        id="bass_root_only", layer="bass", energy=1,
        title="Slow, steady bass line",
        description="One long low note per bar that follows the chord underneath.",
        rationale="{Song} is in {key} {scale} at {bpm} BPM. One long low note per bar anchors the harmony.",
        tags=("density=low", "register=low", "rhythm=sustained"),
        events=((0, 16, "root", 100),),
    ),
    PatternSpec(
        id="bass_root_fifth", layer="bass", energy=2,
        title="Low pulse with a lift",
        description="Low notes on every beat that jump up once per bar.",
        rationale="At {bpm} BPM in {key} {scale}, a steady low pulse supports {song} and the jump adds a little movement.",
        tags=("density=low", "register=low", "rhythm=straight"),
        events=((0, 4, "root", 100), (4, 4, "root", 90), (8, 4, "fifth", 95), (12, 4, "root", 90)),
    ),
    PatternSpec(
        id="bass_eighth_pulse", layer="bass", energy=3,
        title="Steady driving bass",
        description="Short low notes that keep a constant drive under the song.",
        rationale="A constant low drive suits {song} at {bpm} BPM in {key} {scale} and keeps the energy up.",
        tags=("density=medium", "register=low", "rhythm=syncopated"),
        events=tuple((s, 2, "root", 100 if s % 4 == 0 else 85) for s in _EVEN),
    ),
    PatternSpec(
        id="bass_syncopated", layer="bass", energy=3,
        title="Bouncy off-beat bass",
        description="Low notes that land between the beats for a bouncy feel.",
        rationale="At {bpm} BPM in {key} {scale}, off-beat low notes make {song} groove.",
        tags=("density=medium", "register=low", "rhythm=syncopated"),
        events=((0, 3, "root", 100), (3, 3, "root", 90), (6, 2, "root", 85), (10, 2, "fifth", 90), (12, 4, "root", 95)),
    ),
    PatternSpec(
        id="bass_running", layer="bass", energy=5, weight=0.8,
        title="Busy running bass",
        description="A fast stream of low notes that adds lots of energy.",
        rationale="A fast low line adds energy to {song} at {bpm} BPM in {key} {scale}.",
        tags=("density=high", "register=low", "rhythm=syncopated"),
        events=tuple((s, 1, "root", 100 if s % 4 == 0 else 80) for s in range(16)),
    ),
)

CHORD_PATTERNS: tuple[PatternSpec, ...] = (
    PatternSpec(
        id="chords_sustained", layer="chords", energy=1,
        title="Smooth four-chord loop",
        description="One long chord per bar that gives the song a warm base.",
        rationale="A four-chord loop in {key} {scale} fits {song} at {bpm} BPM and gives it harmony.",
        tags=("density=low", "register=mid", "rhythm=sustained"),
        events=((0, 16, "chord", 80),),
    ),
    PatternSpec(
        id="chords_half", layer="chords", energy=2,
        title="Gentle two-hit chords",
        description="Each chord is played twice per bar for a soft, steady feel.",
        rationale="Chords from {key} {scale} played twice per bar suit {song} at {bpm} BPM.",
        tags=("density=low", "register=mid", "rhythm=sustained"),
        events=((0, 8, "chord", 80), (8, 8, "chord", 70)),
    ),
    PatternSpec(
        id="chords_arpeggio", layer="chords", energy=3,
        title="Flowing broken chords",
        description="The notes of each chord are played one after another.",
        rationale="Broken chords in {key} {scale} add motion to {song} at {bpm} BPM.",
        tags=("density=medium", "register=mid", "rhythm=syncopated"),
        events=tuple((s, 2, role, 80 if s % 4 == 0 else 70)
                     for s, role in zip(_EVEN, ("t0", "t1", "t2", "t1") * 2)),
    ),
    PatternSpec(
        id="chords_offbeat", layer="chords", energy=4,
        title="Off-beat chord stabs",
        description="Short chord hits between the beats give the song a bounce.",
        rationale="Short chord hits between the beats give {song} a bounce at {bpm} BPM in {key} {scale}.",
        tags=("density=medium", "register=mid", "rhythm=syncopated"),
        events=tuple((s, 2, "chord", 80) for s in (2, 6, 10, 14)),
    ),
)

MELODY_PATTERNS: tuple[PatternSpec, ...] = (
    PatternSpec(
        id="melody_motif", layer="melody", energy=2,
        title="Simple singable tune",
        description="Four easy notes per bar that are simple to remember.",
        rationale="A simple tune using only {key} {scale} notes sits on top of {song} at {bpm} BPM.",
        tags=("density=low", "rhythm=straight"),
        events=((0, 4, "d0", 90), (4, 4, "d2", 85), (8, 4, "d4", 90), (12, 4, "d2", 80)),
    ),
    PatternSpec(
        id="melody_long", layer="melody", energy=1,
        title="Slow floating melody",
        description="Two long notes per bar that leave plenty of space.",
        rationale="Long notes from {key} {scale} leave space around {song} at {bpm} BPM.",
        tags=("density=low", "rhythm=sustained"),
        events=((0, 8, "d4", 90), (8, 8, "d2", 85)),
    ),
    PatternSpec(
        id="melody_run", layer="melody", energy=4,
        title="Lively stepping melody",
        description="Quick notes that walk up and down the scale.",
        rationale="A quick scale-based line in {key} {scale} brings life to {song} at {bpm} BPM.",
        tags=("density=medium", "rhythm=syncopated"),
        events=tuple((s, 2, f"d{d}", 90 if s % 4 == 0 else 80)
                     for s, d in zip(_EVEN, (0, 1, 2, 3, 4, 3, 2, 1))),
    ),
)

_LIBRARY: dict[str, tuple[PatternSpec, ...]] = {
    "drums": DRUM_PATTERNS,
    "bass": BASS_PATTERNS,
    "chords": CHORD_PATTERNS,
    "melody": MELODY_PATTERNS,
}
ALL_PATTERNS: tuple[PatternSpec, ...] = tuple(p for ps in _LIBRARY.values() for p in ps)


def patterns_for_layer(layer: str) -> tuple[PatternSpec, ...]:
    return _LIBRARY.get(layer, ())


def get_pattern(pattern_id: str) -> PatternSpec:
    for p in ALL_PATTERNS:
        if p.id == pattern_id:
            return p
    raise KeyError(pattern_id)


# --------------------------------------------------------------------------- building


def drum_steps(spec: PatternSpec) -> dict[str, list[int]]:
    """Active steps (0..15) per lane for one bar."""
    if spec.layer != "drums":
        raise ValueError("not a drum pattern")
    out: dict[str, list[int]] = {lane: [] for lane in DRUM_LANE_NAMES}
    for lane, steps in spec.drums:
        out[lane] = sorted(set(steps))
    return out


def parse_chord_name(name: str) -> tuple[int, int] | None:
    """Chord name such as 'C', 'Am', 'F#dim' -> (root pitch class, fifth interval in semitones).

    Returns None for a name this library does not know.
    """
    for pc, pc_name in sorted(enumerate(PITCH_CLASS_NAMES), key=lambda p: -len(p[1])):
        if name.startswith(pc_name):
            fifth = {"": 7, "m": 7, "dim": 6}.get(name[len(pc_name):])
            if fifth is not None:
                return pc, fifth
    return None


def bass_roots(key: int, chords_per_bar: list[list[str]]) -> list[tuple[int, int]]:
    """(root pitch class, fifth interval) for each bar.

    A bar uses its first known chord. A bar without a chord keeps the previous bar's chord, and
    leading empty bars use the first chord found. With no chords at all every bar uses the key
    note and its fifth.
    """
    found: list[tuple[int, int] | None] = []
    for bar in chords_per_bar:
        found.append(next((c for c in map(parse_chord_name, bar) if c is not None), None))
    known = [c for c in found if c is not None]
    if not known:
        return [(key % 12, 7)] * len(chords_per_bar)
    out: list[tuple[int, int]] = []
    last = known[0]
    for c in found:
        last = c if c is not None else last
        out.append(last)
    return out


def _window_pitch(pc: int, floor: int) -> int:
    """The pitch with pitch class `pc` in floor..floor+11."""
    return floor + ((pc - floor) % 12)


def build_notes(
    spec: PatternSpec,
    key: int,
    scale: str,
    loop_bars: int,
    chords_per_bar: list[list[str]] | None = None,
) -> list[PitchedNote]:
    """Realize a pitched pattern over `loop_bars` bars. Every pitch is in key (or a chord tone)."""
    if spec.layer == "drums":
        raise ValueError("drum patterns have no notes")
    if loop_bars < 1:
        raise ValueError("loop_bars must be at least 1")
    notes: list[PitchedNote] = []
    if spec.layer == "bass":
        given = list(chords_per_bar or [])[:loop_bars]
        roots = bass_roots(key, given + [[] for _ in range(loop_bars - len(given))])
        for bar in range(loop_bars):
            root_pc, fifth = roots[bar]
            root = _window_pitch(root_pc, BASS_ROOT_FLOOR)
            for start, length, role, vel in spec.events:
                pitch = root + (fifth if role == "fifth" else 0)
                notes.append(PitchedNote(pitch, bar * STEPS_PER_BAR + start, length, vel))
    elif spec.layer == "chords":
        prog = PROGRESSIONS[scale]
        for bar in range(loop_bars):
            tri = diatonic_triad(key, scale, prog[bar % len(prog)])
            root = _window_pitch(tri.root, CHORD_ROOT_FLOOR)
            tones = (root, root + (tri.tones[1] - tri.tones[0]) % 12, root + (tri.tones[2] - tri.tones[0]) % 12)
            for start, length, role, vel in spec.events:
                chosen = tones if role == "chord" else (tones[int(role[1:])],)
                for pitch in chosen:
                    notes.append(PitchedNote(pitch, bar * STEPS_PER_BAR + start, length, vel))
    elif spec.layer == "melody":
        offsets = SCALE_INTERVALS[scale]
        tonic = _window_pitch(key, MELODY_TONIC_FLOOR)
        for bar in range(loop_bars):
            for start, length, role, vel in spec.events:
                d = int(role[1:])
                pitch = tonic + offsets[d % 7] + 12 * (d // 7)
                notes.append(PitchedNote(pitch, bar * STEPS_PER_BAR + start, length, vel))
    else:
        raise ValueError(f"unknown layer {spec.layer!r}")
    return notes


def events_per_bar(spec: PatternSpec) -> int:
    """How many notes (or drum hits) one bar of the pattern has. Chords count each tone."""
    if spec.layer == "drums":
        return sum(len(set(steps)) for _, steps in spec.drums)
    if spec.layer == "chords":
        return sum(3 if role == "chord" else 1 for _, _, role, _ in spec.events)
    return len(spec.events)
