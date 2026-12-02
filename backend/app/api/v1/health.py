"""GET /api/v1/health: no auth, reports whether the database is reachable (Req 20.19)."""

import logging
from collections.abc import Callable
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel
from pydantic.alias_generators import to_camel
from pydantic import ConfigDict
from sqlalchemy import create_engine, text

from app.config import Settings

router = APIRouter(tags=["health"])
log = logging.getLogger(__name__)

DbCheck = Callable[[Settings], bool]


class HealthResponse(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    status: str
    database: Literal["up", "down"]


def check_database(settings: Settings) -> bool:
    """Run SELECT 1 with a short connect timeout. Never raises; never logs the URL."""
    if not settings.database_url:
        return False
    engine = None
    try:
        engine = create_engine(
            settings.database_url,
            connect_args={"connect_timeout": settings.db_connect_timeout_seconds},
        )
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception as exc:  # noqa: BLE001
        log.warning("health: database unreachable (%s)", type(exc).__name__)
        return False
    finally:
        if engine is not None:
            engine.dispose()


@router.get("/health", response_model=HealthResponse, response_model_by_alias=True)
def health(request: Request) -> HealthResponse:
    check: DbCheck = getattr(request.app.state, "db_check", check_database)
    reachable = check(request.app.state.settings)
    return HealthResponse(
        status="ok" if reachable else "degraded",
        database="up" if reachable else "down",
    )
