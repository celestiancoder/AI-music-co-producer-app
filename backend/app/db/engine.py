"""Engine factory. Pool and SSL options come from Settings; the URL is never logged.

SSL: put `?sslmode=require` in DATABASE_URL (needed for Supabase).
"""

from sqlalchemy import Engine, create_engine

from app.config import Settings


def create_app_engine(settings: Settings) -> Engine:
    if not settings.database_url:
        raise RuntimeError("DATABASE_URL is not set")
    connect_args: dict[str, object] = {"connect_timeout": settings.db_connect_timeout_seconds}
    if settings.db_connection_mode == "transaction":
        # Supabase transaction-mode pooler does not support prepared statements.
        connect_args["prepare_threshold"] = None
    return create_engine(
        settings.database_url,
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_timeout=settings.db_pool_timeout_seconds,
        pool_pre_ping=True,
        connect_args=connect_args,
    )
