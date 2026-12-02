"""AI wire models and the LLM contract (design.md: "Defining the LLM interface").

Two groups live here:

* Wire models for /ai/* routes (camelCase JSON): CompositionSnapshot, Suggestion,
  AiRecommendRequest, AiRefineRequest, AiFeedbackRequest, AiRecommendResponse, ...
* The LLM contract the prompts are written against: LlmInput (what the model reads) and
  LlmOutput (what it must return). Time there is in 16th-note steps (1 step = 120 ticks).

Per-suggestion word limits (title, plainDescription, rationale) are deliberately NOT Field
constraints. The Suggestion_Validator rejects them one suggestion at a time with a reason code,
so one bad string never turns the whole response into a 422.
"""

from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel
from pydantic.json_schema import models_json_schema

from app.schemas.project import DRUM_LANES, DrumLane, ScaleId, TrackType

Layer = Literal["drums", "bass", "chords", "melody"]
LAYERS: tuple[str, ...] = ("drums", "bass", "chords", "melody")
Outcome = Literal["accepted", "rejected", "refined", "modified"]

STEPS_PER_BAR = 16
TICKS_PER_STEP = 120
MAX_SNAPSHOT_TRACKS = 16
# Same guard as frontend SNAPSHOT_MAX_CHARS (about 3,000 tokens; the limit is 4,000, Req 7.11).
SNAPSHOT_MAX_CHARS = 12_000
MAX_INSTRUCTION_CHARS = 200


