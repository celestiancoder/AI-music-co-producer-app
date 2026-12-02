"""TokenVerifier protocol and the claim checks shared by every implementation."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Protocol
from uuid import UUID

from app.errors import AppError

EXPECTED_AUDIENCE = "authenticated"


@dataclass(frozen=True)
class AuthUser:
    id: UUID
    is_anonymous: bool


class TokenVerifier(Protocol):
    def verify(self, token: str) -> AuthUser:
        """Return the user for a valid token. Raises AppError 401 `unauthorized`
        (or 503 `auth_unavailable`)."""
        ...


def unauthorized() -> AppError:
    # Generic message on purpose: never say which check failed.
    return AppError(401, "unauthorized", "Authentication required.")


def auth_unavailable() -> AppError:
    return AppError(503, "auth_unavailable", "Sign-in is temporarily unavailable.")


def issuer_from_url(supabase_url: str) -> str:
    return f"{supabase_url.rstrip('/')}/auth/v1"


def user_from_claims(claims: Mapping[str, Any]) -> AuthUser:
    """Build the AuthUser from already signature-verified claims."""
    sub = claims.get("sub")
    if not isinstance(sub, str):
        raise unauthorized()
    try:
        user_id = UUID(sub)
    except ValueError:
        raise unauthorized() from None
    return AuthUser(id=user_id, is_anonymous=bool(claims.get("is_anonymous", False)))
