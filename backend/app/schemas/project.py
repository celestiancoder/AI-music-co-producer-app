"""Project wire models. Mirror frontend/src/domain/types.ts (camelCase JSON, snake_case Python)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Generic, Literal, TypeVar
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.alias_generators import to_camel

CURRENT_SCHEMA_VERSION = 1

DrumLane = Literal["kick", "snare", "closed_hat", "open_hat"]
DRUM_LANES: tuple[str, ...] = ("kick", "snare", "closed_hat", "open_hat")
ScaleId = Literal["major", "natural_minor"]
TrackType = Literal["drums", "bass", "chords", "melody", "lead"]


class Model(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class Note(Model):
    id: Annotated[str, Field(min_length=1, max_length=100)]
    pitch: Annotated[int, Field(ge=0, le=127)]
    start_tick: Annotated[int, Field(ge=0)]
    duration_tick: Annotated[int, Field(ge=1)]
    velocity: Annotated[int, Field(ge=1, le=127)]


class DrumPattern(Model):
    step_count: Literal[16, 32]
    steps: dict[DrumLane, list[bool]]

    @model_validator(mode="after")
    def _lengths_match(self) -> "DrumPattern":
        for lane in DRUM_LANES:
            if lane not in self.steps:
                raise ValueError(f"missing drum lane '{lane}'")
            if len(self.steps[lane]) != self.step_count:  # type: ignore[index]
                raise ValueError(f"lane '{lane}' length must equal stepCount ({self.step_count})")
        return self


class Mixer(Model):
    volume: Annotated[float, Field(ge=0, le=1)]
    mute: bool
    solo: bool


class Track(Model):
    id: Annotated[str, Field(min_length=1, max_length=100)]
    name: Annotated[str, Field(min_length=1, max_length=50)]
    type: TrackType
    voice_preset: str
    mixer: Mixer
    notes: list[Note] = Field(default_factory=list)
    drum_pattern: DrumPattern | None = None


class LoopRegion(Model):
    bars: Annotated[int, Field(ge=1, le=8)]
    enabled: bool


class ProjectSettings(Model):
    bpm: Annotated[int, Field(ge=40, le=240)]
    key: Annotated[int, Field(ge=0, le=11)]
    scale: ScaleId
    loop: LoopRegion


class ProjectDocument(Model):
    schema_version: int
    settings: ProjectSettings
    tracks: Annotated[list[Track], Field(min_length=1, max_length=16)]

    @field_validator("schema_version")
    @classmethod
    def _current_version(cls, v: int) -> int:
        # This model is the current schema, so only the current version can be written. Older
        # stored documents are migrated to it on read (app/schemas/migrations.py) before this runs.
        if v != CURRENT_SCHEMA_VERSION:
            raise ValueError(f"must be {CURRENT_SCHEMA_VERSION}, the current schema version")
        return v

    @model_validator(mode="after")
    def _unique_ids(self) -> "ProjectDocument":
        track_ids = [t.id for t in self.tracks]
        if len(set(track_ids)) != len(track_ids):
            raise ValueError("track ids must be unique")
        note_ids = [n.id for t in self.tracks for n in t.notes]
        if len(set(note_ids)) != len(note_ids):
            raise ValueError("note ids must be unique")
        return self


ProjectName = Annotated[str, Field(min_length=1, max_length=100)]


class ProjectCreate(Model):
    name: ProjectName
    document: ProjectDocument


class ProjectUpdate(Model):
    document: ProjectDocument
    expected_revision: int


class ProjectRename(Model):
    name: ProjectName
    expected_revision: int


class StoredProject(Model):
    id: UUID
    name: str
    revision: int
    created_at: datetime
    updated_at: datetime
    document: ProjectDocument


ProjectOut = StoredProject


class ProjectSummary(Model):
    id: UUID
    name: str
    revision: int
    updated_at: datetime


T = TypeVar("T")


class Page(Model, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int
