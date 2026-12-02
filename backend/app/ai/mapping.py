"""Unit conversion between the LLM's 16th-step units and ticks (Req 10.11, 11.1).

1 step = 120 ticks, 1 bar = 16 steps = 1920 ticks. All arithmetic is integer, so conversions are exact.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Iterable

from app.schemas.ai import (
    STEPS_PER_BAR,
    TICKS_PER_STEP,
    DrumLaneSteps,
    DrumsPattern,
    LlmDrumSteps,
    LlmNote,
    NoteDraft,
)

__all__ = [
    "STEPS_PER_BAR",
    "TICKS_PER_STEP",
    "steps_to_ticks",
    "ticks_to_steps",
    "llm_note_to_draft",
    "llm_notes_to_drafts",
    "draft_to_llm_note",
    "llm_drums_to_pattern",
    "new_suggestion_id",
]


def steps_to_ticks(step: int) -> int:
    return step * TICKS_PER_STEP


def ticks_to_steps(tick: int) -> int:
    """Inverse of steps_to_ticks. Ticks inside a step round down to the step start."""
    return tick // TICKS_PER_STEP


def llm_note_to_draft(note: LlmNote, loop_bars: int) -> NoteDraft:
    """Convert one note, clamping start and length so the note stays inside the loop."""
    loop_steps = STEPS_PER_BAR * loop_bars
    start = min(max(note.start_step, 0), loop_steps - 1)
    length = min(max(note.length_steps, 1), loop_steps - start)
    return NoteDraft(
        pitch=note.pitch,
        start_tick=steps_to_ticks(start),
        duration_tick=steps_to_ticks(length),
        velocity=note.velocity,
    )


def llm_notes_to_drafts(notes: Iterable[LlmNote], loop_bars: int) -> list[NoteDraft]:
    return [llm_note_to_draft(n, loop_bars) for n in notes]


def draft_to_llm_note(note: NoteDraft) -> LlmNote:
    """For rule-based providers and refinement input. Length is at least 1 step."""
    return LlmNote(
        pitch=note.pitch,
        start_step=ticks_to_steps(note.start_tick),
        length_steps=max(1, ticks_to_steps(note.duration_tick)),
        velocity=note.velocity,
    )


def llm_drums_to_pattern(drums: LlmDrumSteps, step_count: int = 16) -> DrumsPattern:
    """Drum steps become sorted, unique indices inside 0..step_count-1 (out-of-range steps are dropped)."""
    if step_count not in (16, 32):
        raise ValueError("step_count must be 16 or 32")

    def clean(steps: list[int]) -> list[int]:
        return sorted({s for s in steps if 0 <= s < step_count})

    return DrumsPattern(
        kind="drums",
        step_count=step_count,  # type: ignore[arg-type]
        steps=DrumLaneSteps(
            kick=clean(drums.kick),
            snare=clean(drums.snare),
            closed_hat=clean(drums.closed_hat),
            open_hat=clean(drums.open_hat),
        ),
    )


def new_suggestion_id(uuid_factory: Callable[[], uuid.UUID] = uuid.uuid4) -> str:
    """Server-side suggestion id: 's_' plus 32 hex chars. The factory is injectable for tests."""
    return f"s_{uuid_factory().hex}"
