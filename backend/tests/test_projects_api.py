"""Task 17.3: project routes (Req 12.3 to 12.7, 20.2, 20.12, 20.15, 20.16, 21.12)."""

from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def doc(bpm: int = 120) -> dict:
    return {
        "schemaVersion": 1,
        "settings": {"bpm": bpm, "key": 0, "scale": "major", "loop": {"bars": 4, "enabled": True}},
        "tracks": [
            {
                "id": "t1",
                "name": "Bass",
                "type": "bass",
                "voicePreset": "bass",
                "mixer": {"volume": 0.8, "mute": False, "solo": False},
                "notes": [],
            }
        ],
    }


def create(user, name="Song", bpm=120):
    res = user.client.post("/api/v1/projects", json={"name": name, "document": doc(bpm)})
    assert res.status_code == 201, res.text
    return res.json()


def code(res) -> str:
    return res.json()["error"]["code"]


def test_create_get_list_happy_path(user_a):
    p = create(user_a)
    assert p["revision"] == 1 and p["name"] == "Song"
    assert set(p) >= {"id", "name", "revision", "createdAt", "updatedAt", "document"}
    got = user_a.client.get(f"/api/v1/projects/{p['id']}")
    assert got.status_code == 200 and got.json()["document"]["settings"]["bpm"] == 120
    listed = user_a.client.get("/api/v1/projects").json()
    assert listed["total"] == 1 and listed["page"] == 1 and listed["pageSize"] == 20
    assert set(listed["items"][0]) == {"id", "name", "revision", "updatedAt"}


def test_put_bumps_revision_and_stale_is_409(user_a):
    p = create(user_a)
    url = f"/api/v1/projects/{p['id']}"
    ok = user_a.client.put(url, json={"document": doc(140), "expectedRevision": 1})
    assert ok.status_code == 200 and ok.json()["revision"] == 2
    assert ok.json()["document"]["settings"]["bpm"] == 140
    stale = user_a.client.put(url, json={"document": doc(90), "expectedRevision": 1})
    assert stale.status_code == 409 and code(stale) == "revision_conflict"


def test_patch_rename_and_conflicts(user_a):
    p = create(user_a, "One")
    create(user_a, "Two")
    url = f"/api/v1/projects/{p['id']}"
    ok = user_a.client.patch(url, json={"name": "Renamed", "expectedRevision": 1})
    assert ok.status_code == 200 and ok.json()["name"] == "Renamed" and ok.json()["revision"] == 2
    stale = user_a.client.patch(url, json={"name": "Other", "expectedRevision": 1})
    assert stale.status_code == 409 and code(stale) == "revision_conflict"
    clash = user_a.client.patch(url, json={"name": "two", "expectedRevision": 2})
    assert clash.status_code == 409 and code(clash) == "name_conflict"


def test_create_duplicate_name_is_409_name_conflict(user_a):
    create(user_a, "Song")
    res = user_a.client.post("/api/v1/projects", json={"name": "SONG", "document": doc()})
    assert res.status_code == 409 and code(res) == "name_conflict"


def test_delete_then_404(user_a):
    p = create(user_a)
    url = f"/api/v1/projects/{p['id']}"
    assert user_a.client.delete(url).status_code == 204
    assert user_a.client.get(url).status_code == 404
    assert user_a.client.delete(url).status_code == 404


def test_duplicate_names_copy_and_copy_2(user_a):
    p = create(user_a, "Song")
    url = f"/api/v1/projects/{p['id']}/duplicate"
    first = user_a.client.post(url)
    second = user_a.client.post(url)
    assert first.status_code == 201 and first.json()["name"] == "Song (copy)"
    assert second.json()["name"] == "Song (copy 2)"
    assert first.json()["id"] != p["id"] and first.json()["revision"] == 1