class Model(BaseModel):
    """Base for all AI models: camelCase on the wire, unknown fields rejected."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


def _d(text: str, **kw: Any) -> Any:
    return Field(description=text, **kw)


class FallbackCause(str, Enum):
    """Machine-readable reason the primary provider was not used (Req 10.8)."""

    network_error = "network_error"
    rate_limited = "rate_limited"
    timeout = "timeout"
    schema_invalid = "schema_invalid"
    safety_block = "safety_block"
    empty_candidates = "empty_candidates"


# --------------------------------------------------------------------------- snapshot


class DrumLaneSteps(Model):
    """Active step indices for each of the four drum lanes. Lane keys stay snake_case on the wire."""

    model_config = ConfigDict(alias_generator=None, populate_by_name=True, extra="forbid")

    kick: list[int] = _d("Active step indices of the kick lane.")
    snare: list[int] = _d("Active step indices of the snare lane.")
    closed_hat: list[int] = _d("Active step indices of the closed hi-hat lane.")
    open_hat: list[int] = _d("Active step indices of the open hi-hat lane.")


class SnapshotTrack(Model):
    """Summary of one track. Never carries a name or other free text (Req 7.10)."""

    type: TrackType = _d("Track type.")
    note_count: Annotated[int, Field(ge=0)] = _d("Number of notes in the track.")
    lowest_pitch: int | None = _d("Lowest MIDI pitch 0..127, or null when noteCount is 0.", ge=0, le=127)
    highest_pitch: int | None = _d("Highest MIDI pitch 0..127, or null when noteCount is 0.", ge=0, le=127)
    avg_velocity: int | None = _d("Rounded average velocity 0..127, or null when noteCount is 0.", ge=0, le=127)
    notes_per_bar: Annotated[float, Field(ge=0)] = _d("Average number of notes per bar.")

    @model_validator(mode="after")
    def _null_stats_only_when_empty(self) -> "SnapshotTrack":
        stats = (self.lowest_pitch, self.highest_pitch, self.avg_velocity)
        if self.note_count == 0 and any(s is not None for s in stats):
            raise ValueError("lowestPitch, highestPitch and avgVelocity must be null when noteCount is 0")
        if self.note_count > 0 and any(s is None for s in stats):
            raise ValueError("lowestPitch, highestPitch and avgVelocity are required when there are notes")
        return self


class CompositionSnapshot(Model):
    """Compact structured summary of the song. Server re-validation of the client snapshot (Req 7.7)."""

    snapshot_version: Literal[1] = _d("Snapshot format version. Always 1.")
    bpm: int = _d("Tempo in beats per minute, 40..240.", ge=40, le=240)
    key: int = _d("Key as a pitch class, 0=C ... 11=B.", ge=0, le=11)
    scale: ScaleId = _d("Scale id.")
    loop_bars: int = _d("Loop length in bars, 1..8.", ge=1, le=8)
    tracks: list[SnapshotTrack] = _d("One summary per track, at most 16.", max_length=MAX_SNAPSHOT_TRACKS)
    chords_per_bar: list[list[str]] = _d(
        "One entry per bar (length equals loopBars) listing detected chord names. Empty list for a bar with no chord."
    )
    drum_steps: DrumLaneSteps = _d(
        "Active drum steps per lane, expanded across the whole loop. Ascending, unique, 0..16*loopBars-1."
    )
    missing_layers: list[Layer] = _d("Layers with no notes yet. Unique.")

    @model_validator(mode="after")
    def _structure(self) -> "CompositionSnapshot":
        if len(self.chords_per_bar) != self.loop_bars:
            raise ValueError("chordsPerBar must have one entry per bar")
        if any(not c for bar in self.chords_per_bar for c in bar):
            raise ValueError("chord names must be non-empty")
        max_step = STEPS_PER_BAR * self.loop_bars - 1
        for lane in DRUM_LANES:
            steps: list[int] = getattr(self.drum_steps, lane)
            if any(s < 0 or s > max_step for s in steps):
                raise ValueError(f"drumSteps.{lane}: steps must be from 0 to {max_step}")
            if any(b <= a for a, b in zip(steps, steps[1:])):
                raise ValueError(f"drumSteps.{lane}: steps must be ascending and unique")
        if len(set(self.missing_layers)) != len(self.missing_layers):
            raise ValueError("missingLayers must be unique")
        if len(self.model_dump_json(by_alias=True)) > SNAPSHOT_MAX_CHARS:
            raise ValueError("The song summary is too large")
        return self


# --------------------------------------------------------------------------- patterns and suggestions


class NoteDraft(Model):
    """A note in ticks (480 per quarter note), without an id."""

    pitch: int = _d("MIDI pitch 0..127.")
    start_tick: int = _d("Start in ticks from loop start, >= 0.")
    duration_tick: int = _d("Length in ticks, >= 1.")
    velocity: int = _d("Velocity 1..127.")


class NotesPattern(Model):
    """Candidate for bass, chords or melody: notes in ticks inside the loop."""

    kind: Literal["notes"] = _d("Discriminator. Always 'notes'.")
    notes: list[NoteDraft] = _d("Notes in ticks.")


class DrumsPattern(Model):
    """Candidate for drums: active step indices per lane, repeated every bar."""

    kind: Literal["drums"] = _d("Discriminator. Always 'drums'.")
    step_count: Literal[16, 32] = _d("Steps in one pattern repetition.")
    steps: DrumLaneSteps = _d("Active step indices per lane.")


CandidatePattern = Annotated[NotesPattern | DrumsPattern, Field(discriminator="kind")]


class Suggestion(Model):
    """One recommendation as shown in the UI. Word limits are checked by the Suggestion_Validator."""

    id: str = _d("Suggestion id assigned by the server (UUID string).")
    layer: Layer = _d("Layer this suggestion targets.")
    title: str = _d("Plain title, 1..8 words, no 'MIDI' or 'tick'. Checked by the validator, not by a length rule.")
    plain_description: str = _d(
        "What the pattern does for the song, 1..20 words, no 'MIDI' or 'tick'. Checked by the validator."
    )
    rationale: str = _d("Why this fits the song, 1..60 words, cites a snapshot value. Checked by the validator.")
    cited_decision_ids: list[UUID] = _d("Past decisions this suggestion draws on.", default_factory=list)
    pattern: CandidatePattern = _d("The candidate pattern in ticks or drum steps.")
    provider: Literal["gemini", "rule_based"] = _d("Which provider produced this suggestion.")


# --------------------------------------------------------------------------- decision memory


class PatternFeatures(Model):
    """Coarse description of a pattern, used for decision memory (computed by the server)."""

    density: Literal["low", "medium", "high"] = _d("How many notes or hits compared with the loop length.")
    span: Literal["none", "narrow", "medium", "wide"] = _d("Pitch span of the notes.")
    register_: Literal["none", "low", "mid", "high"] = Field(alias="register", description="Where the notes sit in pitch.")
    rhythm: Literal["sustained", "straight", "syncopated", "four_on_floor"] = _d("Rhythm feel.")


class RecentDecision(Model):
    """One recent decision as shown to the model and in the memory summary."""

    id: UUID = _d("Decision id. May be cited when it is in constraints.allowedCitationIds.")
    layer: Layer = _d("Layer of the decision.")
    outcome: Outcome = _d("What the user did with the suggestion.")
    features: PatternFeatures = _d("Features of the suggested pattern.")
    created_at: datetime = _d("When the decision was recorded.")


class DecisionMemorySummary(Model):
    """Aggregated decision history for one project (Req 9)."""

    counts_by_layer: dict[Layer, dict[Outcome, int]] = _d("Number of decisions per layer and outcome.")
    feature_stats: dict[Layer, dict[str, dict[Outcome, int]]] = _d(
        "Per layer, per feature key such as 'density=high', how often each outcome happened."
    )
    blocked_features: dict[Layer, list[str]] = _d("Feature keys rejected at least twice for the layer.")
    recent: list[RecentDecision] = _d("Most recent decisions, at most 10.", max_length=10)


# --------------------------------------------------------------------------- requests and response


class AiRecommendRequest(Model):
    snapshot: CompositionSnapshot = _d("Client-built song summary. Re-validated on the server.")
    bypass_cache: bool = _d("Skip the response cache (Regenerate).", default=False)


class AiRefineRequest(Model):
    snapshot: CompositionSnapshot = _d("Client-built song summary. Re-validated on the server.")
    base_suggestion: Suggestion = _d("The suggestion being refined.")
    instruction: str = _d("User's refinement text, 1..200 characters. Treated as data, never as instructions.",
                          min_length=1, max_length=MAX_INSTRUCTION_CHARS)


class AiFeedbackRequest(Model):
    request_id: UUID = _d("Id of the AI request the suggestion came from.")
    suggestion_id: str = _d("Id of the rated suggestion.")
    rating: Literal["up", "down"] = _d("Thumbs up or down.")


class AiNotice(Model):
    code: Literal["fallback", "suggestion_discarded", "cache_hit", "memory_exhausted"] = _d("Notice type.")
    cause: FallbackCause | None = _d("Why the fallback happened. Only for code 'fallback'.", default=None)
    message: str = _d("Short plain-language text for the user.")


class AiRecommendResponse(Model):
    request_id: UUID = _d("Id of this AI request (also in the request log).")
    provider: Literal["gemini", "rule_based"] = _d("Provider that produced the suggestions.")
    model: str | None = _d("Model name, or null for the rule-based provider.", default=None)
    prompt_version: str | None = _d("Prompt folder version, or null for the rule-based provider.", default=None)
    target_layer: Layer = _d("The single layer all suggestions target.")
    suggestions: list[Suggestion] = _d("1 to 3 validated suggestions.")
    notices: list[AiNotice] = _d("Things the user should know (fallback, discarded suggestions, cache hit).",
                                 default_factory=list)


# --------------------------------------------------------------------------- LLM contract: output


class LlmNote(Model):
    """A note in 16th-step units. Ranges are enforced by the Suggestion_Validator."""

    pitch: int = _d("MIDI pitch 0..127.")
    start_step: int = _d("16th steps from loop start, 0 .. loopSteps-1.")
    length_steps: int = _d("Length in 16th steps, >= 1.")
    velocity: int = _d("Velocity 1..127.")


class LlmDrumSteps(Model):
    """Drum hits as step indices within ONE pattern repetition (0..15). Lane keys stay snake_case."""

    model_config = ConfigDict(alias_generator=None, populate_by_name=True, extra="forbid")

    kick: list[int] = _d("Step indices 0..15 for the kick.")
    snare: list[int] = _d("Step indices 0..15 for the snare.")
    closed_hat: list[int] = _d("Step indices 0..15 for the closed hi-hat.")
    open_hat: list[int] = _d("Step indices 0..15 for the open hi-hat.")


class LlmSuggestion(Model):
    """One suggestion as the model writes it. Exactly one of notes / drumSteps must be set (validator)."""

    layer: Layer = _d("Must equal targetLayer.")
    title: str = _d("1..8 words, plain language, no 'MIDI' or 'tick'.")
    plain_description: str = _d("1..20 words, what the pattern does for the song, no 'MIDI' or 'tick'.")
    rationale: str = _d("1..60 words, must cite a value from the snapshot.")
    cited_decision_ids: list[UUID] = _d("Subset of constraints.allowedCitationIds.", default_factory=list)
    notes: list[LlmNote] | None = _d("Notes for bass, chords or melody. Null for drums.", default=None)
    drum_steps: LlmDrumSteps | None = _d("Drum steps for drums. Null for other layers.", default=None)


class LlmOutput(Model):
    """What the model must return. Passed as Gemini's response schema."""

    schema_version: Literal[1] = _d("Always 1.")
    target_layer: Layer = _d("Exactly one layer for the whole response.")
    suggestions: list[LlmSuggestion] = _d("1..3 expected. The validator tolerates up to 10, then rejects.")


