"""Task 17.4: Property 19, project save and load round trip.

**Validates: Requirements 12.8, 12.10, 12.13, 14.8, 14.12**

Runs through the real API on the Docker Compose Postgres (no mocks except the test token verifier).
"""

from uuid import uuid4

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

LANES = ("kick", "snare", "closed_hat", "open_hat")
TYPES = ("drums", "bass", "chords", "melody", "lead")
UI_ONLY_KEYS = {"playbackPosition", "playheadTick", "selection", "selectedNoteIds", "isPlaying"}


@st.composite
def mixers(draw):
    return {
        "volume": draw(st.floats(min_value=0, max_value=1, allow_nan=False, allow_infinity=False)),
        "mute": draw(st.booleans()),
        "solo": draw(st.booleans()),
    }


@st.composite
def notes(draw):
    return {
        "id": f"note_{uuid4()}",
        "pitch": draw(st.integers(0, 127)),
        "startTick": draw(st.integers(0, 480 * 4 * 8)),
        "durationTick": draw(st.integers(1, 1920)),
        "velocity": draw(st.integers(1, 127)),
    }


@st.composite
def drum_patterns(draw):
    n = draw(st.sampled_from([16, 32]))
    return {
        "stepCount": n,
        "steps": {lane: draw(st.lists(st.booleans(), min_size=n, max_size=n)) for lane in LANES},
    }


@st.composite
def tracks(draw):
    ttype = draw(st.sampled_from(TYPES))
    track = {
        "id": f"track_{uuid4()}",
        "name": draw(st.text(st.characters(whitelist_categories=("L", "N")), min_size=1, max_size=50)),
        "type": ttype,
        "voicePreset": draw(st.sampled_from(["kit", "bass", "pad", "pluck", "lead"])),
        "mixer": draw(mixers()),
        "notes": [] if ttype == "drums" else draw(st.lists(notes(), max_size=12)),
    }
    if ttype == "drums":
        track["drumPattern"] = draw(drum_patterns())
    return track


@st.composite
def documents(draw):
    return {
        "schemaVersion": 1,
        "settings": {
            "bpm": draw(st.integers(40, 240)),
            "key": draw(st.integers(0, 11)),
            "scale": draw(st.sampled_from(["major", "natural_minor"])),
            "loop": {"bars": draw(st.integers(1, 8)), "enabled": draw(st.booleans())},
        },
        "tracks": draw(st.lists(tracks(), min_size=1, max_size=16)),
    }


def normalize(document: dict) -> dict:
    """Drop null drumPattern (optional field) so absent and null compare equal."""
    out = {**document, "tracks": []}
    for t in document["tracks"]:
        t = dict(t)
        if t.get("drumPattern") is None:
            t.pop("drumPattern", None)
        out["tracks"].append(t)
    return out


def assert_no_ui_fields(node) -> None:
    if isinstance(node, dict):
        assert not (UI_ONLY_KEYS & set(node)), f"UI-only field stored: {UI_ONLY_KEYS & set(node)}"
        for v in node.values():
            assert_no_ui_fields(v)
    elif isinstance(node, list):
        for v in node:
            assert_no_ui_fields(v)


@settings(
    max_examples=100,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow],
)
@given(first=documents(), second=documents())
def test_property_19_project_save_and_load_round_trip(user_a, first, second):
    # Feature: ai-music-co-producer, Property 19: Project save and load round trip
    client = user_a.client
    name = f"Song {uuid4()}"

    created = client.post("/api/v1/projects", json={"name": name, "document": first})
    assert created.status_code == 201, created.text
    project = created.json()
    pid = project["id"]
    assert project["document"]["schemaVersion"] == 1
    assert normalize(project["document"]) == normalize(first)

    # GET round trips settings, tracks, notes, drum steps and mixer.
    got = client.get(f"/api/v1/projects/{pid}")
    assert got.status_code == 200
    stored = got.json()["document"]
    assert "schemaVersion" in stored
    assert normalize(stored) == normalize(first)
    assert_no_ui_fields(stored)

    # The list shows the project with its name.
    listed = client.get("/api/v1/projects", params={"pageSize": 100}).json()
    assert any(i["id"] == pid and i["name"] == name for i in listed["items"])

    # PUT then GET round trips the new document.
    put = client.put(
        f"/api/v1/projects/{pid}", json={"document": second, "expectedRevision": project["revision"]}
    )
    assert put.status_code == 200, put.text
    assert put.json()["revision"] == project["revision"] + 1
    res = client.get(f"/api/v1/projects/{pid}")
    assert res.status_code == 200, res.text
    again = res.json()
    assert normalize(again["document"]) == normalize(second)
    assert again["document"]["schemaVersion"] == 1
    assert_no_ui_fields(again["document"])

    client.delete(f"/api/v1/projects/{pid}")
