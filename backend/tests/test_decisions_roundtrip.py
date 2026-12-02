"""Task 27.8: decision records round trip.

Feature: ai-music-co-producer, Property 21: Decision records round trip.
**Validates: Requirements 11.3, 11.10**

Runs against the real API on the Compose Postgres (fixtures in conftest.py).
"""

from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from app.ai.features import extract_features
from app.schemas.decision import DecisionCreate

LOOP_BARS = 4
LOOP_TICKS = LOOP_BARS * 4 * 480
LAYER_NAMES = ["drums", "bass", "chords", "melody"]
BASE = datetime(2024, 1, 1, tzinfo=timezone.utc)


def project_doc() -> dict:
    return {
        "schemaVersion": 1,
        "settings": {"bpm": 120, "key": 0, "scale": "major", "loop": {"bars": LOOP_BARS, "enabled": True}},
        "tracks": [
            {
                "id": "t1",
                "name": "Bass",
                "type": "bass",
                "voicePreset": "bass",
                "mixer": {"volume": 0.8, "mute": False, "solo": False},
                "notes": [],
            }
        ],
    }


@st.composite
def notes_pattern(draw):
    n = draw(st.integers(0, 12))
    notes = []
    for _ in range(n):
        start = draw(st.integers(0, LOOP_TICKS - 1))
        duration = draw(st.integers(1, LOOP_TICKS - start))
        notes.append(
            {
                "pitch": draw(st.integers(0, 127)),
                "startTick": start,
                "durationTick": duration,
                "velocity": draw(st.integers(1, 127)),
            }
        )
    return {"kind": "notes", "notes": notes}


@st.composite
def drums_pattern(draw):
    step_count = draw(st.sampled_from([16, 32]))
    lane = st.lists(st.integers(0, step_count - 1), max_size=step_count, unique=True).map(sorted)
    return {
        "kind": "drums",
        "stepCount": step_count,
        "steps": {
            "kick": draw(lane),
            "snare": draw(lane),
            "closed_hat": draw(lane),
            "open_hat": draw(lane),
        },
    }


@st.composite
def decision_bodies(draw):
    count = draw(st.integers(1, 15))
    seconds = draw(st.lists(st.integers(0, 10**8), min_size=count, max_size=count, unique=True))
    micros = draw(st.lists(st.integers(0, 999_999), min_size=count, max_size=count))
    offsets = draw(st.lists(st.sampled_from([0, 2, -5]), min_size=count, max_size=count))
    ids = [uuid4() for _ in range(count)]
    bodies = []
    for i in range(count):
        layer = draw(st.sampled_from(LAYER_NAMES))
        pattern = draw(drums_pattern() if layer == "drums" else notes_pattern())
        cited = []
        if i > 0:
            picks = draw(st.lists(st.integers(0, i - 1), max_size=min(i, 5), unique=True))
            cited = [str(ids[p]) for p in picks]
        # Same instant would mean an ordering tie; seconds are unique so instants are distinct.
        instant = BASE + timedelta(seconds=seconds[i], microseconds=micros[i])
        created = instant.astimezone(timezone(timedelta(hours=offsets[i])))
        bodies.append(
            {
                "id": str(ids[i]),
                "suggestionId": str(uuid4()),
                "layer": layer,
                "outcome": draw(st.sampled_from(["accepted", "rejected", "refined"])),
                "provider": draw(st.sampled_from(["gemini", "rule_based"])),
                "pattern": pattern,
                "citedDecisionIds": cited,
                "createdAt": created.isoformat(),
            }
        )
    return bodies


def parse_instant(text: str) -> datetime:
    value = datetime.fromisoformat(text.replace("Z", "+00:00"))
    assert value.tzinfo is not None, f"createdAt must be timezone-aware: {text}"
    return value


@settings(
    max_examples=100,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow],
)
@given(bodies=decision_bodies())
def test_property_21_decision_records_round_trip(user_a, bodies):
    client = user_a.client
    created = client.post("/api/v1/projects", json={"name": f"Song {uuid4()}", "document": project_doc()})
    assert created.status_code == 201, created.text
    project = created.json()
    pid = project["id"]
    path = f"/api/v1/projects/{pid}/decisions"

    for body in bodies:
        res = client.post(path, json=body)
        assert res.status_code == 201, res.text

    listed = client.get(path)
    assert listed.status_code == 200, listed.text
    records = listed.json()
    assert len(records) == len(bodies)

    # Newest first by createdAt.
    expected = sorted(bodies, key=lambda b: parse_instant(b["createdAt"]), reverse=True)
    assert [r["id"] for r in records] == [b["id"] for b in expected]

    for record, body in zip(records, expected):
        assert record["id"] == body["id"]
        assert record["projectId"] == pid
        assert record["suggestionId"] == body["suggestionId"]
        assert record["layer"] == body["layer"]
        assert record["outcome"] == body["outcome"]
        assert record["provider"] == body["provider"]
        assert record["citedDecisionIds"] == body["citedDecisionIds"]
        assert parse_instant(record["createdAt"]) == parse_instant(body["createdAt"])
        assert record["editSummary"] is None
        assert "pattern" not in record

        parsed = DecisionCreate.model_validate(body)
        features = extract_features(parsed.pattern, LOOP_BARS, parsed.layer)
        assert record["features"] == features.model_dump(by_alias=True, mode="json")

    # Decisions are not part of the project document.
    got = client.get(f"/api/v1/projects/{pid}")
    assert got.status_code == 200
    assert "decisions" not in got.json()
    assert "decisions" not in got.json()["document"]
    assert got.json()["document"] == project["document"]

    # DELETE clears the list and leaves the project untouched.
    assert client.delete(path).status_code == 204
    assert client.get(path).json() == []
    after = client.get(f"/api/v1/projects/{pid}")
    assert after.status_code == 200
    assert after.json()["document"] == project["document"]
    assert after.json()["name"] == project["name"]
