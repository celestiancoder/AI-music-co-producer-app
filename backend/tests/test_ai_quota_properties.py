"""Quota properties against the Compose Postgres (Req 22.1, 22.2, 22.4, 17.8, 17.9).

Correctness Property: AI quota (per-minute and per-UTC-day limits, retry-after, non-counting rows,
per-user isolation, anonymous limits). Tests call `check_quota` and the ai_logs repo directly
with an injected clock; the recommend route (task 25.8) is not covered here.
"""

import datetime as dt
from uuid import uuid4

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from sqlalchemy.orm import Session

from app.ai.quota import check_quota
from app.auth.verifier import AuthUser
from app.config import Settings
from app.db.repos import ai_logs
from app.errors import AppError

PBT = settings(
    max_examples=100,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)

MIDNIGHT = dt.datetime(2025, 3, 10, 0, 0, 0, tzinfo=dt.UTC)


@pytest.fixture
def session(clean_db):
    with Session(clean_db, expire_on_commit=False) as s:
        yield s


limits = st.fixed_dictionaries(
    {
        "per_minute": st.integers(1, 5),
        "per_day": st.integers(1, 12),
    }
)
# Start anywhere in the day, with extra weight near UTC midnight.
starts = st.one_of(
    st.integers(0, 86_399),
    st.integers(86_300, 86_399),
).map(lambda s: MIDNIGHT + dt.timedelta(seconds=s))


# For the "limit is reached" property the whole request sequence must stay inside one UTC day,
# otherwise a midnight crossing resets the day window and the limit may legitimately never be
# reached. The sequence spans at most (max per_day + 1) * 5 = 65 seconds, so leave 70 seconds.
same_day_starts = st.one_of(
    st.integers(0, 86_399 - 70),
    st.integers(86_300 - 70, 86_399 - 70),  # as close to midnight as is still safe
).map(lambda s: MIDNIGHT + dt.timedelta(seconds=s))


def make_settings(lim: dict, anon: bool) -> Settings:
    # Registered and anonymous limits are deliberately different.
    other = {"per_minute": lim["per_minute"] + 3, "per_day": lim["per_day"] + 7}
    reg, an = (other, lim) if anon else (lim, other)
    return Settings(
        ai_quota_per_minute=reg["per_minute"],
        ai_quota_per_day=reg["per_day"],
        ai_anon_quota_per_minute=an["per_minute"],
        ai_anon_quota_per_day=an["per_day"],
    )


def allowed(session, user, cfg, now) -> bool:
    try:
        check_quota(session, user, cfg, now)
    except AppError as exc:
        assert exc.status_code == 429 and exc.code == "rate_limited"
        assert exc.retry_after_seconds >= 1
        return False
    return True


def add(session, owner, at, counts):
    ai_logs.insert_log(
        session, owner, kind="recommend", outcome="ok", counts_toward_quota=counts, created_at=at
    )


steps = st.lists(
    st.tuples(
        st.integers(0, 90),  # seconds the clock advances before this request
        st.booleans(),  # whether the request counts toward quota if allowed
    ),
    min_size=1,
    max_size=40,
)


@PBT
@given(lim=limits, start=starts, seq=steps, anon=st.booleans())
def test_allowed_requests_never_exceed_limits(session, lim, start, seq, anon):
    """Property: AI quota. Allowed counted requests respect the minute and day limits."""
    cfg = make_settings(lim, anon)
    user = AuthUser(id=uuid4(), is_anonymous=anon)
    now = start
    counted: list[dt.datetime] = []
    for gap, counts in seq:
        now += dt.timedelta(seconds=gap)
        if allowed(session, user, cfg, now):
            add(session, user.id, now, counts)
            if counts:
                counted.append(now)
    minute = lim["per_minute"]
    day = lim["per_day"]
    for t in counted:
        in_window = [c for c in counted if t - dt.timedelta(seconds=60) < c <= t]
        assert len(in_window) <= minute
        same_day = [c for c in counted if c.date() == t.date()]
        assert len(same_day) <= day


