"""Task 31.1: decision memory summary (Req 11.4, 11.6).

Pure `summarize` tests need no database. The `db_memory_source` tests use the Compose Postgres.
"""

import datetime as dt
import uuid

import pytest
from sqlalchemy.orm import Session

from app.ai.memory import db_memory_source, summarize
from app.db.models import DecisionRecord, Project
from app.errors import AppError
from app.schemas.ai import PatternFeatures
from app.schemas.decision import DecisionRecordOut

BASE = dt.datetime(2024, 1, 1, tzinfo=dt.UTC)


def feats(density: str = "high", span: str = "wide") -> PatternFeatures:
    return PatternFeatures(density=density, span=span, register="mid", rhythm="straight")


def rec(i: int, layer: str = "bass", outcome: str = "accepted", features: PatternFeatures | None = None):
    """Record number i; a higher i is newer."""
    return DecisionRecordOut(
        id=uuid.UUID(int=i + 1),
        project_id=uuid.UUID(int=999),
        suggestion_id=f"s{i}",
        layer=layer,
        outcome=outcome,
        provider="rule_based",
        features=features or feats(),
        cited_decision_ids=[],
        edit_summary=None,
        created_at=BASE + dt.timedelta(minutes=i),
    )


def newest_first(records):
    return sorted(records, key=lambda r: r.created_at, reverse=True)


def test_empty_input():
    s = summarize([])
    assert s.counts_by_layer == {} and s.feature_stats == {} and s.blocked_features == {} and s.recent == []


def test_counts_and_feature_stats():
    s = summarize(newest_first([
        rec(0, "bass", "accepted"),
        rec(1, "bass", "rejected"),
        rec(2, "bass", "accepted", feats("low")),
        rec(3, "drums", "refined"),
    ]))
    assert s.counts_by_layer == {"bass": {"accepted": 2, "rejected": 1}, "drums": {"refined": 1}}
    assert s.feature_stats["bass"]["density=high"] == {"accepted": 1, "rejected": 1}
    assert s.feature_stats["bass"]["density=low"] == {"accepted": 1}
    assert s.feature_stats["drums"]["span=wide"] == {"refined": 1}


def test_blocked_threshold_is_exactly_two_rejections():
    one = summarize([rec(0, outcome="rejected")])
    assert one.blocked_features == {}
    two = summarize(newest_first([rec(0, outcome="rejected"), rec(1, outcome="rejected")]))
    assert two.blocked_features == {
        "bass": ["density=high", "register=mid", "rhythm=straight", "span=wide"]
    }


def test_blocked_is_per_layer_and_sorted():
    s = summarize(newest_first([
        rec(0, "bass", "rejected", feats("high", "wide")),
        rec(1, "melody", "rejected", feats("high", "wide")),
        rec(2, "bass", "rejected", feats("high", "narrow")),
    ]))
    assert s.blocked_features == {"bass": ["density=high", "register=mid", "rhythm=straight"]}


def test_modified_and_refined_never_count_as_rejections():
    s = summarize(newest_first([rec(0, outcome="rejected"), rec(1, outcome="modified"), rec(2, outcome="refined")]))
    assert s.blocked_features == {}
    assert s.counts_by_layer["bass"] == {"rejected": 1, "modified": 1, "refined": 1}


def test_recent_is_ten_newest_in_order():
    s = summarize(newest_first([rec(i) for i in range(15)]))
    assert [r.id.int - 1 for r in s.recent] == list(range(14, 4, -1))
    assert sum(s.counts_by_layer["bass"].values()) == 15  # counts still cover everything
    assert len(summarize([rec(i) for i in range(3)]).recent) == 3


def test_summarize_is_deterministic():
    records = newest_first([rec(i, outcome="rejected" if i % 2 else "accepted") for i in range(8)])
    assert summarize(records) == summarize(records)


# --- database-backed ---------------------------------------------------------


def add_project(session: Session, owner: uuid.UUID) -> uuid.UUID:
    pid = uuid.uuid4()
    session.add(Project(id=pid, owner_id=owner, name=f"p-{pid}", document={}, schema_version=1))
    session.commit()
    return pid


def add_decision(session: Session, owner: uuid.UUID, pid: uuid.UUID, outcome: str, minute: int) -> None:
    session.add(DecisionRecord(
        id=uuid.uuid4(), project_id=pid, owner_id=owner, suggestion_id="s", layer="bass", outcome=outcome,
        provider="rule_based", features=feats().model_dump(by_alias=True, mode="json"),
        cited_decision_ids=[], edit_summary=None, created_at=BASE + dt.timedelta(minutes=minute),
    ))
    session.commit()


def test_db_memory_source_is_owner_and_project_filtered(clean_db):
    owner, other = uuid.uuid4(), uuid.uuid4()
    with Session(clean_db) as session:
        mine = add_project(session, owner)
        mine2 = add_project(session, owner)
        theirs = add_project(session, other)
        add_decision(session, owner, mine, "rejected", 0)
        add_decision(session, owner, mine, "rejected", 1)
        add_decision(session, owner, mine2, "accepted", 2)
        add_decision(session, other, theirs, "accepted", 3)

        s = db_memory_source(session, owner, mine)
        assert s.counts_by_layer == {"bass": {"rejected": 2}}
        assert s.blocked_features["bass"] == ["density=high", "register=mid", "rhythm=straight", "span=wide"]
        assert len(s.recent) == 2 and s.recent[0].created_at > s.recent[1].created_at

        with pytest.raises(AppError) as exc:
            db_memory_source(session, owner, theirs)
        assert exc.value.status_code == 404
        with pytest.raises(AppError):
            db_memory_source(session, other, mine)
