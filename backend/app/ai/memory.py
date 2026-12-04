"""Decision memory summary (Req 11.4, 11.6; design.md "Decision memory architecture").

`summarize` is pure and deterministic: no I/O, no clock. `db_memory_source` loads one project's
decision records (owner filtered, through the decisions repo) and calls it. It satisfies the
orchestrator's `MemorySource` protocol.

What the summary holds, for one project:

* counts_by_layer[layer][outcome]          how many decisions of each outcome per layer
* feature_stats[layer]['density=high'][outcome]   the same counts per feature key
* blocked_features[layer]                  sorted feature keys rejected at least twice for the layer
* recent                                   the 10 newest decisions (all of them when fewer)

How 'modified' counts (P1, task 46): it is stored and counted under its own outcome name, so the
summary stays an exact record of what happened. Scoring code (rule-based provider) adds
accepted + modified when it looks for liked features. 'modified' is never a rejection, so it
never adds to a rejected count and can never block a feature. 'refined' is also not a rejection.

Limit: the repo returns at most 500 newest records, so very old history beyond that is ignored.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable

from sqlalchemy.orm import Session

from app.ai.features import feature_keys
from app.db.repos import decisions as decisions_repo
from app.schemas.ai import DecisionMemorySummary, RecentDecision
from app.schemas.decision import DecisionRecordOut

RECENT_LIMIT = 10
BLOCK_AFTER_REJECTIONS = 2  # Req 11.6


def summarize(records: Iterable[DecisionRecordOut]) -> DecisionMemorySummary:
    """Build the summary from decision records given newest first."""
    counts: dict[str, dict[str, int]] = {}
    stats: dict[str, dict[str, dict[str, int]]] = {}
    recent: list[RecentDecision] = []

    for rec in records:
        by_outcome = counts.setdefault(rec.layer, {})
        by_outcome[rec.outcome] = by_outcome.get(rec.outcome, 0) + 1
        layer_stats = stats.setdefault(rec.layer, {})
        for key in feature_keys(rec.features):
            per_key = layer_stats.setdefault(key, {})
            per_key[rec.outcome] = per_key.get(rec.outcome, 0) + 1
        if len(recent) < RECENT_LIMIT:
            recent.append(
                RecentDecision(
                    id=rec.id,
                    layer=rec.layer,
                    outcome=rec.outcome,
                    features=rec.features,
                    created_at=rec.created_at,
                )
            )

    blocked: dict[str, list[str]] = {}
    for layer, layer_stats in stats.items():
        keys = sorted(k for k, o in layer_stats.items() if o.get("rejected", 0) >= BLOCK_AFTER_REJECTIONS)
        if keys:
            blocked[layer] = keys

    return DecisionMemorySummary.model_validate(
        {"counts_by_layer": counts, "feature_stats": stats, "blocked_features": blocked, "recent": recent}
    )


def db_memory_source(session: Session, owner_id: uuid.UUID, project_id: uuid.UUID) -> DecisionMemorySummary:
    """Summary of this owner's project. Another owner's or a missing project is 404 `not_found`."""
    return summarize(decisions_repo.list_decisions(session, owner_id, project_id))
