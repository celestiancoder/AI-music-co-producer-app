"""AI request log repository (Req 22.1, 22.2, 21.18).

Every function takes `owner_id` and filters by it. Quota counts come from this table, so they are
consistent across processes and need no Redis. Functions commit their own transaction.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.db.models import AiRequestLog


def insert_log(
    session: Session,
    owner_id: uuid.UUID,
    *,
    kind: str,
    outcome: str,
    project_id: uuid.UUID | None = None,
    prompt_version: str | None = None,
    provider: str | None = None,
    model: str | None = None,
    latency_ms: int | None = None,
    input_tokens: int | None = None,
    output_tokens: int | None = None,
    fallback_cause: str | None = None,
    rejection_reasons: list[Any] | None = None,
    cache_hit: bool = False,
    counts_toward_quota: bool = False,
    created_at: dt.datetime | None = None,
) -> uuid.UUID:
    """Write one row and return its id. `user_feedback` starts as null."""
    row = AiRequestLog(
        owner_id=owner_id,
        project_id=project_id,
        kind=kind,
        prompt_version=prompt_version,
        provider=provider,
        model=model,
        latency_ms=latency_ms,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        outcome=outcome,
        fallback_cause=fallback_cause,
        rejection_reasons=rejection_reasons,
        cache_hit=cache_hit,
        counts_toward_quota=counts_toward_quota,
        user_feedback=None,
    )
    if created_at is not None:
        row.created_at = created_at
    try:
        session.add(row)
        session.flush()
        row_id = row.id
        session.commit()
    except Exception:
        session.rollback()
        raise
    return row_id


def count_in_window(session: Session, owner_id: uuid.UUID, since: dt.datetime) -> int:
    """Rows that count toward the quota for this owner at or after `since`."""
    stmt = (
        select(func.count())
        .select_from(AiRequestLog)
        .where(
            AiRequestLog.owner_id == owner_id,
            AiRequestLog.counts_toward_quota.is_(True),
            AiRequestLog.created_at >= since,
        )
    )
    return int(session.execute(stmt).scalar_one())


def oldest_in_window(
    session: Session, owner_id: uuid.UUID, since: dt.datetime
) -> dt.datetime | None:
    """Timestamp of the oldest counted row at or after `since`, or None."""
    stmt = select(func.min(AiRequestLog.created_at)).where(
        AiRequestLog.owner_id == owner_id,
        AiRequestLog.counts_toward_quota.is_(True),
        AiRequestLog.created_at >= since,
    )
    return session.execute(stmt).scalar_one()


def set_feedback(
    session: Session,
    owner_id: uuid.UUID,
    request_id: uuid.UUID,
    rating: str,
    project_id: uuid.UUID | None = None,
) -> bool:
    """Set `user_feedback` on the owner's row (last rating wins). When `project_id` is given the
    row must belong to that project too. Returns False if no such row (callers map to 404)."""
    stmt = update(AiRequestLog).where(
        AiRequestLog.id == request_id, AiRequestLog.owner_id == owner_id
    )
    if project_id is not None:
        stmt = stmt.where(AiRequestLog.project_id == project_id)
    try:
        result = session.execute(stmt.values(user_feedback=rating))
        session.commit()
    except Exception:
        session.rollback()
        raise
    return result.rowcount > 0
