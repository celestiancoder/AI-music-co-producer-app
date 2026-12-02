"""FastAPI dependencies: database session and the verified current user.

The user id comes only from the verified token (`sub`). Tests replace
`get_token_verifier` (or `get_current_user`) through `app.dependency_overrides`.
"""

import logging
from collections.abc import Iterator

from fastapi import Depends, Header, Request
from sqlalchemy.orm import Session, sessionmaker

from app.auth.supabase_hs256 import SupabaseHS256Verifier
from app.auth.supabase_jwks import SupabaseJwksVerifier
from app.auth.verifier import AuthUser, TokenVerifier, auth_unavailable, unauthorized
from app.config import Settings
from app.db.engine import create_app_engine
from app.errors import AppError

log = logging.getLogger(__name__)


def db_unavailable() -> AppError:
    return AppError(503, "db_unavailable", "The database is temporarily unavailable.")


def _session_factory(request: Request) -> sessionmaker[Session]:
    """Create the engine and session factory on first use (no connection is opened yet)."""
    state = request.app.state
    factory = getattr(state, "session_factory", None)
    if factory is None:
        settings: Settings = state.settings
        try:
            engine = create_app_engine(settings)
        except RuntimeError:
            raise db_unavailable() from None
        state.engine = engine
        factory = sessionmaker(bind=engine, expire_on_commit=False)
        state.session_factory = factory
    return factory


def get_db(request: Request) -> Iterator[Session]:
    """One SQLAlchemy session per request. Closed (and rolled back if open) afterwards."""
    session = _session_factory(request)()
    try:
        yield session
    finally:
        session.close()


def _build_verifier(settings: Settings) -> TokenVerifier:
    try:
        if settings.jwt_verify_mode == "hs256":
            return SupabaseHS256Verifier(
                secret=settings.supabase_jwt_secret or "",
                supabase_url=settings.supabase_url or "",
            )
        return SupabaseJwksVerifier(
            jwks_url=settings.supabase_jwks_url,
            supabase_url=settings.supabase_url or "",
        )
    except ValueError as exc:
        log.error("token verifier is not configured: %s", exc)
        raise auth_unavailable() from None


def get_token_verifier(request: Request) -> TokenVerifier:
    """Verifier chosen by JWT_VERIFY_MODE, built once per app."""
    state = request.app.state
    verifier = getattr(state, "token_verifier", None)
    if verifier is None:
        verifier = _build_verifier(state.settings)
        state.token_verifier = verifier
    return verifier


def get_current_user(
    authorization: str | None = Header(default=None),
    verifier: TokenVerifier = Depends(get_token_verifier),
) -> AuthUser:
    """Read `Authorization: Bearer <token>` and return the verified user, or 401."""
    if not authorization:
        raise unauthorized()
    parts = authorization.split(" ")
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1]:
        raise unauthorized()
    return verifier.verify(parts[1])
