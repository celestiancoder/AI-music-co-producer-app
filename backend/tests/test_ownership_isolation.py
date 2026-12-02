"""Task 17.5: ownership isolation on project routes.

Property 23 (Ownership isolation). Validates: Requirements 18.10, 20.15, 21.12.
User B can never read, change, rename, delete or duplicate user A's project. Every such call
returns 404 `not_found`, and A's stored project (document, name, revision) stays unchanged.
"""

from uuid import uuid4

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from tests.test_projects_api import code, create, doc

BASE = "/api/v1/projects"

# One entry per route B can call on a project id. Each takes (client, url) and returns a response.
OPS = {
    "get": lambda c, u, bpm, name: c.get(u),
    "put": lambda c, u, bpm, name: c.put(u, json={"document": doc(bpm), "expectedRevision": 1}),
    "patch": lambda c, u, bpm, name: c.patch(u, json={"name": name, "expectedRevision": 1}),
    "delete": lambda c, u, bpm, name: c.delete(u),
    "duplicate": lambda c, u, bpm, name: c.post(u + "/duplicate"),
}

names = st.text(alphabet="abcdefghijklmnopqrstuvwxyz ", min_size=1, max_size=20).filter(
    lambda s: s.strip() == s and s != ""
)
op_calls = st.lists(
    st.tuples(st.sampled_from(sorted(OPS)), st.integers(40, 240), names),
    min_size=1,
    max_size=8,
)


def snapshot(user, project_id) -> dict:
    res = user.client.get(f"{BASE}/{project_id}")
    assert res.status_code == 200, res.text
    body = res.json()
    return {k: body[k] for k in ("document", "name", "revision", "updatedAt")}


# Feature: ai-music-co-producer, Property 23: Ownership isolation
@settings(
    max_examples=100,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)
@given(calls=op_calls)
def test_property_23_foreign_calls_are_404_and_change_nothing(user_a, user_b, calls):
    p = create(user_a, f"A-{uuid4().hex[:12]}")
    before = snapshot(user_a, p["id"])
    url = f"{BASE}/{p['id']}"

    for op, bpm, name in calls:
        res = OPS[op](user_b.client, url, bpm, name)
        assert res.status_code == 404, (op, res.text)
        assert code(res) == "not_found"

    assert snapshot(user_a, p["id"]) == before
    # B never sees A's projects, and totals count only B's own.
    listed = user_b.client.get(BASE).json()
    assert listed["items"] == [] and listed["total"] == 0
    a_list = user_a.client.get(BASE).json()
    assert p["id"] in [i["id"] for i in a_list["items"]]


# Feature: ai-music-co-producer, Property 23: Ownership isolation
@settings(
    max_examples=100,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)
@given(a_count=st.integers(0, 3), b_count=st.integers(0, 3))
def test_property_23_lists_and_totals_only_count_own_projects(user_a, user_b, a_count, b_count):
    a_ids = {create(user_a, f"A-{uuid4().hex[:12]}")["id"] for _ in range(a_count)}
    b_ids = {create(user_b, f"B-{uuid4().hex[:12]}")["id"] for _ in range(b_count)}
    # Other examples leave rows behind, so compare against what each user can see now.
    for user, mine, theirs in ((user_a, a_ids, b_ids), (user_b, b_ids, a_ids)):
        body = user.client.get(f"{BASE}?pageSize=100").json()
        seen = {i["id"] for i in body["items"]}
        assert mine <= seen and not (theirs & seen)
        assert body["total"] == len(seen)


def test_property_23_b_can_reuse_a_project_name(user_a, user_b):
    p = create(user_a, "Shared Name")
    mine = create(user_b, "shared name")
    assert mine["id"] != p["id"] and mine["name"] == "shared name"
    assert user_a.client.get(f"{BASE}/{p['id']}").json()["name"] == "Shared Name"


def test_property_23_user_id_in_body_query_or_header_never_changes_ownership(user_a, user_b):
    p = create(user_a)
    before = snapshot(user_a, p["id"])
    url = f"{BASE}/{p['id']}"
    spoof_headers = {
        "X-User-Id": str(user_a.id),
        "X-Owner-Id": str(user_a.id),
        "X-Forwarded-User": str(user_a.id),
    }
    spoof_body = {"userId": str(user_a.id), "ownerId": str(user_a.id), "sub": str(user_a.id)}

    spoofed = user_b.client
    spoofed_params = {k: str(user_a.id) for k in ("userId", "ownerId", "owner_id", "sub")}
    query_calls = {
        "get": lambda: spoofed.get(url, params=spoofed_params),
        "put": lambda: spoofed.put(
            url, params=spoofed_params, json={"document": doc(), "expectedRevision": 1}
        ),
        "patch": lambda: spoofed.patch(
            url, params=spoofed_params, json={"name": "Hijack", "expectedRevision": 1}
        ),
        "delete": lambda: spoofed.delete(url, params=spoofed_params),
        "duplicate": lambda: spoofed.post(url + "/duplicate", params=spoofed_params),
    }
    for op, call in query_calls.items():
        res = call()
        assert res.status_code == 404 and code(res) == "not_found", (op, "query", res.text)
    for op, call in {
        "get": lambda: user_b.client.get(url, headers=spoof_headers),
        "put": lambda: user_b.client.put(
            url, json={"document": doc(), "expectedRevision": 1}, headers=spoof_headers
        ),
        "patch": lambda: user_b.client.patch(
            url, json={"name": "Hijack", "expectedRevision": 1}, headers=spoof_headers
        ),
        "delete": lambda: user_b.client.delete(url, headers=spoof_headers),
        "duplicate": lambda: user_b.client.post(url + "/duplicate", headers=spoof_headers),
    }.items():
        res = call()
        assert res.status_code == 404 and code(res) == "not_found", (op, "header", res.text)

    # Body fields naming A: either rejected, or accepted but owned by B (the token), never A.
    puts = user_b.client.put(
        url, json={"document": doc(), "expectedRevision": 1, **spoof_body}
    )
    assert puts.status_code in (404, 422)
    patch = user_b.client.patch(url, json={"name": "Hijack", "expectedRevision": 1, **spoof_body})
    assert patch.status_code in (404, 422)

    created = user_b.client.post(
        BASE, json={"name": "From B", "document": doc(), **spoof_body}
    )
    assert created.status_code in (201, 422)
    a_ids = {i["id"] for i in user_a.client.get(BASE).json()["items"]}
    assert a_ids == {p["id"]}  # nothing was added to A's account
    if created.status_code == 201:
        b_ids = {i["id"] for i in user_b.client.get(BASE).json()["items"]}
        assert created.json()["id"] in b_ids

    assert snapshot(user_a, p["id"]) == before


def test_property_23_foreign_id_looks_the_same_as_nonexistent_id(user_a, user_b):
    p = create(user_a)
    missing = str(uuid4())
    for op in OPS:
        foreign = OPS[op](user_b.client, f"{BASE}/{p['id']}", 150, "Other")
        absent = OPS[op](user_b.client, f"{BASE}/{missing}", 150, "Other")
        assert foreign.status_code == absent.status_code == 404, op
        assert code(foreign) == code(absent) == "not_found"
        assert foreign.json()["error"].get("message") == absent.json()["error"].get("message")
        assert foreign.content == absent.content or set(foreign.json()["error"]) == set(
            absent.json()["error"]
        )
