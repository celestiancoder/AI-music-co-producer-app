"""Task 31.3: decision memory changes the next recommendation, end to end through the API.

Req 11.4 to 11.7 and Property 15 (rejection avoidance, checked here by example, not by property).
Rule-based provider as the primary (no network). Compose Postgres through the api_app fixtures.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

from app.ai.features import extract_features, feature_keys
from app.ai.providers.rule_based import RuleBasedProvider
from app.schemas.ai import DrumsPattern, NotesPattern
from tests.test_ai_orchestrator import snapshot_dict
from tests.test_projects_api import code, create


def rec_url(pid: str) -> str:
    return f"/api/v1/projects/{pid}/ai/recommend"


def dec_url(pid: str) -> str:
    return f"/api/v1/projects/{pid}/decisions"


def recommend(user, pid: str, **kw):
    return user.client.post(rec_url(pid), json={"snapshot": snapshot_dict(), **kw})


def decide(user, pid: str, suggestion: dict, outcome: str) -> dict:
    """Post a decision for a suggestion exactly as the client does and return the stored record."""
    res = user.client.post(dec_url(pid), json={
        "id": str(uuid4()), "suggestionId": suggestion["id"], "layer": suggestion["layer"],
        "outcome": outcome, "provider": suggestion["provider"], "pattern": suggestion["pattern"],
        "citedDecisionIds": [], "createdAt": datetime.now(UTC).isoformat(),
    })
    assert res.status_code == 201, res.text
    return res.json()


def keys_of(suggestion: dict, bars: int = 4) -> set[str]:
    model = DrumsPattern if suggestion["pattern"]["kind"] == "drums" else NotesPattern
    pattern = model.model_validate(suggestion["pattern"])
    return set(feature_keys(extract_features(pattern, bars, suggestion["layer"])))


def record_keys(record: dict) -> set[str]:
    f = record["features"]
    return {f"density={f['density']}", f"span={f['span']}", f"register={f['register']}", f"rhythm={f['rhythm']}"}


def use_rule_based(api_app) -> None:
    api_app.state.ai_provider = RuleBasedProvider()


def test_two_rejections_keep_that_feature_out_of_the_next_recommendation(api_app, user_a):
    use_rule_based(api_app)
    p = create(user_a)
    first = recommend(user_a, p["id"]).json()
    victim = first["suggestions"][0]
    record = decide(user_a, p["id"], victim, "rejected")
    assert record_keys(record) == keys_of(victim)  # the project loop is 4 bars, like the snapshot
    decide(user_a, p["id"], victim, "rejected")

    res = recommend(user_a, p["id"])
    assert res.status_code == 200, res.text
    data = res.json()
    blocked = keys_of(victim)
    for s in data["suggestions"]:
        if s["layer"] == victim["layer"]:
            assert not keys_of(s) & blocked
    assert victim["pattern"] not in [s["pattern"] for s in data["suggestions"]]


def test_one_rejection_does_not_block_but_lowers_the_pattern(api_app, user_a):
    use_rule_based(api_app)
    p = create(user_a)
    first = recommend(user_a, p["id"]).json()
    top = first["suggestions"][0]
    decide(user_a, p["id"], top, "rejected")
    after = recommend(user_a, p["id"]).json()
    assert after["suggestions"][0]["pattern"] != top["pattern"]


def test_accepted_features_score_higher_and_are_cited(api_app, user_a):
    use_rule_based(api_app)
    p = create(user_a)
    first = recommend(user_a, p["id"]).json()
    chosen = first["suggestions"][-1]
    old_index = len(first["suggestions"]) - 1
    record = decide(user_a, p["id"], chosen, "accepted")

    after = recommend(user_a, p["id"]).json()
    assert after["targetLayer"] == first["targetLayer"]
    patterns = [s["pattern"] for s in after["suggestions"]]
    assert chosen["pattern"] in patterns
    assert patterns.index(chosen["pattern"]) < old_index
    again = after["suggestions"][patterns.index(chosen["pattern"])]
    assert record["id"] in again["citedDecisionIds"]  # Req 11.7
    assert "accepted" in again["rationale"].lower()


def test_cache_is_not_served_after_memory_changes(api_app, user_a):
    use_rule_based(api_app)
    p = create(user_a)
    first = recommend(user_a, p["id"]).json()
    again = recommend(user_a, p["id"]).json()
    assert any(n["code"] == "cache_hit" for n in again["notices"])  # same memory: cached

    victim = first["suggestions"][0]
    decide(user_a, p["id"], victim, "rejected")
    decide(user_a, p["id"], victim, "rejected")
    after = recommend(user_a, p["id"]).json()
    assert all(n["code"] != "cache_hit" for n in after["notices"])
    assert victim["pattern"] not in [s["pattern"] for s in after["suggestions"]]


def test_clearing_decisions_removes_the_effect(api_app, user_a):
    use_rule_based(api_app)
    p = create(user_a)
    first = recommend(user_a, p["id"], bypassCache=True).json()
    victim = first["suggestions"][0]
    decide(user_a, p["id"], victim, "rejected")
    decide(user_a, p["id"], victim, "rejected")
    changed = recommend(user_a, p["id"], bypassCache=True).json()
    assert victim["pattern"] not in [s["pattern"] for s in changed["suggestions"]]

    assert user_a.client.delete(dec_url(p["id"])).status_code == 204
    restored = recommend(user_a, p["id"], bypassCache=True).json()
    assert [s["pattern"] for s in restored["suggestions"]] == [s["pattern"] for s in first["suggestions"]]
    assert all(not s["citedDecisionIds"] for s in restored["suggestions"])


def test_everything_rejected_twice_gives_memory_exhausted_409(api_app, user_a):
    use_rule_based(api_app)
    p = create(user_a)
    res = recommend(user_a, p["id"])
    for _ in range(60):  # each round blocks the features of everything offered
        if res.status_code != 200:
            break
        for s in res.json()["suggestions"]:
            decide(user_a, p["id"], s, "rejected")
            decide(user_a, p["id"], s, "rejected")
        res = recommend(user_a, p["id"])
    assert res.status_code == 409, res.text
    assert code(res) == "memory_exhausted"

    # Clearing the memory makes recommendations possible again.
    assert user_a.client.delete(dec_url(p["id"])).status_code == 204
    assert recommend(user_a, p["id"]).status_code == 200


def test_memory_of_one_project_does_not_affect_another(api_app, user_a):
    use_rule_based(api_app)
    p1, p2 = create(user_a, "One"), create(user_a, "Two")
    base = recommend(user_a, p2["id"], bypassCache=True).json()
    victim = recommend(user_a, p1["id"]).json()["suggestions"][0]
    decide(user_a, p1["id"], victim, "rejected")
    decide(user_a, p1["id"], victim, "rejected")
    other = recommend(user_a, p2["id"], bypassCache=True).json()
    assert [s["pattern"] for s in other["suggestions"]] == [s["pattern"] for s in base["suggestions"]]
