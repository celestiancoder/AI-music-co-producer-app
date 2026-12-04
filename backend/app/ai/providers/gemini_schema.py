"""The response schema sent to Gemini: a lean, hand-written mirror of the ``LlmOutput`` contract.

Gemini compiles the schema into a state machine with size limits. ``minItems``/``maxItems`` copy the item
schema once per counted position, and numeric bounds, optional properties and ``anyOf`` branches add more
states. A schema with ``maxItems`` 64 on notes inside ``maxItems`` 3 on suggestions was rejected live with
"too many states for serving". So this schema uses only ``type`` (a ``[type, "null"]`` list for nullable
fields), ``properties``, ``required`` (every property, at every level), ``items``, ``enum`` (the short layer
names and ``schemaVersion`` 1) and short ``description`` strings.

All limits (counts, ranges, word limits) are written in the descriptions and the prompt, and are checked in
code after generation: Pydantic (``LlmOutput``) and then the Suggestion_Validator. The schema is built per
request so the descriptions can carry this request's numbers. Property names are the contract's wire
aliases; tests check that valid ``LlmOutput`` JSON fits this schema.
"""
from __future__ import annotations

from typing import Any

from app.schemas.ai import LAYERS, STEPS_PER_BAR, Constraints
from app.schemas.project import DRUM_LANES


def _text(description: str) -> dict[str, Any]:
    return {"type": "string", "description": description}


def _int(description: str) -> dict[str, Any]:
    return {"type": "integer", "description": description}


def _object(properties: dict[str, Any], *, nullable: bool = False, description: str = "") -> dict[str, Any]:
    """An object whose properties are all required (nullable rather than optional: fewer states)."""
    node: dict[str, Any] = {
        "type": ["object", "null"] if nullable else "object",
        "properties": properties,
        "required": list(properties),
    }
    if description:
        node["description"] = description
    return node


def build_response_schema(constraints: Constraints) -> dict[str, Any]:
    """The schema for one request. Limits live in descriptions only; the validator enforces them."""
    c = constraints
    layers = [c.forced_layer] if c.forced_layer else list(c.candidate_layers) or list(LAYERS)
    (lo_pitch, hi_pitch), (lo_vel, hi_vel) = c.pitch_range, c.velocity_range

    note = _object({
        "pitch": _int(f"MIDI pitch {lo_pitch}-{hi_pitch}."),
        "startStep": _int(f"Start step 0-{c.loop_steps - 1}."),
        "lengthSteps": _int(f"Length in steps, at least 1. startStep + lengthSteps <= {c.loop_steps}."),
        "velocity": _int(f"Loudness {lo_vel}-{hi_vel}."),
    })
    lanes = {lane: {"type": "array", "items": {"type": "integer"},
                    "description": f"Step numbers 0-{STEPS_PER_BAR - 1}."} for lane in DRUM_LANES}
    n_ids = len(c.allowed_citation_ids)
    cited = (f"0 to {n_ids} ids copied from constraints.allowedCitationIds." if n_ids
             else "Always empty: nothing to cite.")

    suggestion = _object({
        "layer": {"type": "string", "enum": layers, "description": "Same as targetLayer."},
        "title": _text(f"1-{c.max_title_words} plain words, no 'MIDI' or 'tick'."),
        "plainDescription": _text(f"1-{c.max_plain_description_words} plain words, no 'MIDI' or 'tick'."),
        "rationale": _text(f"1-{c.max_rationale_words} words. Name a song value (BPM, key, scale or track)."),
        "citedDecisionIds": {"type": "array", "items": {"type": "string"}, "description": cited},
        "notes": {
            "type": ["array", "null"],
            "items": note,
            "description": f"Bass, chords or melody: notes inside the {c.loop_steps}-step loop. Null for drums.",
        },
        "drumSteps": _object(lanes, nullable=True, description="Drums only: one bar that repeats. Null otherwise."),
    })
    return _object({
        "schemaVersion": {"type": "integer", "enum": [1], "description": "Always 1."},
        "targetLayer": {"type": "string", "enum": layers, "description": "One layer for the whole reply."},
        "suggestions": {
            "type": "array",
            "items": suggestion,
            "description": f"1 to {c.max_suggestions} different ideas, all for targetLayer.",
        },
    })
