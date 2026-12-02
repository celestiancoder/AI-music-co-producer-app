"""Token verification. Routes depend on the TokenVerifier protocol only."""

from app.auth.verifier import AuthUser, TokenVerifier

__all__ = ["AuthUser", "TokenVerifier"]
