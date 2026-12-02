"""Task 27.7: ownership isolation on decision and AI routes.

Property 23 (Ownership isolation, extended). Validates: Requirements 18.10, 20.15, 21.12.
User B can never create, list or clear decisions of user A's project, nor ask for a recommendation
on it. Every such call returns 404 `not_found`; A's decisions stay unchanged; B's recommend call
never writes an AI log row for A or uses A's quota.

Uses the Compose Postgres and the rule-based provider only (no network, the socket blocker stays on).
"""

from __future__ import annotations

import datetime as dt
from uuid import uuid4

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai.providers.rule_based import RuleBasedProvider
from app.db.models import AiRequestLog, DecisionRecord
from app.db.repos import ai_logs
from tests.test_projects_api import code, create

BASE = "/api/v1/projects"
LAYERS = ("drums", "bass", "chords", "melody")
EPOCH = dt.datetime(2000, 1, 1, tzinfo=dt.timezone.utc)


@pytest.fixture(autouse=True)
def rule_based_only(api_app):
    """Never build a Gemini provider: use the rule-based one regardless of the environment."""
    api_app.state.ai_provider = RuleBasedProvider()


def snapshot_json() -> dict:
    return {
        "snapshotVersion": 1, "bpm": 120, "key": 0, "scale": "major", "loopBars": 4,
        "tracks": [
            {"type": "drums", "noteCount": 8, "lowestPitch": 36, "highestPitch": 42,
             "avgVelocity": 90, "notesPerBar": 2.0}
        ],
        "chordsPerBar": [[], [], [], []],
        "drumSteps": {"kick": [0, 8], "snare": [4, 12], "closed_hat": [], "open_hat": []},
        "missingLayers": ["bass", "chords", "melody"],
    }


def pattern_for(layer: str, pitch: int = 60) -> dict:
    if layer == "drums":
        return {"kind": "drums", "stepCount": 16,
                "steps": {"kick": [0, 8], "snare": [4], "closed_hat": [], "open_hat": []}}
    return {"kind": "notes", "notes": [{"pitch": pitch, "startTick": 0, "durationTick": 480, "velocity": 90}]}


def decision_body(layer="bass", outcome="accepted", decision_id=None, **extra) -> dict:
    return {
        "id": str(decision_id or uuid4()), "suggestionId": "s-" + uuid4().hex[:8], "layer": layer,
        "outcome": outcome, "provider": "rule_based", "pattern": pattern_for(layer),
        "citedDecisionIds": [], "createdAt": "2025-01-01T00:00:00Z", **extra,
    }


def recommend_body(**extra) -> dict:
    return {"snapshot": snapshot_json(), "bypassCache": True, **extra}


def add_decision(user, project_id, **kw) -> dict:
    res = user.client.post(f"{BASE}/{project_id}/decisions", json=decision_body(**kw))
    assert res.status_code == 201, res.text
    return res.json()


def list_decisions(user, project_id) -> list[dict]:
    res = user.client.get(f"{BASE}/{project_id}/decisions")
    assert res.status_code == 200, res.text
    return res.json()


def log_count(engine, owner_id=None, project_id=None) -> int:
    stmt = select(func.count()).select_from(AiRequestLog)
    if owner_id is not None:
        stmt = stmt.where(AiRequestLog.owner_id == owner_id)
    if project_id is not None:
        stmt = stmt.where(AiRequestLog.project_id == project_id)
    with Session(engine) as s:
        return int(s.scalar(stmt) or 0)


def quota_count(engine, owner_id) -> int:
    with Session(engine) as s:
        return ai_logs.count_in_window(s, owner_id, EPOCH)


def decision_rows(engine, project_id) -> int:
    with Session(engine) as s:
        return int(
            s.scalar(select(func.count()).select_from(DecisionRecord).where(DecisionRecord.project_id == project_id))
            or 0
        )


# One entry per route B can call on A's project.
OPS = {
    "create": lambda c, u, layer, outcome: c.post(u + "/decisions", json=decision_body(layer, outcome)),
    "list": lambda c, u, layer, outcome: c.get(u + "/decisions"),
    "clear": lambda c, u, layer, outcome: c.delete(u + "/decisions"),
    "recommend": lambda c, u, layer, outcome: c.post(u + "/ai/recommend", json=recommend_body()),
}