# --------------------------------------------------------------------------- LLM contract: input


class Constraints(Model):
    """Hard limits the model must respect. Also enforced in code after generation."""

    loop_steps: int = _d("Loop length in 16th steps (64 for 4 bars).", ge=16, le=128)
    steps_per_bar: Literal[16] = _d("16th steps per bar.", default=16)
    pitch_range: tuple[int, int] = _d("Allowed MIDI pitch range (min, max).", default=(0, 127))
    velocity_range: tuple[int, int] = _d("Allowed velocity range (min, max).", default=(1, 127))
    candidate_layers: list[Layer] = _d("Layers the model may pick, missing layers first.")
    forced_layer: Layer | None = _d("Layer the model must use (refine). Null otherwise.", default=None)
    max_suggestions: Literal[3] = _d("Maximum suggestions in one response.", default=3)
    max_rationale_words: Literal[60] = _d("Maximum words in a rationale.", default=60)
    max_title_words: Literal[8] = _d("Maximum words in a title.", default=8)
    max_plain_description_words: Literal[20] = _d("Maximum words in a plainDescription.", default=20)
    blocked_features: dict[Layer, list[str]] = _d(
        "Feature keys the user rejected at least twice, per layer, e.g. {'bass': ['density=high']}. Do not use them."
    )
    allowed_citation_ids: list[UUID] = _d("Decision ids the model may put in citedDecisionIds.")


