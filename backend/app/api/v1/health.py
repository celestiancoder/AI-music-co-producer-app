"""GET /api/v1/health: no auth, reports whether the database is reachable (Req 20.19).

It runs SELECT 1 on the app's shared, pooled engine (`app.deps.get_engine`). It never builds an
engine per call: against a far pooler a fresh engine cost about 7 s (a new connection plus
SQLAlchemy's one-time setup). On a warm pooled connection the check is one or two round trips.

The check runs in a background thread with a wall-clock budget, so a slow or hung database makes
/health answer "down" within HEALTH_DB_BUDGET_SECONDS instead of hanging. Only one check runs at a
time; calls made while it is still running wait on that same check, so threads never pile up.
It never raises and never logs the URL.
"""

import logging
import threading
import time
from collections.abc import Callable
from typing import Literal

from fastapi import APIRouter, FastAPI, Request
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel
from sqlalchemy import Engine, text

from app.db.engine import describe_db_error
from app.deps import get_engine

router = APIRouter(tags=["health"])
log = logging.getLogger(__name__)

# Keep this below the Docker healthcheck timeout (docker-compose.yml: urllib 4.5 s, timeout 5 s).
HEALTH_DB_BUDGET_SECONDS = 3.5

DbCheck = Callable[[FastAPI], bool]


class HealthResponse(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    status: str
    database: Literal["up", "down"]


def _select_one(engine: Engine) -> bool:
    # Autocommit: no BEGIN and no ROLLBACK, so a warm connection needs a single round trip.
    with engine.connect() as conn:
        conn.execution_options(isolation_level="AUTOCOMMIT").execute(text("SELECT 1"))
    return True


class _Probe:
    """One SELECT 1 running in a daemon thread (a hung probe never blocks shutdown)."""

    def __init__(self, engine: Engine) -> None:
        self.finished = threading.Event()
        self.ok = False
        self.error: str | None = None
        threading.Thread(target=self._run, args=(engine,), name="health-db-probe", daemon=True).start()

    def _run(self, engine: Engine) -> None:
        try:
            self.ok = _select_one(engine)
        except Exception as exc:  # noqa: BLE001
            self.error = describe_db_error(exc)
        finally:
            self.finished.set()


class DatabaseProbe:
    """Single-flight database check with a time budget. Never raises."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._current: _Probe | None = None

    def check(self, engine: Engine, budget_seconds: float) -> bool:
        with self._lock:
            probe = self._current
            if probe is None or probe.finished.is_set():
                probe = _Probe(engine)
                self._current = probe
        if not probe.finished.wait(budget_seconds):
            log.warning("health: database check took longer than %.1f s", budget_seconds)
            return False
        if probe.error is not None:
            log.warning("health: database unreachable (%s)", probe.error)
        return probe.ok


_probe_lock = threading.Lock()


def _app_probe(app: FastAPI) -> DatabaseProbe:
    with _probe_lock:
        probe: DatabaseProbe | None = getattr(app.state, "db_probe", None)
        if probe is None:
            probe = app.state.db_probe = DatabaseProbe()
        return probe


def check_database(app: FastAPI) -> bool:
    """SELECT 1 on the shared engine within the budget. Never raises; never logs the URL."""
    started = time.monotonic()
    try:
        if not app.state.settings.database_url:
            return False
        engine = get_engine(app)  # the first call may wait for the startup prewarm to build it
        remaining = max(0.0, HEALTH_DB_BUDGET_SECONDS - (time.monotonic() - started))
        return _app_probe(app).check(engine, remaining)
    except Exception as exc:  # noqa: BLE001
        log.warning("health: database check failed (%s)", describe_db_error(exc))
        return False


@router.get("/health", response_model=HealthResponse, response_model_by_alias=True)
def health(request: Request) -> HealthResponse:
    check: DbCheck = getattr(request.app.state, "db_check", check_database)
    reachable = check(request.app)
    return HealthResponse(
        status="ok" if reachable else "degraded",
        database="up" if reachable else "down",
    )
