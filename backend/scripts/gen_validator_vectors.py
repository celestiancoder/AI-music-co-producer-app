"""Generate shared/test-vectors/validator.json from the Python Suggestion_Validator.

Run from backend/:  .venv\\Scripts\\python scripts\\gen_validator_vectors.py

The inputs are written here; the `expected` values are computed by running the validator, so never
hand-edit the JSON. Supports Correctness Property 28 (shared vectors), Requirements 9.11, 18.2.
"""

from __future__ import annotations

import json
import sys
from copy import deepcopy
from pathlib import Path
from typing import Any

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from app.ai.features import extract_features, feature_keys  # noqa: E402
from app.ai.validator import validate_suggestions  # noqa: E402
from app.schemas.ai import CompositionSnapshot, Constraints, NoteDraft, NotesPattern  # noqa: E402

OUT = BACKEND.parent / "shared" / "test-vectors" / "validator.json"

# Rules a client can check without the scale, memory or duplicate context.
CLIENT_REASONS = {
    "pitch_range", "velocity_range", "start_negative", "duration_not_positive",
    "outside_loop", "title_length", "plain_description_length", "forbidden_term",
}
CITED_ID = "11111111-1111-4111-8111-111111111111"
UNKNOWN_ID = "22222222-2222-4222-8222-222222222222"
EMPTY = {"kick": [], "snare": [], "closed_hat": [], "open_hat": []}

SNAPSHOT: dict[str, Any] = {
    "snapshotVersion": 1, "bpm": 120, "key": 0, "scale": "major", "loopBars": 4,
    "tracks": [{"type": "chords", "noteCount": 3, "lowestPitch": 60, "highestPitch": 67,
                "avgVelocity": 90, "notesPerBar": 1.0}],
    "chordsPerBar": [["C"], ["C"], ["C"], ["C"]],
    "drumSteps": EMPTY, "missingLayers": ["bass"],
}
CONSTRAINTS: dict[str, Any] = {
    "loopSteps": 64, "candidateLayers": ["bass"], "blockedFeatures": {},
    "allowedCitationIds": [CITED_ID],
}


def bass(**changes: Any) -> dict[str, Any]:
    s: dict[str, Any] = {
        "layer": "bass", "title": "Steady root bass",
        "plainDescription": "A low note on each beat that follows your chords.",
        "rationale": "Your song is at 120 BPM and has no bass yet.",
        "citedDecisionIds": [],
        "notes": [{"pitch": 36, "startStep": 0, "lengthSteps": 4, "velocity": 90},
                  {"pitch": 43, "startStep": 4, "lengthSteps": 4, "velocity": 90}],
        "drumSteps": None,
    }
    s.update(changes)
    return s


def note(**changes: Any) -> dict[str, Any]:
    return bass(notes=[{"pitch": 36, "startStep": 0, "lengthSteps": 4, "velocity": 90, **changes}])


def drums(**lanes: list[int]) -> dict[str, Any]:
    return bass(layer="drums", notes=None, rationale="A drums groove at 120 BPM.",
                drumSteps={**EMPTY, **lanes})


def resp(*suggestions: Any, layer: str = "bass") -> dict[str, Any]:
    return {"schemaVersion": 1, "targetLayer": layer, "suggestions": list(suggestions)}


def many_notes(count: int) -> dict[str, Any]:
    return bass(notes=[{"pitch": 36, "startStep": i, "lengthSteps": 1, "velocity": 90} for i in range(count)])


