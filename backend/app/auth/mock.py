"""MockVerifier for tests. No signatures, no network.

Token format: ``test:<uuid>[:anon=true|false][:exp=<unix seconds>][:aud=<audience>]``.
Parts omitted from the token fall back to the constructor defaults.
"""

import time
from collections.abc import Callable
from uuid import UUID, uuid4

from app.auth.verifier import EXPECTED_AUDIENCE, AuthUser, unauthorized


class MockVerifier:
    def __init__(
        self,
        *,
        user_id: UUID | None = None,
        is_anonymous: bool = False,
        expires_at: float | None = None,
        audience: str = EXPECTED_AUDIENCE,
        now: Callable[[], float] = time.time,
    ) -> None:
        self.user_id = user_id or uuid4()
        self.is_anonymous = is_anonymous
        self.expires_at = expires_at  # None = never expires
        self.audience = audience
        self._now = now

    def verify(self, token: str) -> AuthUser:
        parts = token.split(":")
        if len(parts) < 2 or parts[0] != "test":
            raise unauthorized()
        try:
            user_id = UUID(parts[1])
        except ValueError:
            raise unauthorized() from None
        anon, exp, aud = self.is_anonymous, self.expires_at, self.audience
        for part in parts[2:]:
            key, _, value = part.partition("=")
            if key == "anon" and value in ("true", "false"):
                anon = value == "true"
            elif key == "exp":
                try:
                    exp = float(value)
                except ValueError:
                    raise unauthorized() from None
            elif key == "aud":
                aud = value
            else:
                raise unauthorized()
        if aud != EXPECTED_AUDIENCE:
            raise unauthorized()
        if exp is not None and exp <= self._now():
            raise unauthorized()
        return AuthUser(id=user_id, is_anonymous=anon)