def test_other_users_project_is_404_for_every_route(user_a, user_b):
    p = create(user_a)
    url = f"/api/v1/projects/{p['id']}"
    c = user_b.client
    calls = [
        c.get(url),
        c.put(url, json={"document": doc(), "expectedRevision": 1}),
        c.patch(url, json={"name": "Mine", "expectedRevision": 1}),
        c.delete(url),
        c.post(url + "/duplicate"),
    ]
    for res in calls:
        assert res.status_code == 404 and code(res) == "not_found"
    assert c.get("/api/v1/projects").json()["total"] == 0
    assert user_a.client.get(url).json()["revision"] == 1  # untouched


def test_user_id_in_body_query_or_header_is_ignored(user_a, user_b):
    p = create(user_a)
    res = user_b.client.get(
        f"/api/v1/projects/{p['id']}?ownerId={user_a.id}", headers={"X-User-Id": str(user_a.id)}
    )
    assert res.status_code == 404


def test_unknown_project_id_is_404(user_a):
    assert user_a.client.get(f"/api/v1/projects/{uuid4()}").status_code == 404


@pytest.mark.parametrize(
    "method,path",
    [
        ("get", "/projects"),
        ("post", "/projects"),
        ("get", f"/projects/{uuid4()}"),
        ("put", f"/projects/{uuid4()}"),
        ("patch", f"/projects/{uuid4()}"),
        ("delete", f"/projects/{uuid4()}"),
        ("post", f"/projects/{uuid4()}/duplicate"),
    ],
)
def test_requests_without_token_are_401(api_app, method, path):
    client = TestClient(api_app, raise_server_exceptions=False)
    res = getattr(client, method)("/api/v1" + path)
    assert res.status_code == 401 and code(res) == "unauthorized"


def test_pagination_bounds(user_a):
    for i in range(3):
        create(user_a, f"P{i}")
    page = user_a.client.get("/api/v1/projects?page=2&pageSize=2").json()
    assert page["total"] == 3 and len(page["items"]) == 1 and page["page"] == 2 and page["pageSize"] == 2
    assert user_a.client.get("/api/v1/projects?pageSize=100").status_code == 200
    assert user_a.client.get("/api/v1/projects?page=9").json()["items"] == []
    for q in ["page=0", "page=-1", "pageSize=0", "pageSize=101", "page=abc", "pageSize=x"]:
        res = user_a.client.get(f"/api/v1/projects?{q}")
        assert res.status_code == 422 and code(res) == "validation_error", q


def test_validation_errors_name_fields(user_a):
    res = user_a.client.post("/api/v1/projects", json={"name": "", "document": doc()})
    assert res.status_code == 422
    assert "name" in [d["field"] for d in res.json()["error"]["details"]]
    bad = doc(500)
    res = user_a.client.post("/api/v1/projects", json={"name": "X", "document": bad})
    assert res.status_code == 422
    assert "document.settings.bpm" in [d["field"] for d in res.json()["error"]["details"]]
    p = create(user_a)
    res = user_a.client.put(f"/api/v1/projects/{p['id']}", json={"document": doc()})
    assert res.status_code == 422


def test_openapi_lists_project_routes_with_camel_case_models():
    schema = create_app(Settings()).openapi()
    paths = schema["paths"]
    assert set(paths["/api/v1/projects"]) == {"get", "post"}
    assert set(paths["/api/v1/projects/{project_id}"]) == {"get", "put", "patch", "delete"}
    assert set(paths["/api/v1/projects/{project_id}/duplicate"]) == {"post"}
    params = {p["name"] for p in paths["/api/v1/projects"]["get"]["parameters"]}
    assert params - {"authorization"} == {"page", "pageSize"}
    comps = schema["components"]["schemas"]
    assert "expectedRevision" in comps["ProjectUpdate"]["properties"]
    assert "expectedRevision" in comps["ProjectRename"]["properties"]
    assert {"createdAt", "updatedAt"} <= set(comps["StoredProject"]["properties"])
    page_name = next(n for n in comps if n.startswith("Page"))
    assert "pageSize" in comps[page_name]["properties"]
