"""Task 25.8: POST /api/v1/projects/{id}/ai/recommend (Req 8.13, 9.6, 20.2, 22.1, 22.2).

Rule-based and Mock providers only. The Compose Postgres is used through the api_app fixtures.
"""

from __future__ import annotations

import logging
from uuid import UUID, uuid4

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.ai import inflight
from app.ai.providers.mock import MockProvider
from app.ai.providers.rule_based import RuleBasedProvider
from app.config import Settings
from app.db.repos import ai_logs
from app.deps import _build_primary_provider, get_db, get_orchestrator
from app.ai.orchestrator import AiOrchestrator
from tests.conftest import test_database_url
from tests.test_ai_orchestrator import snapshot_dict
from tests.test_projects_api import create, code


def url(project_id: str) -> str:
    return f"/api/v1/projects/{project_id}/ai/recommend"


def body(**kw) -> dict:
    return {"snapshot": snapshot_dict(), **kw}


def test_happy_path_rule_based(user_a):
    p = create(user_a)
    res = user_a.client.post(url(p["id"]), json=body())
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["provider"] == "rule_based"
    assert 1 <= len(data["suggestions"]) <= 3
    for s in data["suggestions"]:
        assert s["title"] and s["plainDescription"]


def test_response_shape_is_camel_case(user_a):
    p = create(user_a)
    data = user_a.client.post(url(p["id"]), json=body()).json()
    assert {"requestId", "provider", "targetLayer", "suggestions", "notices"} <= set(data)
    assert not any("_" in k for k in data)
    assert not any("_" in k for k in data["suggestions"][0])


def test_requires_token(user_a):
    p = create(user_a)
    res = user_a.client.post(url(p["id"]), json=body(), headers={"Authorization": ""})
    assert res.status_code == 401 and code(res) == "unauthorized"


def test_foreign_project_is_404(user_a, user_b):
    p = create(user_a)
    res = user_b.client.post(url(p["id"]), json=body())
    assert res.status_code == 404 and code(res) == "not_found"
    # The orchestrator never ran, so nothing was logged for user_b.
    assert user_b.client.post(url(str(uuid4())), json=body()).status_code == 404


def test_bad_snapshot_is_422_with_field_details(user_a):
    p = create(user_a)
    bad = snapshot_dict()
    bad["bpm"] = 9999
    res = user_a.client.post(url(p["id"]), json={"snapshot": bad})
    assert res.status_code == 422 and code(res) == "validation_error"
    assert any("bpm" in d["field"] for d in res.json()["error"]["details"])


def test_quota_exceeded_is_429_with_retry_after(api_app, db_engine, user_a):
    api_app.state.settings = Settings(database_url=test_database_url(), ai_quota_per_minute=1)
    p = create(user_a)
    with Session(db_engine) as s:
        ai_logs.insert_log(s, user_a.id, kind="recommend", outcome="ok", counts_toward_quota=True)
    res = user_a.client.post(url(p["id"]), json=body())
    assert res.status_code == 429 and code(res) == "rate_limited"
    assert int(res.headers["Retry-After"]) >= 1


def test_request_in_progress_is_429(user_a):
    p = create(user_a)
    with inflight.guard(user_a.id, UUID(p["id"])):
        res = user_a.client.post(url(p["id"]), json=body())
    assert res.status_code == 429 and code(res) == "request_in_progress"


def test_mock_provider_override_returns_canned_output(api_app, user_a):
    p = create(user_a)
    canned = RuleBasedProvider().generate  # build valid LlmOutput from the offline provider
    mock = MockProvider(lambda inp: canned(inp, timeout_s=1).output)

    def build(request: Request, db: Session = Depends(get_db)) -> AiOrchestrator:
        return AiOrchestrator(db, request.app.state.settings, mock, RuleBasedProvider())

    api_app.dependency_overrides[get_orchestrator] = build
    res = user_a.client.post(url(p["id"]), json=body())
    assert res.status_code == 200, res.text
    assert mock.call_count == 1
    assert res.json()["provider"] == "gemini" and res.json()["model"] == "mock-model"


def test_gemini_without_key_falls_back_to_rule_based(caplog):
    with caplog.at_level(logging.WARNING, logger="app.deps"):
        provider = _build_primary_provider(Settings(ai_provider="gemini"))
    assert provider.name == "rule_based"
    assert "rule-based" in caplog.text


def test_no_token_or_key_in_response_or_logs(api_app, user_a, caplog):
    secret = "fake-secret-key-9f8e7d"
    api_app.state.settings = Settings(
        database_url=test_database_url(), gemini_api_key=secret, gemini_model="some-model"
    )
    p = create(user_a)
    token = user_a.client.headers["Authorization"].split(" ")[1]
    with caplog.at_level(logging.DEBUG):
        res = user_a.client.post(url(p["id"]), json=body())
    assert token not in res.text and token not in caplog.text
    assert secret not in res.text and secret not in caplog.text


def test_openapi_exposes_route(api_app):
    schema = api_app.openapi()
    assert "post" in schema["paths"]["/api/v1/projects/{project_id}/ai/recommend"]
    assert "AiRecommendResponse" in schema["components"]["schemas"]