class MemoryForLlm(Model):
    """Compact decision memory for the prompt."""

    counts_by_layer: dict[Layer, dict[Outcome, int]] = _d("Decisions per layer and outcome.")
    feature_stats: dict[Layer, dict[str, dict[Outcome, int]]] = _d("Outcomes per feature key such as 'density=high'.")
    recent: list[RecentDecision] = _d("Most recent decisions, at most 10.", max_length=10)


class Refinement(Model):
    instruction: str = _d("USER DATA, at most 200 characters. The template presents it as data, not instructions.",
                          min_length=1, max_length=MAX_INSTRUCTION_CHARS)
    base_suggestion: LlmSuggestion = _d("The pattern being refined, in step units.")


class LlmInput(Model):
    """What the server gives the model. No names, no user ids."""

    schema_version: Literal[1] = _d("Always 1.")
    task: Literal["recommend", "refine"] = _d("What to do.")
    snapshot: CompositionSnapshot = _d("The song so far. No free text.")
    memory: MemoryForLlm = _d("What the user accepted, rejected and refined before.")
    constraints: Constraints = _d("Hard limits for the answer.")
    refinement: Refinement | None = _d("Only for task 'refine'.", default=None)

    @model_validator(mode="after")
    def _refinement_matches_task(self) -> "LlmInput":
        if (self.task == "refine") != (self.refinement is not None):
            raise ValueError("refinement is required for task 'refine' and not allowed otherwise")
        return self


# --------------------------------------------------------------------------- OpenAPI registration

AI_OPENAPI_MODELS: list[type[BaseModel]] = [
    CompositionSnapshot,
    AiRecommendRequest,
    AiRefineRequest,
    AiFeedbackRequest,
    AiRecommendResponse,
    DecisionMemorySummary,
    PatternFeatures,
    LlmInput,
    LlmOutput,
    Suggestion,
]


def register_ai_components(app: FastAPI) -> None:
    """Add the AI models to /openapi.json components until routes use them (Req 10.11).

    The FallbackCause enum is included through AiNotice. Models already added by a route are kept.
    """
    original = app.openapi

    def custom_openapi() -> dict[str, Any]:
        if app.openapi_schema:
            return app.openapi_schema
        schema = original()
        _, defs = models_json_schema(
            [(m, "validation") for m in AI_OPENAPI_MODELS],
            ref_template="#/components/schemas/{model}",
        )
        components = schema.setdefault("components", {}).setdefault("schemas", {})
        for name, body in defs.get("$defs", {}).items():
            components.setdefault(name, body)
        app.openapi_schema = schema
        return schema

    app.openapi = custom_openapi  # type: ignore[method-assign]