# (name, response, extra input fields)
CASES: list[tuple[str, dict[str, Any], dict[str, Any]]] = [
    ("valid bass", resp(bass()), {}),
    ("valid drums", resp(drums(kick=[0, 4, 8, 12]), layer="drums"), {}),
    ("valid with allowed citation", resp(bass(citedDecisionIds=[CITED_ID])), {}),
    ("valid two different suggestions", resp(bass(), bass(title="Walking bass", notes=[
        {"pitch": 38, "startStep": 0, "lengthSteps": 2, "velocity": 80}])), {}),
    ("valid at pitch and velocity limits", resp(note(pitch=0, velocity=1)), {}),
    ("valid note ends exactly at loop end", resp(note(startStep=60, lengthSteps=4)), {}),
    ("valid title of 8 words", resp(bass(title="one two three four five six seven eight")), {}),
    ("valid description of 20 words", resp(bass(plainDescription=" ".join(["word"] * 20))), {}),
    ("valid words containing tick and midi substrings", resp(bass(title="Ticket timing bass")), {}),
    ("valid chord tone outside scale", resp(note(pitch=39)), {"snapshotChords": [["Cm"], ["C"], ["C"], ["C"]]}),
    ("valid scale fit 9 of 10 notes", resp(bass(notes=[
        *[{"pitch": 36, "startStep": i, "lengthSteps": 1, "velocity": 90} for i in range(9)],
        {"pitch": 37, "startStep": 9, "lengthSteps": 1, "velocity": 90}])), {}),
    ("schema missing title", resp({k: v for k, v in bass().items() if k != "title"}, bass()), {}),
    ("schema not a response", {"nonsense": 1}, {}),
    ("too many suggestions", resp(*[note(pitch=36 + i) for i in range(11)]), {}),
    ("layer mismatch", resp(bass(layer="melody")), {}),
    ("pattern shape missing notes", resp(bass(notes=None)), {}),
    ("pitch above 127", resp(note(pitch=132)), {}),
    ("pitch below 0", resp(note(pitch=-12)), {}),
    ("velocity above 127", resp(note(velocity=128)), {}),
    ("velocity zero", resp(note(velocity=0)), {}),
    ("start negative", resp(note(startStep=-1)), {}),
    ("duration zero", resp(note(lengthSteps=0)), {}),
    ("duration negative", resp(note(lengthSteps=-3)), {}),
    ("note runs past loop end", resp(note(startStep=62, lengthSteps=4)), {}),
    ("note starts at loop end", resp(note(startStep=64)), {}),
    ("drum step outside pattern", resp(drums(kick=[16]), layer="drums"), {}),
    ("scale fit failure", resp(note(pitch=37)), {}),
    ("rationale over 60 words", resp(bass(rationale="Your song is at 120 BPM " + "word " * 60)), {}),
    ("rationale empty", resp(bass(rationale="")), {}),
    ("title empty", resp(bass(title="")), {}),
    ("title 9 words", resp(bass(title="one two three four five six seven eight nine")), {}),
    ("description blank", resp(bass(plainDescription=" ")), {}),
    ("description 21 words", resp(bass(plainDescription=" ".join(["word"] * 21))), {}),
    ("forbidden word midi in title", resp(bass(title="Midi bass line")), {}),
    ("forbidden word tick in description", resp(bass(plainDescription="Plays one note per TICK.")), {}),
    ("rationale cites nothing", resp(bass(rationale="This sounds nice and fits well.")), {}),
    ("citation not allowed", resp(bass(citedDecisionIds=[UNKNOWN_ID])), {}),
    ("duplicate pattern", resp(bass(), bass(title="Another title")), {}),
    ("blocked feature density high", resp(many_notes(40)),
     {"memoryBlocked": {"bass": ["density=high"]}}),
    ("blocked feature for other layer is ignored", resp(many_notes(40)),
     {"memoryBlocked": {"drums": ["density=high"]}}),
    ("several reasons at once", resp(bass(title="", notes=[
        {"pitch": 200, "startStep": 0, "lengthSteps": 4, "velocity": 0}], rationale="nothing here")), {}),
]


def features_fn(suggestion: Any, snapshot: CompositionSnapshot) -> set[str]:
    """Features used for blocked_feature vectors: notes converted to ticks, then extract_features."""
    notes = [NoteDraft(pitch=n.pitch, start_tick=n.start_step * 120, duration_tick=max(n.length_steps, 1) * 120,
                       velocity=n.velocity) for n in suggestion.notes or []]
    pattern = NotesPattern(kind="notes", notes=notes)
    return set(feature_keys(extract_features(pattern, snapshot.loop_bars, suggestion.layer)))


def run_case(inp: dict[str, Any]) -> list[dict[str, Any]]:
    snapshot = CompositionSnapshot.model_validate(inp["snapshot"])
    constraints = Constraints.model_validate(inp["constraints"])
    blocked = {k: set(v) for k, v in inp.get("memoryBlocked", {}).items()}
    verdicts = validate_suggestions(inp["response"], snapshot, constraints, blocked, features_fn)
    return [{"index": v.index, "accepted": v.accepted, "reasons": list(v.reasons)} for v in verdicts]


def build() -> dict[str, Any]:
    vectors = []
    for name, response, extra in CASES:
        snapshot = deepcopy(SNAPSHOT)
        if "snapshotChords" in extra:
            snapshot["chordsPerBar"] = extra["snapshotChords"]
        inp: dict[str, Any] = {"snapshot": snapshot, "constraints": deepcopy(CONSTRAINTS), "response": response}
        if "memoryBlocked" in extra:
            inp["memoryBlocked"] = extra["memoryBlocked"]
        expected = run_case(inp)
        reasons = {r for e in expected for r in e["reasons"]}
        scope = "both" if reasons <= CLIENT_REASONS and "memoryBlocked" not in inp else "server"
        vectors.append({"name": name, "scope": scope, "input": inp, "expected": expected})
    return {
        "description": "Suggestion_Validator verdicts. Generated by backend/scripts/gen_validator_vectors.py. "
        "scope 'both' cases only fail rules a client can check (pitch, velocity, start, duration, loop, "
        "title/description words, forbidden words).",
        "vectors": vectors,
    }


if __name__ == "__main__":
    OUT.write_text(json.dumps(build(), indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {OUT}")
