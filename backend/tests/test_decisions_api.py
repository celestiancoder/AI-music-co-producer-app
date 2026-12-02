"""Task 27.1: decision routes (Req 11.1, 11.3, 11.8, 11.9, 20.2, 20.15)."""

from uuid import uuid4

from sqlalchemy import text

from tests.test_projects_api import create


def notes_pattern() -> dict:
    # 8 notes in a 4-bar loop = 2 per bar: low density. Pitches 36..48: narrow? 12 semitones = medium span.
    notes = [
        {"pitch": 36 + (i % 2) * 12, "startTick": i * 960, "durationTick": 240, "velocity": 90}
        for i in range(8)
    ]
    return {"kind": "notes", "notes": notes}


def body(**over) -> dict:
    data = {
        "id": str(uuid4()),
        "suggestionId": "s-1",
        "layer": "bass",
        "outcome": "accepted",
        "provider": "rule_based",
        "pattern": notes_pattern(),
        "citedDecisionIds": [],
        "createdAt": "2025-01-01T10:00:00Z",
    }
    data.update(over)
    return data


def url(project_id: str) -> str:
    return f"/api/v1/projects/{project_id}/decisions"


def test_create_list_clear_happy_path(user_a):
    p = create(user_a)
    first = body(createdAt="2025-01-01T10:00:00Z")
    second = body(outcome="rejected", createdAt="2025-01-01T11:00:00Z", citedDecisionIds=[first["id"]])
    r1 = user_a.client.post(url(p["id"]), json=first)
    r2 = user_a.client.post(url(p["id"]), json=second)
    assert r1.status_code == 201 and r2.status_code == 201, r1.text + r2.text
    out = r1.json()
    assert out["id"] == first["id"] and out["projectId"] == p["id"]
    assert out["editSummary"] is None
    assert set(out["features"]) == {"density", "span", "register", "rhythm"}

    listed = user_a.client.get(url(p["id"])).json()
    assert [d["id"] for d in listed] == [second["id"], first["id"]]  # newest first
    assert listed[0]["outcome"] == "rejected" and listed[0]["citedDecisionIds"] == [first["id"]]
    assert "pattern" not in listed[0]

    assert user_a.client.get(url(p["id"]) + "?limit=1").json()[0]["id"] == second["id"]

    assert user_a.client.delete(url(p["id"])).status_code == 204
    assert user_a.client.get(url(p["id"])).json() == []


def test_clear_only_deletes_that_projects_decisions(user_a):
    p1 = create(user_a, "One")
    p2 = create(user_a, "Two")
    for p in (p1, p1, p2):
        assert user_a.client.post(url(p["id"]), json=body()).status_code == 201
    assert user_a.client.delete(url(p1["id"])).status_code == 204
    assert user_a.client.get(url(p1["id"])).json() == []
    assert len(user_a.client.get(url(p2["id"])).json()) == 1


def test_features_computed_server_side_and_pattern_not_stored(user_a, db_engine):
    p = create(user_a)
    d = body()
    res = user_a.client.post(url(p["id"]), json=d)
    assert res.status_code == 201
    # 8 notes / 4 bars = 2 per bar: low for bass. Span 12: medium. Median 42: low register.
    assert res.json()["features"] == {
        "density": "low", "span": "medium", "register": "low", "rhythm": "straight",
    }
    with db_engine.connect() as conn:
        row = conn.execute(
            text("SELECT to_jsonb(d)::text FROM decision_records d WHERE id = :i"), {"i": d["id"]}
        ).scalar_one()
    assert "startTick" not in row and "start_tick" not in row and "pitch" not in row


def test_client_cannot_send_features(user_a):
    p = create(user_a)
    feats = {"density": "high", "span": "wide", "register": "high", "rhythm": "syncopated"}
    res = user_a.client.post(url(p["id"]), json=body(features=feats))
    assert res.status_code == 422 and res.json()["error"]["code"] == "validation_error"


def test_duplicate_id_is_409(user_a):
    p = create(user_a)
    d = body()
    assert user_a.client.post(url(p["id"]), json=d).status_code == 201
    res = user_a.client.post(url(p["id"]), json=d)
    assert res.status_code == 409 and res.json()["error"]["code"] == "conflict"
    assert len(user_a.client.get(url(p["id"])).json()) == 1


def test_other_users_project_is_404(user_a, user_b):
    p = create(user_a)
    d = body()
    assert user_a.client.post(url(p["id"]), json=d).status_code == 201
    for res in (
        user_b.client.post(url(p["id"]), json=body()),
        user_b.client.get(url(p["id"])),
        user_b.client.delete(url(p["id"])),
    ):
        assert res.status_code == 404 and res.json()["error"]["code"] == "not_found"
    assert len(user_a.client.get(url(p["id"])).json()) == 1  # untouched


def test_unauthenticated_is_401(api_app):
    from fastapi.testclient import TestClient

    anon = TestClient(api_app)
    pid = uuid4()
    for res in (anon.get(url(pid)), anon.post(url(pid), json=body()), anon.delete(url(pid))):
        assert res.status_code == 401 and res.json()["error"]["code"] == "unauthorized"


def test_invalid_bodies_are_422(user_a):
    p = create(user_a)
    bad = [
        body(outcome="modified"),
        body(layer="vocals"),
        body(id="not-a-uuid"),
        body(layer="drums"),  # notes pattern on the drums layer
        body(pattern={"kind": "notes"}),
        body(createdAt="yesterday"),
    ]
    for b in bad:
        res = user_a.client.post(url(p["id"]), json=b)
        assert res.status_code == 422, b
    missing = body()
    del missing["suggestionId"]
    assert user_a.client.post(url(p["id"]), json=missing).status_code == 422
    assert user_a.client.get(url(p["id"]) + "?limit=0").status_code == 422
