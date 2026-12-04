"""Property 17: Decision memory summary matches the records (task 31.7).

**Validates: Requirements 11.4**

(a) pure: `summarize` on random Decision_Records (all layers, all four outcomes, timestamps with many
    ties) is compared with counts recomputed independently in this file. Feature keys are built here
    from the record fields, not with `app.ai.features.feature_keys`.
(b) database: the same records are stored in the Compose Postgres in random order and read back
    through `db_memory_source`, which must sort them newest first (ties broken by id) and summarize
    only this project's records. Every example uses a fresh owner and deletes its rows afterwards.
"""

from __future__ import annotations

import datetime as dt
import uuid
from collections import Counter

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from sqlalchemy import delete
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.ai.memory import db_memory_source, summarize
from app.db.models import DecisionRecord, Project
from app.schemas.ai import DecisionMemorySummary
from app.schemas.decision import DecisionRecordOut

LAYERS = ("drums", "bass", "chords", "melody")
OUTCOMES = ("accepted", "rejected", "refined", "modified")
FEATURE_VALUES = {
    "density": ("low", "medium", "high"),
    "span": ("none", "narrow", "medium", "wide"),
    "register": ("none", "low", "mid", "high"),
    "rhythm": ("sustained", "straight", "syncopated", "four_on_floor"),
}
# Numbers from the spec (Req 11.4, 11.6), written out here on purpose instead of imported from app code.
RECENT_COUNT = 10
BLOCK_AT_REJECTIONS = 2
BASE = dt.datetime(2025, 3, 1, tzinfo=dt.UTC)
PLACEHOLDER_PROJECT = uuid.UUID(int=17)


# --------------------------------------------------------------------------- strategy


@st.composite
def record_sets(draw) -> list[DecisionRecordOut]:
    """0 to 25 records in random order (not sorted by time).

    Each example narrows the layers and feature values to a random sub-pool, so the same
    (layer, feature) pair repeats often: that makes blocked features and repeated refined or
    modified outcomes common. Timestamps come from 9 seconds only, so equal timestamps are common,
    including at the boundary between the 10th and 11th newest record.
    """
    layers = draw(st.lists(st.sampled_from(LAYERS), min_size=1, max_size=len(LAYERS), unique=True))
    pools = {
        name: draw(st.lists(st.sampled_from(values), min_size=1, max_size=len(values), unique=True))
        for name, values in FEATURE_VALUES.items()
    }
    n = draw(st.integers(0, 25))
    ids = draw(st.lists(st.uuids(), min_size=n, max_size=n, unique=True))
    out = []
    for i in range(n):
        out.append(DecisionRecordOut.model_validate({
            "id": ids[i],
            "project_id": PLACEHOLDER_PROJECT,
            "suggestion_id": f"s{i}",
            "layer": draw(st.sampled_from(layers)),
            # "rejected" listed twice so rejections (and so blocks) are frequent.
            "outcome": draw(st.sampled_from(("rejected", *OUTCOMES))),
            "provider": draw(st.sampled_from(("gemini", "rule_based"))),
            "features": {name: draw(st.sampled_from(pool)) for name, pool in pools.items()},
            "created_at": BASE + dt.timedelta(seconds=draw(st.integers(0, 8))),
        }))
    return out


# --------------------------------------------------------------------------- independent expectations


def keys_of(r: DecisionRecordOut) -> list[str]:
    f = r.features.model_dump(by_alias=True)
    return [f"{name}={f[name]}" for name in FEATURE_VALUES]


def newest_first(recs: list[DecisionRecordOut]) -> list[DecisionRecordOut]:
    """Newest created_at first; equal timestamps by ascending id (the order the repo promises)."""
    return sorted(sorted(recs, key=lambda r: r.id), key=lambda r: r.created_at, reverse=True)


def nest(counter: Counter) -> dict:
    """Counter keyed by tuples -> nested dicts, e.g. {('bass', 'rejected'): 2} -> {'bass': {'rejected': 2}}."""
    out: dict = {}
    for path, n in counter.items():
        node = out
        for part in path[:-2]:
            node = node.setdefault(part, {})
        node.setdefault(path[-2], {})[path[-1]] = n
    return out


def expected_blocked(recs: list[DecisionRecordOut]) -> dict[str, list[str]]:
    """Per layer, the feature keys with at least 2 'rejected' records. No other outcome counts."""
    rejected = Counter((r.layer, k) for r in recs if r.outcome == "rejected" for k in keys_of(r))
    out: dict[str, list[str]] = {}
    for (layer, key), n in rejected.items():
        if n >= BLOCK_AT_REJECTIONS:
            out.setdefault(layer, []).append(key)
    return {layer: sorted(keys) for layer, keys in out.items()}


