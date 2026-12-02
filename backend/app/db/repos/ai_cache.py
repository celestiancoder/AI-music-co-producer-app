"""Response_Cache repository (Req 22.4).

The `ai_response_cache` table has no owner column. That is safe because the cache key is a hash of
the snapshot, the decision-memory summary (which carries the user's own decision ids once there is
any history), the refinement text and the prompt version, and the stored response holds only
model output. Functions commit their own transaction.
"""

from __future__ import annotations

import datetime as dt
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.db.models import AiResponseCache


def get(session: Session, cache_key: str, now: dt.datetime) -> dict[str, Any] | None:
    """The cached response for the key, or None when missing or expired."""
    stmt = select(AiResponseCache.response).where(
        AiResponseCache.cache_key == cache_key, AiResponseCache.expires_at > now
    )
    return session.execute(stmt).scalar_one_or_none()


def put(
    session: Session,
    cache_key: str,
    response: dict[str, Any],
    *,
    now: dt.datetime,
    ttl_seconds: int,
) -> None:
    """Insert or replace the entry. It expires `ttl_seconds` after `now`."""
    expires_at = now + dt.timedelta(seconds=ttl_seconds)
    stmt = insert(AiResponseCache).values(
        cache_key=cache_key, response=response, expires_at=expires_at, created_at=now
    )
    stmt = stmt.on_conflict_do_update(
        index_elements=[AiResponseCache.cache_key],
        set_={"response": response, "expires_at": expires_at, "created_at": now},
    )
    try:
        session.execute(stmt)
        session.commit()
    except Exception:
        session.rollback()
        raise