op_calls = st.lists(
    st.tuples(st.sampled_from(sorted(OPS)), st.sampled_from(LAYERS), st.sampled_from(["accepted", "rejected", "refined"])),
    min_size=1,
    max_size=6,
)


# Feature: ai-music-co-producer, Property 23: Ownership isolation
@settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(calls=op_calls, a_decisions=st.integers(0, 3))
def test_property_23_foreign_decision_and_ai_calls_are_404_and_change_nothing(
    clean_db, user_a, user_b, calls, a_decisions
):
    p = create(user_a, f"A-{uuid4().hex[:12]}")
    url = f"{BASE}/{p['id']}"
    for i in range(a_decisions):
        add_decision(user_a, p["id"], layer=LAYERS[i % 4])
    before = list_decisions(user_a, p["id"])
    logs_a_before = log_count(clean_db, owner_id=user_a.id)
    quota_a_before = quota_count(clean_db, user_a.id)

    for op, layer, outcome in calls:
        res = OPS[op](user_b.client, url, layer, outcome)
        assert res.status_code == 404, (op, res.text)
        assert code(res) == "not_found"

    assert list_decisions(user_a, p["id"]) == before
    assert len(list_decisions(user_a, p["id"])) == a_decisions
    assert decision_rows(clean_db, p["id"]) == a_decisions
    # No AI log row for A's project, none owned by B, and A's quota is unchanged.
    assert log_count(clean_db, project_id=p["id"]) == 0
    assert log_count(clean_db, owner_id=user_b.id) == 0
    assert log_count(clean_db, owner_id=user_a.id) == logs_a_before
    assert quota_count(clean_db, user_a.id) == quota_a_before
    assert quota_count(clean_db, user_b.id) == 0


def test_property_23_recommend_on_own_project_logs_for_owner_only(clean_db, user_a, user_b):
    """Control: the same call by the owner works, writes A's log row, and B's quota stays at 0."""
    p = create(user_a)
    res = user_a.client.post(f"{BASE}/{p['id']}/ai/recommend", json=recommend_body())
    assert res.status_code == 200, res.text
    assert log_count(clean_db, owner_id=user_a.id, project_id=p["id"]) >= 1
    # (Rule-based answers do not count toward the Gemini quota, so only the log row is checked.)
    assert user_b.client.post(f"{BASE}/{p['id']}/ai/recommend", json=recommend_body()).status_code == 404
    assert log_count(clean_db, owner_id=user_b.id) == 0
    assert quota_count(clean_db, user_b.id) == 0


def test_property_23_b_decisions_in_b_project_never_mix_with_a(clean_db, user_a, user_b):
    pa = create(user_a)
    pb = create(user_b)
    add_decision(user_a, pa["id"])
    mine = add_decision(user_b, pb["id"], layer="melody")
    assert [d["id"] for d in list_decisions(user_b, pb["id"])] == [mine["id"]]
    assert len(list_decisions(user_a, pa["id"])) == 1
    # B clearing B's decisions leaves A's alone.
    assert user_b.client.delete(f"{BASE}/{pb['id']}/decisions").status_code == 204
    assert list_decisions(user_b, pb["id"]) == []
    assert len(list_decisions(user_a, pa["id"])) == 1


# Feature: ai-music-co-producer, Property 23: Ownership isolation
@settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(layer=st.sampled_from(LAYERS), outcome=st.sampled_from(["accepted", "rejected", "refined"]),
       b_layer=st.sampled_from(LAYERS))
