"""Quota, in-flight guard and AI log repo (Req 22.1, 22.2, 22.4, 17.8)."""

import datetime as dt
import threading
from uuid import uuid4

import pytest
from sqlalchemy.orm import Session

from app.ai import inflight
from app.ai.quota import check_quota
from app.auth.verifier import AuthUser
from app.config import Settings
from app.db.repos import ai_logs
from app.errors import AppError

NOW = dt.datetime(2025, 3, 10, 12, 0, 0, tzinfo=dt.UTC)
SETTINGS = Settings(
    ai_quota_per_minute=3,
    ai_quota_per_day=5,
    ai_anon_quota_per_minute=1,
    ai_anon_quota_per_day=2,
)


@pytest.fixture
def session(clean_db):
    with Session(clean_db, expire_on_commit=False) as s:
        yield s


def user(anon: bool = False) -> AuthUser:
    return AuthUser(id=uuid4(), is_anonymous=anon)


def log(session, owner, at, counts=True):
    ai_logs.insert_log(
        session, owner, kind="recommend", outcome="ok", counts_toward_quota=counts, created_at=at
    )


def seconds_ago(n: int) -> dt.datetime:
    return NOW - dt.timedelta(seconds=n)


def test_minute_under_and_at_limit(session):
    u = user()
    for s in (10, 20):
        log(session, u.id, seconds_ago(s))
    check_quota(session, u, SETTINGS, NOW)  # 2 of 3: allowed
    log(session, u.id, seconds_ago(30))
    with pytest.raises(AppError) as e:
        check_quota(session, u, SETTINGS, NOW)  # 3 of 3: blocked
    assert e.value.status_code == 429 and e.value.code == "rate_limited"


def test_retry_after_uses_oldest_row_in_minute(session):
    u = user()
    for s in (45, 20, 10):
        log(session, u.id, seconds_ago(s))
    with pytest.raises(AppError) as e:
        check_quota(session, u, SETTINGS, NOW)
    assert e.value.retry_after_seconds == 15  # oldest is 45s old, frees at 60s


def test_old_rows_leave_minute_window(session):
    u = user()
    for s in (61, 62, 63):
        log(session, u.id, seconds_ago(s))
    check_quota(session, u, SETTINGS, NOW)


def test_day_limit_and_retry_after_until_utc_midnight(session):
    u = user()
    # Five rows earlier today, none in the last minute.
    for h in (1, 2, 3, 4, 5):
        log(session, u.id, NOW - dt.timedelta(hours=h))
    with pytest.raises(AppError) as e:
        check_quota(session, u, SETTINGS, NOW)
    assert e.value.retry_after_seconds == 12 * 3600  # 12:00 -> next midnight


def test_day_under_limit_and_yesterday_not_counted(session):
    u = user()
    for h in (1, 2, 3, 4):
        log(session, u.id, NOW - dt.timedelta(hours=h))
    for d in (13, 14, 15):  # before today's UTC midnight
        log(session, u.id, NOW - dt.timedelta(hours=d))
    check_quota(session, u, SETTINGS, NOW)  # 4 of 5 today


def test_anonymous_uses_stricter_limits(session):
    anon, signed = user(anon=True), user()
    log(session, anon.id, seconds_ago(10))
    log(session, signed.id, seconds_ago(10))
    with pytest.raises(AppError):
        check_quota(session, anon, SETTINGS, NOW)  # 1 of 1
    check_quota(session, signed, SETTINGS, NOW)  # 1 of 3


def test_anonymous_day_limit(session):
    anon = user(anon=True)
    for h in (1, 2):
        log(session, anon.id, NOW - dt.timedelta(hours=h))
    with pytest.raises(AppError) as e:
        check_quota(session, anon, SETTINGS, NOW)
    assert e.value.retry_after_seconds == 12 * 3600


def test_non_counting_rows_are_ignored(session):
    u = user()
    for s in (5, 6, 7, 8, 9):
        log(session, u.id, seconds_ago(s), counts=False)
    check_quota(session, u, SETTINGS, NOW)
    assert ai_logs.count_in_window(session, u.id, seconds_ago(60)) == 0


def test_other_users_rows_never_count(session):
    a, b = user(), user()
    for s in (5, 6, 7, 8):
        log(session, b.id, seconds_ago(s))
    check_quota(session, a, SETTINGS, NOW)
    assert ai_logs.count_in_window(session, a.id, seconds_ago(60)) == 0
    assert ai_logs.count_in_window(session, b.id, seconds_ago(60)) == 4


def test_set_feedback_is_owner_scoped(session):
    a, b = user(), user()
    rid = ai_logs.insert_log(session, a.id, kind="recommend", outcome="ok")
    assert ai_logs.set_feedback(session, b.id, rid, "up") is False
    assert ai_logs.set_feedback(session, a.id, rid, "up") is True


# --- in-flight guard ---------------------------------------------------------


def test_inflight_rejects_second_request_and_releases():
    owner, project = uuid4(), uuid4()
    with inflight.guard(owner, project):
        with pytest.raises(AppError) as e:
            with inflight.guard(owner, project):
                pass
        assert e.value.status_code == 429 and e.value.code == "request_in_progress"
        with inflight.guard(owner, uuid4()):  # a different project is fine
            pass
    with inflight.guard(owner, project):  # released after normal exit
        pass


def test_inflight_releases_on_exception():
    owner, project = uuid4(), uuid4()
    with pytest.raises(RuntimeError):
        with inflight.guard(owner, project):
            raise RuntimeError("boom")
    with inflight.guard(owner, project):
        pass


def test_inflight_allows_exactly_one_across_threads():
    owner, project = uuid4(), uuid4()
    entered = threading.Event()
    release = threading.Event()
    results: list[str] = []

    def holder():
        with inflight.guard(owner, project):
            entered.set()
            release.wait(5)

    def contender():
        try:
            with inflight.guard(owner, project):
                results.append("entered")
        except AppError as exc:
            results.append(exc.code)

    t = threading.Thread(target=holder)
    t.start()
    assert entered.wait(5)
    others = [threading.Thread(target=contender) for _ in range(8)]
    for th in others:
        th.start()
    for th in others:
        th.join(5)
    release.set()
    t.join(5)
    assert results == ["request_in_progress"] * 8
