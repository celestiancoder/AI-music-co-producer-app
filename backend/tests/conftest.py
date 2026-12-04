import pytest
from pytest_socket import SocketBlockedError, SocketConnectBlockedError


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    """When pytest-socket blocks a real network call, name the offending test in the report."""
    outcome = yield
    report = outcome.get_result()
    if call.excinfo is not None and isinstance(
        call.excinfo.value, (SocketBlockedError, SocketConnectBlockedError)
    ):
        report.sections.append(
            (
                "Network blocked",
                f"Test {item.nodeid} tried to make a real network request. "
                "Tests must use MockProvider and MockVerifier, never the real Gemini or Supabase.",
            )
        )


# --- Shared test vectors (Requirement 9.11) ---------------------------------
import json  # noqa: E402
from pathlib import Path  # noqa: E402

VECTORS_DIR = Path(__file__).resolve().parents[2] / "shared" / "test-vectors"


def load_vectors_file(file_name: str) -> list[dict]:
    """Read shared/test-vectors/<file_name>.json and return its `vectors` list."""
    path = VECTORS_DIR / f"{file_name}.json"
    if not path.is_file():
        raise FileNotFoundError(f"Test vector file not found: {path}")
    vectors = json.loads(path.read_text(encoding="utf-8")).get("vectors")
    if not isinstance(vectors, list):
        raise ValueError(f'Test vector file {file_name}.json has no "vectors" list')
    return vectors


@pytest.fixture
def load_vectors():
    return load_vectors_file


# --- Database test infrastructure (Req 18.9, 18.10, 18.11, 20.5, 21.14) ------
# Tests use the Docker Compose Postgres only. They never read backend/.env and never use the
# Supabase DATABASE_URL. Start it with:  $env:POSTGRES_PORT=5433; docker compose up -d postgres
import os  # noqa: E402
from collections.abc import Iterator  # noqa: E402
from urllib.parse import urlparse  # noqa: E402
from uuid import UUID, uuid4  # noqa: E402

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.engine import Engine  # noqa: E402

from app.auth.mock import MockVerifier  # noqa: E402
from app.config import Settings  # noqa: E402
from app.deps import get_token_verifier  # noqa: E402
from app.main import create_app  # noqa: E402

BACKEND_DIR = Path(__file__).resolve().parents[1]
# 127.0.0.1, not "localhost": on Windows "localhost" resolves to ::1 first, the Compose port is bound
# to 127.0.0.1 only, and psycopg then waits the full connect_timeout on ::1 before trying IPv4
# (measured: 3.08 s per new connection with a 3 s timeout, 0.02 s with 127.0.0.1).
DEFAULT_TEST_DATABASE_URL = (
    "postgresql+psycopg://coproducer:coproducer_dev@127.0.0.1:"
    f"{os.environ.get('POSTGRES_PORT', '5432')}/coproducer"
)
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def test_database_url() -> str:
    return os.environ.get("TEST_DATABASE_URL") or DEFAULT_TEST_DATABASE_URL


test_database_url.__test__ = False  # not a test, despite the name


def _in_ci() -> bool:
    return os.environ.get("CI", "").lower() == "true"


@pytest.fixture(scope="session")
def db_engine() -> Iterator[Engine]:
    """Engine for the Compose Postgres with migrations applied once per session."""
    url = test_database_url()
    host = urlparse(url).hostname
    if host not in LOCAL_HOSTS:
        pytest.fail(f"TEST_DATABASE_URL must point at localhost, got host {host!r}.", pytrace=False)

    engine = create_engine(url, connect_args={"connect_timeout": 3})
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception as exc:  # unreachable, wrong credentials, etc.
        engine.dispose()
        message = (
            f"Test Postgres is not reachable ({type(exc).__name__}). Start it with "
            "`$env:POSTGRES_PORT=5433; docker compose up -d postgres` and run pytest with "
            "POSTGRES_PORT=5433 (or set TEST_DATABASE_URL)."
        )
        if _in_ci():
            pytest.fail(message, pytrace=False)
        pytest.skip(message)

    # alembic/env.py reads DATABASE_URL through app settings; point it at the test database.
    from app.config import get_settings

    previous = os.environ.get("DATABASE_URL")
    os.environ["DATABASE_URL"] = url
    get_settings.cache_clear()
    try:
        cfg = Config(str(BACKEND_DIR / "alembic.ini"))
        cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
        command.upgrade(cfg, "head")
    finally:
        if previous is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = previous
        get_settings.cache_clear()

    yield engine
    engine.dispose()


@pytest.fixture
def clean_db(db_engine: Engine) -> Engine:
    """Empty every application table before the test (alembic_version is kept)."""
    from app.db.models import Base

    names = ", ".join(f'public."{t.name}"' for t in Base.metadata.sorted_tables)
    with db_engine.begin() as conn:
        conn.execute(text(f"TRUNCATE TABLE {names} RESTART IDENTITY CASCADE"))
    return db_engine


class TestUser:
    __test__ = False

    def __init__(self, user_id: UUID, client: TestClient) -> None:
        self.id = user_id
        self.client = client


@pytest.fixture
def api_app(clean_db: Engine) -> Iterator:
    """App wired to the test database, with MockVerifier replacing the real verifier."""
    settings = Settings(database_url=test_database_url())
    app = create_app(settings)
    app.dependency_overrides[get_token_verifier] = lambda: MockVerifier()
    yield app
    app.dependency_overrides.clear()
    engine = getattr(app.state, "engine", None)
    if engine is not None:
        engine.dispose()


def _make_user(app) -> TestUser:
    user_id = uuid4()
    client = TestClient(app, headers={"Authorization": f"Bearer test:{user_id}"})
    return TestUser(user_id, client)


@pytest.fixture
def user_a(api_app) -> Iterator[TestUser]:
    user = _make_user(api_app)
    yield user
    user.client.close()


@pytest.fixture
def user_b(api_app) -> Iterator[TestUser]:
    user = _make_user(api_app)
    yield user
    user.client.close()
