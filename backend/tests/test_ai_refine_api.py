"""Task 35.1: POST /api/v1/projects/{id}/ai/refine (Req 8.7, 8.8, 22.8, 20.2, 10.3).

Rule-based and Mock providers only. No network.
"""

from __future__ import annotations

from fastapi import Depends, Request
from hypothesis import given, settings
from hypothesis import strategies as st
from sqlalchemy.orm import Session

from app.ai.orchestrator import AiOrchestrator
from app.ai.providers.mock import MockProvider
from app.ai.providers.rule_based import RuleBasedProvider
from app.deps import get_db, get_orchestrator
from app.schemas.ai import FallbackCause
from tests.test_ai_orchestrator import snapshot_dict
from tests.test_projects_api import code, create


def rec_url(pid: str) -> str:
    return f"/api/v1/projects/{pid}/ai/recommend"


def url(pid: str) -> str:
    return f"/api/v1/projects/{pid}/ai/refine"


def base_suggestion(user, pid: str) -> dict:
    res = user.client.post(rec_url(pid), json={"snapshot": snapshot_dict()})
    assert res.status_code == 200, res.text
    return res.json()["suggestions"][0]


def refine_body(base: dict, instruction: str) -> dict:
    return {"snapshot": snapshot_dict(), "baseSuggestion": base, "instruction": instruction}


def test_refine_ok_keeps_base_layer(user_a):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    res = user_a.client.post(url(p["id"]), json=refine_body(base, "make it simpler"))
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["targetLayer"] == base["layer"]
    assert 1 <= len(data["suggestions"]) <= 3
    assert all(s["layer"] == base["layer"] for s in data["suggestions"])


def test_instruction_over_200_chars_is_422(user_a):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    res = user_a.client.post(url(p["id"]), json=refine_body(base, "x" * 201))
    assert res.status_code == 422 and code(res) == "validation_error"


def test_empty_instruction_is_422(user_a):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    res = user_a.client.post(url(p["id"]), json=refine_body(base, ""))
    assert res.status_code == 422 and code(res) == "validation_error"


def test_200_char_instruction_is_accepted(user_a):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    res = user_a.client.post(url(p["id"]), json=refine_body(base, "a" * 200))
    assert res.status_code == 200, res.text


def test_instruction_naming_other_layer_switches_layer(user_a):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    other = "melody" if base["layer"] != "melody" else "bass"
    res = user_a.client.post(url(p["id"]), json=refine_body(base, f"now give me a {other} instead"))
    assert res.status_code == 200, res.text
    assert res.json()["targetLayer"] == other


def test_forced_layer_comes_from_base_suggestion(api_app, user_a):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    canned = RuleBasedProvider().generate
    mock = MockProvider(lambda inp: canned(inp, timeout_s=1).output)

    def build(request: Request, db: Session = Depends(get_db)) -> AiOrchestrator:
        return AiOrchestrator(db, request.app.state.settings, mock, RuleBasedProvider())

    api_app.dependency_overrides[get_orchestrator] = build
    res = user_a.client.post(url(p["id"]), json=refine_body(base, "a bit busier"))
    assert res.status_code == 200, res.text
    inp = mock.calls[0][0]
    assert inp.task == "refine"
    assert inp.constraints.forced_layer == base["layer"]
    assert inp.refinement is not None and inp.refinement.instruction == "a bit busier"


def test_foreign_project_is_404(user_a, user_b):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    res = user_b.client.post(url(p["id"]), json=refine_body(base, "simpler"))
    assert res.status_code == 404 and code(res) == "not_found"


def test_requires_token(user_a):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    res = user_a.client.post(url(p["id"]), json=refine_body(base, "simpler"), headers={"Authorization": ""})
    assert res.status_code == 401


def test_repeated_refine_hits_cache(user_a):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    first = user_a.client.post(url(p["id"]), json=refine_body(base, "busier"))
    second = user_a.client.post(url(p["id"]), json=refine_body(base, "busier"))
    assert first.status_code == second.status_code == 200
    assert "cache_hit" not in [n["code"] for n in first.json()["notices"]]
    assert "cache_hit" in [n["code"] for n in second.json()["notices"]]


