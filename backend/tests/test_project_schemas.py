import copy
import uuid

import pytest
from pydantic import ValidationError

from app.errors import AppError
from app.schemas.migrations import migrate_document
from app.schemas.project import (
    CURRENT_SCHEMA_VERSION,
    Page,
    ProjectCreate,
    ProjectDocument,
    ProjectSummary,
)


def doc(**over):
    d = {
        "schemaVersion": 1,
        "settings": {
            "bpm": 120,
            "key": 0,
            "scale": "major",
            "loop": {"bars": 4, "enabled": True},
        },
        "tracks": [
            {
                "id": "t1",
                "name": "Bass",
                "type": "bass",
                "voicePreset": "bass",
                "mixer": {"volume": 0.8, "mute": False, "solo": False},
                "notes": [
                    {
                        "id": str(uuid.uuid4()),
                        "pitch": 36,
                        "startTick": 0,
                        "durationTick": 480,
                        "velocity": 100,
                    }
                ],
            }
        ],
    }
    d.update(over)
    return d


def drums(step_count=16, lane_len=16):
    return {
        "id": "d1",
        "name": "Drums",
        "type": "drums",
        "voicePreset": "kit",
        "mixer": {"volume": 1, "mute": False, "solo": False},
        "notes": [],
        "drumPattern": {
            "stepCount": step_count,
            "steps": {k: [False] * lane_len for k in ("kick", "snare", "closed_hat", "open_hat")},
        },
    }


def test_valid_document_uses_camel_case_on_wire():
    out = ProjectDocument.model_validate(doc()).model_dump(by_alias=True, mode="json")
    assert "schemaVersion" in out and "voicePreset" in out["tracks"][0]


def test_extra_fields_forbidden():
    with pytest.raises(ValidationError):
        ProjectCreate.model_validate({"name": "x", "document": doc(), "ownerId": "u"})


def test_drum_lane_lengths_must_equal_step_count():
    d = doc()
    d["tracks"].append(drums(16, 16))
    ProjectDocument.model_validate(d)
    d["tracks"][1] = drums(32, 16)
    with pytest.raises(ValidationError):
        ProjectDocument.model_validate(d)


def test_track_count_bounds():
    with pytest.raises(ValidationError):
        ProjectDocument.model_validate(doc(tracks=[]))
    tracks = []
    for i in range(17):
        t = copy.deepcopy(doc()["tracks"][0])
        t["id"] = f"t{i}"
        t["notes"] = []
        tracks.append(t)
    with pytest.raises(ValidationError):
        ProjectDocument.model_validate(doc(tracks=tracks))


def test_unique_track_and_note_ids():
    d = doc()
    d["tracks"].append(copy.deepcopy(d["tracks"][0]))
    with pytest.raises(ValidationError):  # same track id
        ProjectDocument.model_validate(d)
    d["tracks"][1]["id"] = "t2"  # note ids still duplicate
    with pytest.raises(ValidationError):
        ProjectDocument.model_validate(d)


def test_page_generic_round_trip():
    s = ProjectSummary(id=uuid.uuid4(), name="a", revision=1, updated_at="2024-01-01T00:00:00Z")
    p = Page[ProjectSummary](items=[s], total=1, page=1, page_size=20)
    out = p.model_dump(by_alias=True, mode="json")
    assert out["pageSize"] == 20 and out["items"][0]["updatedAt"]


def test_migrate_current_version_passes():
    assert migrate_document(doc()).schema_version == CURRENT_SCHEMA_VERSION


def test_migrate_fake_v0_fixture():
    def v0_to_v1(d):
        d = dict(d)
        d["settings"] = {**d["settings"], "loop": {"bars": 4, "enabled": True}}
        return d

    old = doc(schemaVersion=0)
    del old["settings"]["loop"]
    out = migrate_document(old, registry={0: v0_to_v1})
    assert out.schema_version == 1 and out.settings.loop.bars == 4


def test_newer_version_refused():
    with pytest.raises(AppError) as e:
        migrate_document(doc(schemaVersion=CURRENT_SCHEMA_VERSION + 1))
    assert e.value.status_code == 500 and e.value.code == "document_invalid"
    assert e.value.details[0].field == "schemaVersion"


def test_missing_migration_and_failing_migration():
    with pytest.raises(AppError) as e:
        migrate_document(doc(schemaVersion=0), registry={})
    assert e.value.code == "document_invalid"

    def boom(_):
        raise KeyError("x")

    with pytest.raises(AppError) as e2:
        migrate_document(doc(schemaVersion=0), registry={0: boom})
    assert e2.value.code == "document_invalid"


def test_invalid_document_names_failing_field():
    d = doc()
    d["settings"]["bpm"] = 999
    with pytest.raises(AppError) as e:
        migrate_document(d)
    assert e.value.code == "document_invalid"
    assert e.value.details[0].field == "settings.bpm"
    assert "settings.bpm" in e.value.message


def test_frontend_style_note_and_track_ids_accepted():
    d = doc()
    d["tracks"][0]["id"] = f"track_{uuid.uuid4()}"
    d["tracks"][0]["notes"][0]["id"] = f"note_{uuid.uuid4()}"
    parsed = ProjectDocument.model_validate(d)
    assert parsed.tracks[0].notes[0].id.startswith("note_")


def test_empty_or_overlong_note_id_rejected():
    for bad in ("", "n" * 101):
        d = doc()
        d["tracks"][0]["notes"][0]["id"] = bad
        with pytest.raises(ValidationError):
            ProjectDocument.model_validate(d)
