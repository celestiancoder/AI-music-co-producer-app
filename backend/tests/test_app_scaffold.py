import socket

import pytest
from fastapi import APIRouter
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field

from app.config import Settings
from app.errors import AppError
from app.main import create_app

ORIGIN = "http://localhost:5173"


class Body(BaseModel):
    name: str = Field(min_length=1)
    bpm: int = Field(ge=40, le=240)


def make_client(**overrides) -> TestClient:
    settings = Settings(allowed_origins=[ORIGIN], max_body_bytes=1000, **overrides)
    app = create_app(settings)
    app.state.db_check = lambda s: True
    r = APIRouter()

    @r.post("/echo")
    def echo(body: Body) -> dict:
        return {"name": body.name}

    @r.get("/boom")
    def boom() -> None:
        raise RuntimeError("secret internal detail")

    @r.get("/limited")
    def limited() -> None:
        raise AppError(429, "rate_limited", "Slow down.", retry_after_seconds=7)

    app.include_router(r, prefix="/api/v1")
    return TestClient(app, raise_server_exceptions=False)


def test_health_needs_no_auth_and_reports_database():
    c = make_client()
    res = c.get("/api/v1/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "database": "up"}
    c.app.state.db_check = lambda s: False
    assert c.get("/api/v1/health").json() == {"status": "degraded", "database": "down"}


def test_request_id_is_generated_and_safe_incoming_id_is_kept():
    c = make_client()
    assert len(c.get("/api/v1/health").headers["x-request-id"]) == 36
    assert c.get("/api/v1/health", headers={"X-Request-ID": "abc-123"}).headers["x-request-id"] == "abc-123"
    bad = c.get("/api/v1/health", headers={"X-Request-ID": "a b<script>"})
    assert bad.headers["x-request-id"] != "a b<script>"


def test_validation_error_lists_field_names_in_envelope():
    res = make_client().post("/api/v1/echo", json={"name": "", "bpm": 999, "extra": 1})
    assert res.status_code == 422
    err = res.json()["error"]
    assert err["code"] == "validation_error"
    assert err["requestId"] == res.headers["x-request-id"]
    assert {d["field"] for d in err["details"]} >= {"name", "bpm"}
    assert "999" not in res.text


def test_not_found_and_unexpected_errors_use_envelope():
    c = make_client()
    nf = c.get("/api/v1/nope")
    assert nf.status_code == 404 and nf.json()["error"]["code"] == "not_found"
    boom = c.get("/api/v1/boom")
    assert boom.status_code == 500
    assert boom.json()["error"]["code"] == "internal_error"
    assert "secret" not in boom.text
    assert boom.json()["error"]["requestId"] == boom.headers["x-request-id"]


def test_app_error_carries_code_and_retry_after():
    res = make_client().get("/api/v1/limited")
    assert res.status_code == 429
    assert res.headers["retry-after"] == "7"
    assert res.json()["error"]["retryAfterSeconds"] == 7


def test_body_over_limit_returns_413_before_handler():
    c = make_client()
    res = c.post("/api/v1/echo", content=b"x" * 1001, headers={"content-type": "application/json"})
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "payload_too_large"


def test_body_over_limit_without_content_length_returns_413():
    c = make_client()

    def chunks():
        yield b'{"name": "'
        yield b"x" * 1500
        yield b'", "bpm": 120}'

    res = c.post("/api/v1/echo", content=chunks(), headers={"content-type": "application/json"})
    assert res.status_code == 413


def test_cors_allows_listed_origin_only():
    c = make_client()
    ok = c.get("/api/v1/health", headers={"Origin": ORIGIN})
    assert ok.headers["access-control-allow-origin"] == ORIGIN
    other = c.get("/api/v1/health", headers={"Origin": "http://evil.example"})
    assert "access-control-allow-origin" not in other.headers


def test_wildcard_origin_is_rejected_by_config():
    with pytest.raises(ValueError):
        Settings(allowed_origins=["*"])


def test_allowed_origins_parsed_from_env(monkeypatch):
    monkeypatch.setenv("ALLOWED_ORIGINS", "http://a.test, http://b.test")
    assert Settings().allowed_origins == ["http://a.test", "http://b.test"]


def test_real_network_requests_are_blocked():
    """Req 18.11: any real outbound request fails the test."""
    with pytest.raises(Exception) as info:
        socket.create_connection(("generativelanguage.googleapis.com", 443), timeout=1)
    assert "Socket" in type(info.value).__name__
