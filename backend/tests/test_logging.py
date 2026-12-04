"""Task 33.6: structured JSON logging with redaction (Req 22.6, 10.5)."""

import io
import json
import logging
import string
from uuid import uuid4

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.auth.mock import MockVerifier
from app.config import Settings
from app.deps import get_token_verifier
from app.logging_config import (
    JsonFormatter,
    RedactionFilter,
    clear_secrets,
    hash_user_id,
    redact_text,
    redact_value,
    register_secret,
    register_settings_secrets,
)
from app.main import create_app
from fastapi.testclient import TestClient

ALNUM = string.ascii_letters + string.digits
# The prefix keeps a generated secret from colliding with field names or the [REDACTED] marker.
secret_st = st.text(alphabet=ALNUM, min_size=8, max_size=40).map(lambda s: "zq9" + s)


@pytest.fixture(autouse=True)
def _reset_secrets():
    clear_secrets()
    yield
    clear_secrets()


@pytest.fixture
def capture():
    """Attach a JSON handler (filter + formatter) to the `app` logger and return its stream."""
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.addFilter(RedactionFilter())
    handler.setFormatter(JsonFormatter())
    logger = logging.getLogger("app")
    old_level = logger.level
    logger.setLevel(logging.DEBUG)
    logger.addHandler(handler)
    yield stream
    logger.removeHandler(handler)
    logger.setLevel(old_level)


def emit(stream: io.StringIO, message: str, *args, **extra) -> str:
    logging.getLogger("app.test").info(message, *args, extra=extra)
    return stream.getvalue()


# --- Redaction -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "Authorization: Bearer abc.def.ghi-secret",
        "calling with api_key=sk-12345678",
        "GEMINI_API_KEY=AIzaSy12345678",
        "password: hunter2hunter2",
        "postgresql://user:p4ssw0rd@db.example.com:5432/postgres",
        "token eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJl",
        "service_role_key=eyJabcdefgh.ijklmnopqr.stuvwxyz",
    ],
)
def test_redact_text_hides_secret_shapes(text):
    out = redact_text(text)
    for leaked in ("abc.def.ghi-secret", "sk-12345678", "AIzaSy12345678", "hunter2hunter2", "p4ssw0rd", "c2lnbmF0dXJl", "stuvwxyz"):
        assert leaked not in out
    assert "[REDACTED]" in out


def test_database_url_keeps_host_but_not_password():
    assert redact_text("postgresql://u:pw123456@host:5432/db") == "postgresql://u:[REDACTED]@host:5432/db"


def test_configured_settings_secrets_are_redacted_anywhere():
    register_settings_secrets(
        Settings(gemini_api_key="plainkey-123456", database_url="postgresql+psycopg://u:dbpass99@h/db")
    )
    out = redact_text("oops plainkey-123456 and dbpass99 appeared")
    assert "plainkey-123456" not in out and "dbpass99" not in out


def test_content_and_sensitive_extra_fields_are_dropped():
    out = redact_value(
        {"snapshot": {"tracks": [1, 2]}, "api_key": "x", "nested": {"Authorization": "y", "ok": "fine"}}
    )
    assert out["snapshot"] == "[OMITTED]"
    assert out["api_key"] == "[REDACTED]"
    assert out["nested"] == {"Authorization": "[REDACTED]", "ok": "fine"}


def test_hash_user_id_is_stable_and_not_the_raw_id():
    uid = uuid4()
    h = hash_user_id(uid)
    assert h == hash_user_id(uid) and str(uid) not in h and len(h) == 16
    assert h != hash_user_id(uuid4())


@settings(max_examples=100, deadline=None)
@given(secret=secret_st, other=secret_st, style=st.sampled_from(["plain", "kv", "bearer", "extra", "arg", "url"]))
def test_property_random_secrets_never_appear_in_log_output(secret, other, style):
    """Redaction property: secrets embedded in messages, args or extra fields never reach the output."""
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.addFilter(RedactionFilter())
    handler.setFormatter(JsonFormatter())
    logger = logging.getLogger("app.prop")
    logger.setLevel(logging.INFO)
    logger.addHandler(handler)
    try:
        clear_secrets()
        if style == "plain":
            register_secret(secret)
            logger.info("failure near %s end", secret)
        elif style == "kv":
            logger.info("request failed password=%s retry", secret)
        elif style == "bearer":
            logger.info("header Authorization: Bearer %s", secret)
        elif style == "extra":
            logger.info("event", extra={"api_key": secret, "detail": {"token": secret}})
        elif style == "arg":
            register_secret(secret)
            logger.info("value=%s other=%s", other, secret)
        else:
            logger.info("connect postgresql://user:%s@host:5432/db", secret)
    finally:
        logger.removeHandler(handler)
    output = stream.getvalue()
    assert secret not in output
    json.loads(output)  # still valid JSON


# --- Formatter -------------------------------------------------------------------------------


def test_formatter_emits_valid_json_with_required_fields(capture):
    out = emit(capture, "hello %s", "world", request_id="r1", route="/api/v1/me", status=200)
    line = json.loads(out.strip())
    assert {"ts", "level", "logger", "message"} <= line.keys()
    assert line["message"] == "hello world"
    assert line["request_id"] == "r1" and line["route"] == "/api/v1/me" and line["status"] == 200


def test_formatter_redacts_exception_tracebacks(capture):
    register_secret("supersecret-value")
    try:
        raise RuntimeError("boom supersecret-value")
    except RuntimeError:
        logging.getLogger("app.test").exception("failed")
    out = capture.getvalue()
    assert "supersecret-value" not in out
    assert "RuntimeError" in json.loads(out)["exception"]


# --- Middleware ------------------------------------------------------------------------------


def make_client() -> TestClient:
    app = create_app(Settings())
    app.dependency_overrides[get_token_verifier] = lambda: MockVerifier()
    return TestClient(app, raise_server_exceptions=False)


def access_lines(stream: io.StringIO) -> list[dict]:
    return [json.loads(x) for x in stream.getvalue().splitlines() if x.strip()]


def test_middleware_logs_one_line_with_hashed_user_id_and_no_raw_sub_or_token(capture):
    uid = uuid4()
    token = f"test:{uid}"
    res = make_client().get(
        "/api/v1/me", headers={"Authorization": f"Bearer {token}", "X-Request-ID": "req-123"}
    )
    assert res.status_code == 200
    lines = [l for l in access_lines(capture) if l["logger"] == "app.access"]
    assert len(lines) == 1
    line = lines[0]
    assert line["request_id"] == "req-123"
    assert line["method"] == "GET" and line["route"] == "/api/v1/me" and line["status"] == 200
    assert isinstance(line["latency_ms"], (int, float)) and line["latency_ms"] >= 0
    assert line["user_id_hash"] == hash_user_id(uid)
    raw = capture.getvalue()
    assert str(uid) not in raw and token not in raw


def test_middleware_logs_route_template_and_null_user_when_unauthenticated(capture):
    res = make_client().get(f"/api/v1/projects/{uuid4()}")
    assert res.status_code == 401
    line = [l for l in access_lines(capture) if l["logger"] == "app.access"][0]
    assert line["route"] == "/api/v1/projects/{project_id}" or "{" in line["route"]
    assert line["status"] == 401 and line["user_id_hash"] is None


def test_middleware_never_logs_request_body(capture):
    marker = "UNIQUE-BODY-MARKER-12345"
    make_client().post(
        "/api/v1/projects",
        json={"name": marker, "document": {"notes": marker}},
        headers={"Authorization": f"Bearer test:{uuid4()}"},
    )
    assert marker not in capture.getvalue()
