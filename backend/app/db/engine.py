"""Engine factory. Pool and SSL options come from Settings; the URL is never logged.

SSL: put `?sslmode=require` in DATABASE_URL (needed for Supabase).

Why the pool is set up this way (measured from India to a Sydney Supabase pooler, ~400 ms per
round trip):
- A new connection costs about 6 round trips (TCP, SSL request, TLS, auth), about 2.4 s. The first
  connection of an engine also runs SQLAlchemy's dialect setup, about 3.5 s more. So connections are
  opened once and reused, and `prewarm` opens them in the background at startup.
- `pool_pre_ping` would add one round trip (~400 ms) to every request. Instead a connection is pinged
  only when it sat idle for `db_ping_after_idle_seconds` (default 30 s). A connection used a moment
  ago is almost never dead. If a ping fails, the pool drops its connections and opens a new one,
  exactly like `pool_pre_ping`.
- `pool_use_lifo`: reuse the most recently returned connection, so the busy one stays warm (the
  Docker healthcheck touches it every 30 s) and spare ones age out.
- `pool_recycle` (default 30 min) replaces old connections as a backstop. Supabase does not publish
  its pooler idle timeout; a connection idle for 7.5 min was still fine in testing.
- TCP keepalives every 30 s keep home-router and Docker NAT entries alive and notice a dead peer
  within about a minute.
"""

import logging
import time

from sqlalchemy import Engine, create_engine, event, exc, text

from app.config import Settings

log = logging.getLogger(__name__)

_IDLE_SINCE = "coproducer_idle_since"
# libpq TCP keepalive settings (seconds, count). Client-side socket options, safe with any server.
_KEEPALIVES = {"keepalives": 1, "keepalives_idle": 30, "keepalives_interval": 10, "keepalives_count": 3}


def create_app_engine(settings: Settings) -> Engine:
    if not settings.database_url:
        raise RuntimeError("DATABASE_URL is not set")
    connect_args: dict[str, object] = {"connect_timeout": settings.db_connect_timeout_seconds, **_KEEPALIVES}
    if settings.db_connection_mode == "transaction":
        # Supabase transaction-mode pooler does not support prepared statements.
        connect_args["prepare_threshold"] = None
    engine = create_engine(
        settings.database_url,
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_timeout=settings.db_pool_timeout_seconds,
        pool_recycle=settings.db_pool_recycle_seconds,
        pool_use_lifo=True,
        pool_pre_ping=False,  # replaced by the idle-only ping below
        connect_args=connect_args,
    )
    _install_idle_ping(engine, settings.db_ping_after_idle_seconds)
    return engine


def _install_idle_ping(engine: Engine, idle_seconds: float) -> None:
    """Ping a reused connection only when it was idle for at least `idle_seconds`."""

    @event.listens_for(engine, "checkin")
    def _mark_idle(dbapi_connection, record) -> None:  # type: ignore[no-untyped-def]
        if dbapi_connection is not None:
            record.info[_IDLE_SINCE] = time.monotonic()

    @event.listens_for(engine, "checkout")
    def _ping_if_idle(dbapi_connection, record, proxy) -> None:  # type: ignore[no-untyped-def]
        # `record.info` is cleared when a connection is replaced, so a new connection is never pinged.
        idle_since = record.info.get(_IDLE_SINCE)
        if idle_since is None or time.monotonic() - idle_since < idle_seconds:
            return
        try:
            alive = engine.dialect.do_ping(dbapi_connection)
        except Exception:  # noqa: BLE001  any failure means the connection is not usable
            alive = False
        if not alive:
            # Same as pool_pre_ping: drop every pooled connection made before now, then reconnect.
            raise exc.InvalidatePoolError("idle connection failed the ping")


def describe_db_error(err: BaseException) -> str:
    """Error class names only, e.g. "OperationalError/ConnectionTimeout". Never the message or URL."""
    name = type(err).__name__
    orig = getattr(err, "orig", None)
    return f"{name}/{type(orig).__name__}" if orig is not None else name


def prewarm(engine: Engine, connections: int) -> int:
    """Open up to `connections` pooled connections and return them to the pool.

    Runs SELECT 1 on each, which also does SQLAlchemy's one-time dialect setup. Never raises;
    returns how many connections were opened. Logs only timings and the error type, never the URL.
    """
    started = time.perf_counter()
    opened = []
    try:
        # Hold all of them open at once, so the pool really keeps `connections` of them.
        for _ in range(max(0, connections)):
            conn = engine.connect()
            try:
                conn.execute(text("SELECT 1"))
            except Exception:
                conn.close()
                raise
            opened.append(conn)
    except Exception as err:  # noqa: BLE001
        log.warning("db pool prewarm stopped after %d connection(s) (%s)", len(opened), describe_db_error(err))
    finally:
        for conn in opened:
            try:
                conn.close()
            except Exception:  # noqa: BLE001
                pass
    if opened:
        log.info(
            "db pool prewarmed connections=%d ms=%d", len(opened), round((time.perf_counter() - started) * 1000)
        )
    return len(opened)
