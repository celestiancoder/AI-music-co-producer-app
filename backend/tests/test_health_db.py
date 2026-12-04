"""Task 14.3 performance fix: /health and the shared pooled engine (Req 20.19, 20.2).

/health must reuse the app's pooled engine, never build an engine per call, never raise, and
answer within its time budget. Runs against the Docker Compose Postgres only (loopback). The
unreachable database is 127.0.0.1:1, which refuses at once. No external network.
"""

import statistics
import threading
import time

import sqlalchemy
from fastapi.testclient import TestClient
from sqlalchemy import event, text

from app.api.v1 import health as health_module
from app.config import Settings
from app.db import engine as engine_module
from app.db.engine import create_app_engine, prewarm
from app.deps import get_engine, start_pool_prewarm
from app.main import create_app
from tests.conftest import test_database_url

SECRET = "s3cret-pw-x"
UNREACHABLE_URL = f"postgresql+psycopg://coproducer:{SECRET}@127.0.0.1:1/coproducer"
UP = {"status": "ok", "database": "up"}
DOWN = {"status": "degraded", "database": "down"}


def _forbid_create_engine(monkeypatch) -> None:
    def fail(*args, **kwargs):
        raise AssertionError("create_engine was called during /health")

    monkeypatch.setattr(sqlalchemy, "create_engine", fail)
    monkeypatch.setattr(engine_module, "create_engine", fail)
    monkeypatch.setattr(health_module, "create_engine", fail, raising=False)


def _count_pings(engine) -> list[int]:
    pings: list[int] = []
    original = engine.dialect.do_ping

    def counting(dbapi_connection):
        pings.append(1)
        return original(dbapi_connection)

    engine.dialect.do_ping = counting
    return pings


# --- /health -----------------------------------------------------------------------------------


def test_health_reuses_the_shared_engine_and_never_creates_one_per_call(api_app, monkeypatch):
    engine = get_engine(api_app)  # the app's one engine, built before create_engine is forbidden
    new_connections: list[int] = []
    event.listen(engine, "connect", lambda *args: new_connections.append(1))
    _forbid_create_engine(monkeypatch)

    client = TestClient(api_app)
    for _ in range(5):
        res = client.get("/api/v1/health")
        assert res.status_code == 200
        assert res.json() == UP

    assert api_app.state.engine is engine
    assert len(new_connections) == 1  # one pooled connection, reused by every call


def test_health_and_requests_share_one_engine(user_a, api_app):
    assert user_a.client.get("/api/v1/projects").status_code == 200
    engine = api_app.state.engine
    assert user_a.client.get("/api/v1/health").json() == UP
    assert get_engine(api_app) is engine


def test_health_is_fast_on_the_local_database(api_app):
    client = TestClient(api_app)
    assert client.get("/api/v1/health").json() == UP  # opens the pooled connection
    times = []
    for _ in range(10):
        started = time.perf_counter()
        res = client.get("/api/v1/health")
        times.append(time.perf_counter() - started)
        assert res.json() == UP
    # The check itself takes ~2 ms locally; the margin covers TestClient overhead on a busy machine.
    assert statistics.median(times) < 0.5
    assert max(times) < 1.0


def test_health_reports_down_without_raising_when_the_database_is_unreachable(caplog):
    app = create_app(Settings(database_url=UNREACHABLE_URL, db_connect_timeout_seconds=1))
    # `with` runs startup too: the background prewarm must not block or crash it.
    with TestClient(app) as client:
        started = time.perf_counter()
        res = client.get("/api/v1/health")
        elapsed = time.perf_counter() - started
    assert res.status_code == 200
    assert res.json() == DOWN
    assert elapsed < health_module.HEALTH_DB_BUDGET_SECONDS + 1
    assert SECRET not in caplog.text
    assert "127.0.0.1:1" not in caplog.text


def test_health_reports_down_without_database_url():
    client = TestClient(create_app(Settings(database_url=None)))
    assert client.get("/api/v1/health").json() == DOWN


def test_health_answers_within_budget_when_the_check_hangs(monkeypatch):
    release = threading.Event()
    calls: list[int] = []

    def hung(engine) -> bool:
        calls.append(1)
        release.wait(5)
        return True

    monkeypatch.setattr(health_module, "_select_one", hung)
    monkeypatch.setattr(health_module, "HEALTH_DB_BUDGET_SECONDS", 0.2)
    client = TestClient(create_app(Settings(database_url=UNREACHABLE_URL)))
    try:
        for _ in range(2):
            started = time.perf_counter()
            res = client.get("/api/v1/health")
            assert time.perf_counter() - started < 1.0
            assert res.status_code == 200
            assert res.json() == DOWN
        assert len(calls) == 1  # the second call waited on the same check: no thread pile-up
    finally:
        release.set()


# --- pool behaviour ----------------------------------------------------------------------------


def test_recently_used_connection_is_not_pinged_but_an_idle_one_is(db_engine):
    url = test_database_url()
    hot = create_app_engine(Settings(database_url=url, db_ping_after_idle_seconds=3600))
    always = create_app_engine(Settings(database_url=url, db_ping_after_idle_seconds=0))
    try:
        for engine, expected_pings in ((hot, 0), (always, 2)):
            pings = _count_pings(engine)
            for _ in range(3):
                with engine.connect() as conn:
                    conn.execute(text("SELECT 1"))
            # The first checkout is a new connection and is never pinged.
            assert len(pings) == expected_pings
    finally:
        hot.dispose()
        always.dispose()


def test_dead_idle_connection_is_replaced_on_checkout(db_engine):
    engine = create_app_engine(Settings(database_url=test_database_url(), db_ping_after_idle_seconds=0))
    try:
        with engine.connect() as conn:
            pid = conn.execute(text("SELECT pg_backend_pid()")).scalar_one()
        with db_engine.connect() as admin:
            # Wait up to 5 s until the backend is really gone.
            assert admin.execute(text("SELECT pg_terminate_backend(:pid, 5000)"), {"pid": pid}).scalar_one()
        with engine.connect() as conn:
            assert conn.execute(text("SELECT pg_backend_pid()")).scalar_one() != pid
    finally:
        engine.dispose()


def test_prewarm_fills_the_pool_and_never_raises(db_engine):
    engine = create_app_engine(Settings(database_url=test_database_url()))
    try:
        assert prewarm(engine, 2) == 2
        assert engine.pool.checkedin() == 2
    finally:
        engine.dispose()

    unreachable = create_app_engine(Settings(database_url=UNREACHABLE_URL, db_connect_timeout_seconds=1))
    try:
        assert prewarm(unreachable, 2) == 0
    finally:
        unreachable.dispose()


def test_startup_prewarm_runs_in_the_background(db_engine):
    assert start_pool_prewarm(create_app(Settings(database_url=None))) is None
    assert start_pool_prewarm(create_app(Settings(database_url=test_database_url(), db_prewarm_connections=0))) is None

    app = create_app(Settings(database_url=test_database_url()))
    thread = start_pool_prewarm(app)
    assert thread is not None and thread.daemon
    thread.join(10)
    try:
        assert app.state.engine.pool.checkedin() == 2
    finally:
        app.state.engine.dispose()
