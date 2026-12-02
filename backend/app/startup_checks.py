"""Startup check: refuse to start if a secret key is exposed through a VITE_ variable (Req 21.23, 10.5).

VITE_ variables are shipped to the browser, so they must never hold a secret.
Only variable names are reported. Values are never printed or logged.
"""

import base64
import json
import os
import re
from collections.abc import Mapping

_SECRET_NAME = re.compile(r"(SERVICE_?ROLE|SECRET_KEY|JWT_SECRET|GEMINI|DATABASE|DB_PASSWORD)", re.I)
_SECRET_VALUE = re.compile(r"^sb_secret_")
_JWT_LIKE = re.compile(r"^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$")


class ExposedSecretError(RuntimeError):
    pass


def _jwt_role(token: str) -> str | None:
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        return json.loads(base64.urlsafe_b64decode(payload)).get("role")
    except Exception:
        return None


def find_exposed_secrets(env: Mapping[str, str]) -> list[str]:
    bad: list[str] = []
    for name, value in env.items():
        if not name.startswith("VITE_"):
            continue
        v = (value or "").strip()
        if _SECRET_NAME.search(name) and v:
            bad.append(name)
        elif _SECRET_VALUE.match(v):
            bad.append(name)
        elif _JWT_LIKE.match(v) and _jwt_role(v) == "service_role":
            bad.append(name)
    return bad


def assert_no_exposed_secrets(env: Mapping[str, str] | None = None) -> None:
    bad = find_exposed_secrets(os.environ if env is None else env)
    if bad:
        raise ExposedSecretError(
            "Refusing to start: a secret key is exposed through VITE_ variable(s): "
            + ", ".join(bad)
            + ". Remove it. Only the public publishable key may use VITE_."
        )
