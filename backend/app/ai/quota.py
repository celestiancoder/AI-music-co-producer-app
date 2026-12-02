"""Per-user AI quota computed from ai_request_logs (Req 22.1, 22.2, 22.4).

Per-minute limit: rows in the sliding last 60 seconds. Per-day limit: rows since UTC midnight.
Only rows with `counts_toward_quota` count, so cache hits and fallback-only requests are free.
Anonymous users get the stricter `ai_anon_*` limits.
"""

from __future__ import annotations

import datetime as dt
import math

from sqlalchemy.orm import Session

from app.auth.verifier import AuthUser
from app.config import Settings
from app.db.repos import ai_logs
from app.errors import AppError

MINUTE = dt.timedelta(seconds=60)


def _seconds_until(target: dt.datetime, now: dt.datetime) -> int:
    return max(1, math.ceil((target - now).total_seconds()))


def check_quota(session: Session, user: AuthUser, settings: Settings, now: dt.datetime) -> None:
    """Raise 429 `rate_limited` with an accurate Retry-After when a limit is reached."""
    if user.is_anonymous:
        per_minute, per_day = settings.ai_anon_quota_per_minute, settings.ai_anon_quota_per_day
    else:
        per_minute, per_day = settings.ai_quota_per_minute, settings.ai_quota_per_day

    waits: list[int] = []

    # Window is (now - 60s, now]: a row exactly 60s old has expired, so waiting the advertised
    # Retry-After really frees a slot. (count_in_window is inclusive, hence the 1 microsecond.)
    minute_start = now - MINUTE + dt.timedelta(microseconds=1)
    if ai_logs.count_in_window(session, user.id, minute_start) >= per_minute:
        oldest = ai_logs.oldest_in_window(session, user.id, minute_start)
        waits.append(_seconds_until(oldest + MINUTE, now) if oldest else 1)

    day_start = now.astimezone(dt.UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    if ai_logs.count_in_window(session, user.id, day_start) >= per_day:
        waits.append(_seconds_until(day_start + dt.timedelta(days=1), now))

    if waits:
        # Wait until every exceeded limit has a free slot.
        retry = max(waits)
        raise AppError(
            429,
            "rate_limited",
            f"AI request limit reached. Try again in {retry} seconds.",
            retry_after_seconds=retry,
        )
