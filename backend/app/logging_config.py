"""Structured JSON logging with redaction (Req 22.6, 10.5).

One JSON object per line. Nothing sensitive is written: API keys, tokens, database
passwords, the service-role key and full Project contents are removed before output.
The user id is only ever logged as a salted hash of the verified token `sub`.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import sys
import time
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

from starlette.types import ASGIApp, Message, Receive, Scope, Send

REDACTED = "[REDACTED]"
OMITTED = "[OMITTED]"
ACCESS_LOGGER = "app.access"
_MIN_SECRET_LEN = 6

# Field names whose values are never logged.
_SENSITIVE_KEY = re.compile(
    r"authorization|api[_-]?key|apikey|token|password|passwd|secret|service[_-]?role|"
    r"cookie|credential|database[_-]?url|private[_-]?key|jwt",
    re.IGNORECASE,
)
# Field names that hold user content (whole Projects, request bodies, prompts). Never logged.
_CONTENT_KEY = re.compile(r"^(snapshot|document|project|body|notes|tracks|content|prompt|instruction)$", re.IGNORECASE)

_BEARER = re.compile(r"(?i)\bbearer\s+[^\s\"',;]+")
_JWT = re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*)?")
_URL_CREDENTIALS = re.compile(r"([A-Za-z][A-Za-z0-9+.-]*://[^:/\s@]*):([^@\s/]+)@")
_KEY_VALUE = re.compile(
    r"""(?ix)
    (?P<key>[\w.-]*(?:authorization|api[_-]?key|apikey|token|password|passwd|secret|
        service[_-]?role[\w-]*|database[_-]?url|private[_-]?key)[\w.-]*)
    (?P<sep>["']?\s*[:=]\s*["']?)
    (?P<val>(?:bearer\s+)?[^\s"',;&}]+)
    """
)

_secrets: set[str] = set()


def register_secret(value: str | None) -> None:
    """Remember a configured secret so it is removed wherever it appears in a log."""
    if value and len(value) >= _MIN_SECRET_LEN:
        _secrets.add(value)


def clear_secrets() -> None:
    _secrets.clear()


def register_settings_secrets(settings: Any) -> None:
    """Register the secret values from Settings and the environment (never logged)."""
    for name in ("gemini_api_key", "supabase_jwt_secret"):
        register_secret(getattr(settings, name, None))
    for url in (getattr(settings, "database_url", None), os.environ.get("DATABASE_URL")):
        if url:
            try:
                register_secret(urlparse(url).password)
            except ValueError:
                pass
    for env_name in ("GEMINI_API_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY", "SUPABASE_JWT_SECRET"):
        register_secret(os.environ.get(env_name))


def redact_text(text: str) -> str:
    """Remove secrets from free text."""
    for secret in sorted(_secrets, key=len, reverse=True):
        text = text.replace(secret, REDACTED)
    text = _BEARER.sub(f"Bearer {REDACTED}", text)
    text = _JWT.sub(REDACTED, text)
    text = _URL_CREDENTIALS.sub(lambda m: f"{m.group(1)}:{REDACTED}@", text)
    return _KEY_VALUE.sub(lambda m: f"{m.group('key')}{m.group('sep')}{REDACTED}", text)


def redact_value(value: Any, key: str | None = None, _depth: int = 0) -> Any:
    """Redact a structured value. The key name decides whether the value is dropped."""
    if key is not None:
        if _SENSITIVE_KEY.search(key):
            return REDACTED
        if _CONTENT_KEY.match(key):
            return OMITTED
    if _depth > 6:
        return OMITTED
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, dict):
        return {str(k): redact_value(v, str(k), _depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [redact_value(v, None, _depth + 1) for v in value]
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return redact_text(str(value))


def hash_user_id(user_id: object) -> str:
    """Salted, truncated HMAC-SHA256 of the verified user id. Never the raw id."""
    salt = os.environ.get("LOG_HASH_SALT", "coproducer-log-salt").encode()
    return hmac.new(salt, str(user_id).encode(), hashlib.sha256).hexdigest()[:16]


_STANDARD_ATTRS = set(logging.LogRecord("", 0, "", 0, "", (), None).__dict__) | {"message", "asctime", "taskName"}


class RedactionFilter(logging.Filter):
    """Redacts the message, its arguments and extra fields on the record itself."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            record.msg = redact_text(record.getMessage())
        except Exception:  # bad format args: never let logging raise
            record.msg = redact_text(str(record.msg))
        record.args = None
        for name in list(record.__dict__):
            if name not in _STANDARD_ATTRS:
                setattr(record, name, redact_value(record.__dict__[name], name))
        return True


class JsonFormatter(logging.Formatter):
    """One JSON object per line. Redacts again here as a second line of defence."""

    def format(self, record: logging.LogRecord) -> str:
        data: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "message": redact_text(record.getMessage()),
        }
        for name, value in record.__dict__.items():
            if name not in _STANDARD_ATTRS:
                data[name] = redact_value(value, name)
        if record.exc_info:
            data["exception"] = redact_text(self.formatException(record.exc_info))
        return json.dumps(data, default=str, ensure_ascii=False)


class _CurrentStderrHandler(logging.StreamHandler):
    """Writes to whatever sys.stderr is at emit time (safe with pytest capture)."""

    def __init__(self) -> None:
        super().__init__(sys.stderr)

    @property
    def stream(self):  # type: ignore[override]
        return sys.stderr

    @stream.setter
    def stream(self, value) -> None:
        pass


_HANDLER_FLAG = "_coproducer_json"


def configure_logging(settings: Any | None = None, level: int = logging.INFO) -> None:
    """Install the JSON handler on the `app` logger. Safe to call more than once."""
    if settings is not None:
        register_settings_secrets(settings)
    logger = logging.getLogger("app")
    logger.setLevel(level)
    if any(getattr(h, _HANDLER_FLAG, False) for h in logger.handlers):
        return
    handler = _CurrentStderrHandler()
    setattr(handler, _HANDLER_FLAG, True)
    handler.addFilter(RedactionFilter())
    handler.setFormatter(JsonFormatter())
    logger.addHandler(handler)


def _route_template(scope: Scope, route: Any) -> str:
    """Route template such as /api/v1/projects/{project_id}. Never the raw path (it holds ids).

    Newer FastAPI keeps only the router-relative path on the matched route, so the literal
    prefix is taken from the request path: the leading segments the template does not cover.
    """
    template = getattr(route, "path", None)
    if not template:
        return "unmatched"
    actual = [s for s in scope.get("path", "").split("/") if s]
    own = [s for s in template.split("/") if s]
    prefix_len = len(actual) - len(own)
    if prefix_len > 0:
        prefix = "/" + "/".join(actual[:prefix_len])
        return prefix + (template if template != "/" else "")
    return template


class AccessLogMiddleware:
    """Logs one JSON line per request. Never reads request or response bodies.

    Put it inside the request-id middleware so the request id is already on the scope.
    `get_current_user` stores the verified user id on `scope["state"]["user_id"]`.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self.logger = logging.getLogger(ACCESS_LOGGER)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = time.perf_counter()
        status = 500

        async def send_wrapper(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            state = scope.get("state", {})
            route = scope.get("route")
            user_id = state.get("user_id")
            self.logger.info(
                "request",
                extra={
                    "request_id": state.get("request_id", "unknown"),
                    "method": scope.get("method", ""),
                    "route": _route_template(scope, route),
                    "status": status,
                    "latency_ms": round((time.perf_counter() - started) * 1000, 2),
                    "user_id_hash": hash_user_id(user_id) if user_id is not None else None,
                },
            )