def test_property_23_reusing_a_decision_id_never_reads_or_overwrites_a_record(
    user_a, user_b, layer, outcome, b_layer
):
    pa = create(user_a, f"A-{uuid4().hex[:12]}")
    pb = create(user_b, f"B-{uuid4().hex[:12]}")
    rec = add_decision(user_a, pa["id"], layer=layer, outcome=outcome)
    before = list_decisions(user_a, pa["id"])

    # B posts A's id to A's project (404) and to B's own project (409, nothing revealed).
    assert user_b.client.post(
        f"{BASE}/{pa['id']}/decisions", json=decision_body(b_layer, "rejected", decision_id=rec["id"])
    ).status_code == 404
    res = user_b.client.post(
        f"{BASE}/{pb['id']}/decisions", json=decision_body(b_layer, "rejected", decision_id=rec["id"])
    )
    assert res.status_code in (201, 409), res.text
    if res.status_code == 409:
        assert code(res) == "conflict"
        text = res.text
        assert rec["suggestionId"] not in text and str(pa["id"]) not in text
    # A's record is exactly as before, and it never shows up under B.
    assert list_decisions(user_a, pa["id"]) == before
    assert rec["id"] not in [d["id"] for d in list_decisions(user_b, pb["id"])] or res.status_code == 201
    if res.status_code == 201:
        assert res.json()["projectId"] == pb["id"]


def test_property_23_user_id_in_body_query_or_header_never_changes_ownership_on_decision_and_ai_routes(
    clean_db, user_a, user_b
):
    p = create(user_a)
    add_decision(user_a, p["id"])
    before = list_decisions(user_a, p["id"])
    url = f"{BASE}/{p['id']}"
    headers = {"X-User-Id": str(user_a.id), "X-Owner-Id": str(user_a.id), "X-Forwarded-User": str(user_a.id)}
    params = {k: str(user_a.id) for k in ("userId", "ownerId", "owner_id", "sub")}
    spoof_body = {"userId": str(user_a.id), "ownerId": str(user_a.id), "sub": str(user_a.id)}

    c = user_b.client
    calls = {
        "create/query": lambda: c.post(url + "/decisions", params=params, json=decision_body()),
        "list/query": lambda: c.get(url + "/decisions", params=params),
        "clear/query": lambda: c.delete(url + "/decisions", params=params),
        "recommend/query": lambda: c.post(url + "/ai/recommend", params=params, json=recommend_body()),
        "create/header": lambda: c.post(url + "/decisions", headers=headers, json=decision_body()),
        "list/header": lambda: c.get(url + "/decisions", headers=headers),
        "clear/header": lambda: c.delete(url + "/decisions", headers=headers),
        "recommend/header": lambda: c.post(url + "/ai/recommend", headers=headers, json=recommend_body()),
    }
    for name, call in calls.items():
        res = call()
        assert res.status_code == 404 and code(res) == "not_found", (name, res.text)

    # Body fields naming A are rejected (422) or hit the 404; they never act as A.
    for path, body in (
        ("/decisions", decision_body(**spoof_body)),
        ("/ai/recommend", recommend_body(**spoof_body)),
    ):
        res = c.post(url + path, json=body)
        assert res.status_code in (404, 422), (path, res.text)

    # The spoofed owner id does not make B's own calls act as A either.
    pb = create(user_b)
    mine = c.post(f"{BASE}/{pb['id']}/decisions", headers=headers, params=params, json=decision_body())
    assert mine.status_code == 201, mine.text
    with Session(clean_db) as s:
        owner = s.scalar(select(DecisionRecord.owner_id).where(DecisionRecord.id == mine.json()["id"]))
    assert owner == user_b.id

    assert list_decisions(user_a, p["id"]) == before
    assert log_count(clean_db, project_id=p["id"]) == 0
    assert quota_count(clean_db, user_a.id) == 0


def test_property_23_foreign_project_looks_the_same_as_nonexistent_on_decision_and_ai_routes(user_a, user_b):
    p = create(user_a)
    missing = str(uuid4())
    for op, call in OPS.items():
        foreign = call(user_b.client, f"{BASE}/{p['id']}", "bass", "accepted")
        absent = call(user_b.client, f"{BASE}/{missing}", "bass", "accepted")
        assert foreign.status_code == absent.status_code == 404, op
        assert code(foreign) == code(absent) == "not_found"
        assert foreign.json()["error"].get("message") == absent.json()["error"].get("message"), op
        assert set(foreign.json()["error"]) == set(absent.json()["error"]), op