def recent_tuple(d) -> tuple:
    return (d.id, d.layer, d.outcome, d.features, d.created_at)


def assert_summary_matches(summary: DecisionMemorySummary, recs: list[DecisionRecordOut]) -> None:
    # Counts per layer and outcome, and per layer, feature and outcome.
    assert summary.counts_by_layer == nest(Counter((r.layer, r.outcome) for r in recs))
    assert summary.feature_stats == nest(Counter((r.layer, k, r.outcome) for r in recs for k in keys_of(r)))

    # Blocked: >= 2 rejections of a feature for a layer.
    assert summary.blocked_features == expected_blocked(recs)

    # Recent: the 10 newest (all when fewer), newest first, ties by id.
    expected = newest_first(recs)[:RECENT_COUNT]
    assert [recent_tuple(d) for d in summary.recent] == [recent_tuple(r) for r in expected]
    # The same statement without relying on a tie-break: nothing left out is newer than anything kept.
    assert len(summary.recent) == min(RECENT_COUNT, len(recs))
    times = [d.created_at for d in summary.recent]
    assert times == sorted(times, reverse=True)
    kept = {d.id for d in summary.recent}
    if times:
        assert all(r.created_at <= times[-1] for r in recs if r.id not in kept)


# --------------------------------------------------------------------------- (a) pure


# Feature: ai-music-co-producer, Property 17: Decision memory summary matches the records
@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(recs=record_sets())
def test_property_17_summary_matches_an_independent_recount(recs):
    """Property 17 (a): counts, feature stats, blocked set and recent list equal a recount of the records."""
    summary = summarize(newest_first(recs))
    assert_summary_matches(summary, recs)

    # Refined, modified and accepted never count as a rejection: without the rejected records,
    # nothing is blocked, however often the same feature was refined or modified.
    not_rejected = [r for r in newest_first(recs) if r.outcome != "rejected"]
    assert summarize(not_rejected).blocked_features == {}


# --------------------------------------------------------------------------- (b) database


def add_project(session: Session, owner: uuid.UUID, name: str) -> uuid.UUID:
    pid = uuid.uuid4()
    session.add(Project(id=pid, owner_id=owner, name=name, document={}, schema_version=1))
    session.commit()
    return pid


def to_row(r: DecisionRecordOut, owner: uuid.UUID, pid: uuid.UUID, rid: uuid.UUID | None = None) -> DecisionRecord:
    return DecisionRecord(
        id=rid or r.id, project_id=pid, owner_id=owner, suggestion_id=r.suggestion_id, layer=r.layer,
        outcome=r.outcome, provider=r.provider, features=r.features.model_dump(by_alias=True, mode="json"),
        cited_decision_ids=[], edit_summary=None, created_at=r.created_at,
    )


DECOY = DecisionRecordOut.model_validate({
    "id": uuid.UUID(int=1), "project_id": PLACEHOLDER_PROJECT, "suggestion_id": "decoy", "layer": "bass",
    "outcome": "rejected", "provider": "rule_based",
    "features": {"density": "high", "span": "wide", "register": "mid", "rhythm": "straight"},
    "created_at": BASE + dt.timedelta(days=1),  # newer than every generated record
})


# Feature: ai-music-co-producer, Property 17: Decision memory summary matches the records
@settings(
    max_examples=100, deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow],
)
@given(recs=record_sets())
def test_property_17_db_memory_source_matches_this_projects_records(db_engine: Engine, recs):
    """Property 17 (b): the DB-backed summary equals a recount of exactly this project's stored records."""
    owner = uuid.uuid4()
    with Session(db_engine) as session:
        try:
            pid = add_project(session, owner, "p17")
            sibling = add_project(session, owner, "p17-sibling")
            # Inserted in generated (random) order. Two newer rejected decoys sit in a sibling project of
            # the same owner; if they leaked in, the counts and the recent list would differ.
            session.add_all(
                [to_row(r, owner, pid) for r in recs]
                + [to_row(DECOY, owner, sibling, uuid.uuid4()) for _ in range(2)]
            )
            session.commit()
            summary = db_memory_source(session, owner, pid)
        finally:
            session.rollback()
            session.execute(delete(DecisionRecord).where(DecisionRecord.owner_id == owner))
            session.execute(delete(Project).where(Project.owner_id == owner))
            session.commit()

    assert_summary_matches(summary, recs)