@PBT
@given(
    lim=limits,
    start=same_day_starts,
    anon=st.booleans(),
    gaps=st.lists(st.integers(0, 5), max_size=30),
)
def test_first_request_over_limit_is_429_and_retry_after_is_exact(session, lim, start, anon, gaps):
    """Property: AI quota. Waiting exactly retryAfterSeconds makes the next request allowed."""
    cfg = make_settings(lim, anon)
    user = AuthUser(id=uuid4(), is_anonymous=anon)
    now = start
    blocked = None
    # Send counted requests until one is refused (bounded by the day limit).
    for i in range(lim["per_day"] + 1):
        now += dt.timedelta(seconds=gaps[i] if i < len(gaps) else 0)
        try:
            check_quota(session, user, cfg, now)
        except AppError as exc:
            blocked = exc
            break
        add(session, user.id, now, True)
    assert blocked is not None, "limit never reached"
    assert blocked.status_code == 429 and blocked.code == "rate_limited"
    assert blocked.retry_after_seconds >= 1
    # Still blocked one second before the advertised time (never too optimistic).
    if blocked.retry_after_seconds > 1:
        early = now + dt.timedelta(seconds=blocked.retry_after_seconds - 1)
        assert not allowed(session, user, cfg, early)
    later = now + dt.timedelta(seconds=blocked.retry_after_seconds)
    check_quota(session, user, cfg, later)


@PBT
@given(
    lim=limits,
    start=starts,
    anon=st.booleans(),
    offsets=st.lists(st.integers(0, 3600), min_size=1, max_size=40),
)
def test_non_counting_rows_never_consume_quota(session, lim, start, anon, offsets):
    """Property: AI quota. Cache hits and fallback-only rows are free."""
    cfg = make_settings(lim, anon)
    user = AuthUser(id=uuid4(), is_anonymous=anon)
    now = start + dt.timedelta(hours=1)
    for off in offsets:
        add(session, user.id, now - dt.timedelta(seconds=off), False)
    check_quota(session, user, cfg, now)
    assert ai_logs.count_in_window(session, user.id, MIDNIGHT) == 0


@PBT
@given(
    lim=limits,
    start=starts,
    anon_a=st.booleans(),
    anon_b=st.booleans(),
    offsets=st.lists(st.integers(0, 50), min_size=1, max_size=40),
)
def test_users_are_isolated(session, lim, start, anon_a, anon_b, offsets):
    """Property: AI quota isolation. One user's rows never affect another user's quota."""
    cfg = make_settings(lim, anon_a)
    a = AuthUser(id=uuid4(), is_anonymous=anon_a)
    b = AuthUser(id=uuid4(), is_anonymous=anon_b)
    now = start + dt.timedelta(minutes=2)
    for off in offsets:
        add(session, b.id, now - dt.timedelta(seconds=off), True)
    check_quota(session, a, cfg, now)
    since = now - dt.timedelta(hours=1)
    assert ai_logs.count_in_window(session, a.id, since) == 0
    assert ai_logs.count_in_window(session, b.id, since) == len(offsets)


@PBT
@given(lim=limits, start=starts)
def test_anonymous_users_get_stricter_limits(session, lim, start):
    """Property: AI quota. Same history is blocked for anonymous, allowed for registered."""
    # Registered limits are larger than the anonymous ones by construction.
    cfg = make_settings(lim, anon=True)
    anon = AuthUser(id=uuid4(), is_anonymous=True)
    reg = AuthUser(id=uuid4(), is_anonymous=False)
    now = start + dt.timedelta(minutes=2)
    n = lim["per_minute"]  # exactly the anonymous per-minute limit, inside the last minute
    for i in range(n):
        add(session, anon.id, now - dt.timedelta(seconds=i + 1), True)
        add(session, reg.id, now - dt.timedelta(seconds=i + 1), True)
    assert not allowed(session, anon, cfg, now)
    check_quota(session, reg, cfg, now)
