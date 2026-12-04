"""Task 35.2: POST /api/v1/projects/{id}/ai/feedback (Req 20.2, 20.15; Property 23).

MockVerifier and rule-based provider only. No network.
"""

from __future__ import annotations

from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import text

from tests.test_ai_orchestrator import snapshot_dict
from tests.test_projects_api import code, create


def url(pid: str) -> str:
    return f"/api/v1/projects/{pid}/ai/feedback"


def recommend(user, pid: str) -> dict:
    res = user.client.post(f"/api/v1/projects/{pid}/ai/recommend", json={"snapshot": snapshot_dict()})
    assert res.status_code == 200, res.text
    return res.json()


def body(rid: str, rating: str = "up", sid: str = "s1") -> dict:
    return {"requestId": rid, "suggestionId": sid, "rating": rating}


def stored(api_app, rid: str) -> str | None:
    with api_app.state.engine.connect() as conn:
        return conn.execute(
            text("select user_feedback from ai_request_logs where id = :i"), {"i": rid}
        ).scalar_one()


def test_rating_is_stored_and_overwritten(api_app, user_a):
    p = create(user_a)
    data = recommend(user_a, p["id"])
    rid = data["requestId"]
    sid = data["suggestions"][0]["id"]
    res = user_a.client.post(url(p["id"]), json=body(rid, "up", sid))
    assert res.status_code == 204 and res.content == b""
    assert stored(api_app, rid) == "up"
    assert user_a.client.post(url(p["id"]), json=body(rid, "down", sid)).status_code == 204
    assert stored(api_app, rid) == "down"


def test_foreign_user_gets_404_and_row_unchanged(api_app, user_a, user_b):
    p = create(user_a)
    rid = recommend(user_a, p["id"])["requestId"]
    res = user_b.client.post(url(p["id"]), json=body(rid))
    assert res.status_code == 404 and code(res) == "not_found"
    assert stored(api_app, rid) is None
    # B's own project with A's log id is also 404.
    q = create(user_b)
    res = user_b.client.post(url(q["id"]), json=body(rid))
    assert res.status_code == 404 and code(res) == "not_found"
    assert stored(api_app, rid) is None


def test_log_row_of_other_project_is_404(api_app, user_a):
    p = create(user_a)
    rid = recommend(user_a, p["id"])["requestId"]
    q = create(user_a, name="Other")
    assert user_a.client.post(url(q["id"]), json=body(rid)).status_code == 404
    assert stored(api_app, rid) is None


def test_unknown_request_id_is_404(user_a):
    p = create(user_a)
    res = user_a.client.post(url(p["id"]), json=body(str(uuid4())))
    assert res.status_code == 404 and code(res) == "not_found"


def test_bad_rating_is_422(user_a):
    p = create(user_a)
    rid = recommend(user_a, p["id"])["requestId"]
    for rating in ("meh", "UP", "", None):
        res = user_a.client.post(url(p["id"]), json=body(rid, rating))
        assert res.status_code == 422 and code(res) == "validation_error"


def test_unauthenticated_is_401(api_app):
    with TestClient(api_app) as anon:
        res = anon.post(url(str(uuid4())), json=body(str(uuid4())))
    assert res.status_code == 401