def test_fallback_uses_rule_based_refine_verbs(api_app, user_a):
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    failing = MockProvider([FallbackCause.network_error])

    def build(request: Request, db: Session = Depends(get_db)) -> AiOrchestrator:
        return AiOrchestrator(db, request.app.state.settings, failing, RuleBasedProvider())

    api_app.dependency_overrides[get_orchestrator] = build
    for verb in ("busier", "simpler", "higher", "lower"):
        res = user_a.client.post(url(p["id"]), json=refine_body(base, f"make it {verb}"))
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["provider"] == "rule_based"
        assert any(n["code"] == "fallback" for n in data["notices"])
        assert all(s["layer"] == base["layer"] for s in data["suggestions"])


@settings(max_examples=100, deadline=None)
@given(st.text(min_size=201, max_size=400))
def test_property_long_instruction_rejected_by_schema(text):
    """Instruction length limit (Req 8.7): any text over 200 chars fails AiRefineRequest."""
    import pytest
    from pydantic import ValidationError

    from app.schemas.ai import AiRefineRequest

    with pytest.raises(ValidationError) as exc:
        AiRefineRequest.model_validate(
            {"snapshot": snapshot_dict(), "baseSuggestion": {}, "instruction": text}
        )
    assert any(e["loc"] == ("instruction",) for e in exc.value.errors())


# ---- Task 35.5 additions: rate limit, in-progress, request log (Req 17.8, 17.9, 22.8) ----


def test_refine_over_quota_is_429_with_retry_after_seconds(api_app, db_engine, user_a):
    """Req 17.9: the 429 carries the seconds to wait, in the body and in Retry-After."""
    from app.config import Settings
    from app.db.repos import ai_logs
    from tests.conftest import test_database_url

    p = create(user_a)
    base = base_suggestion(user_a, p["id"])  # uses the default quota, before the limit is lowered
    api_app.state.settings = Settings(database_url=test_database_url(), ai_quota_per_minute=1)
    with Session(db_engine) as s:
        ai_logs.insert_log(s, user_a.id, kind="refine", outcome="ok", counts_toward_quota=True)
    res = user_a.client.post(url(p["id"]), json=refine_body(base, "simpler"))
    assert res.status_code == 429 and code(res) == "rate_limited"
    seconds = res.json()["error"]["retryAfterSeconds"]
    assert isinstance(seconds, int) and seconds >= 1
    assert int(res.headers["Retry-After"]) == seconds


def test_refine_while_request_in_flight_is_429(user_a):
    """Req 17.8."""
    from uuid import UUID

    from app.ai import inflight

    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    with inflight.guard(user_a.id, UUID(p["id"])):
        res = user_a.client.post(url(p["id"]), json=refine_body(base, "simpler"))
    assert res.status_code == 429 and code(res) == "request_in_progress"


def test_refine_writes_log_row_without_instruction_text(api_app, db_engine, user_a):
    """Req 22.8: one 'refine' log row per request; cache hit logged as such; no user text stored."""
    from sqlalchemy import select

    from app.db.models import AiRequestLog

    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    secret = "make it busier zzq-unique-marker"
    first = user_a.client.post(url(p["id"]), json=refine_body(base, secret))
    second = user_a.client.post(url(p["id"]), json=refine_body(base, secret))
    assert first.status_code == second.status_code == 200
    with Session(db_engine) as s:
        rows = list(
            s.scalars(
                select(AiRequestLog)
                .where(AiRequestLog.owner_id == user_a.id, AiRequestLog.kind == "refine")
                .order_by(AiRequestLog.created_at)
            )
        )
    assert [r.id for r in rows] == [
        __import__("uuid").UUID(first.json()["requestId"]),
        __import__("uuid").UUID(second.json()["requestId"]),
    ]
    assert rows[0].cache_hit is False and rows[0].outcome == "ok"
    assert not rows[0].counts_toward_quota  # offline provider calls never use the AI quota
    assert rows[0].provider == "rule_based" and rows[0].latency_ms is not None
    assert rows[1].cache_hit is True and rows[1].outcome == "cache_hit"
    assert not rows[1].counts_toward_quota
    assert all("zzq-unique-marker" not in str(vars(r)) for r in rows)


def test_whitespace_only_instruction_is_not_a_server_error(user_a):
    """The server only enforces 1..200 characters; the client trims. It must not crash."""
    p = create(user_a)
    base = base_suggestion(user_a, p["id"])
    res = user_a.client.post(url(p["id"]), json=refine_body(base, "   "))
    assert res.status_code in (200, 422), res.text
