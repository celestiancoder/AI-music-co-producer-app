"""Task 17.7: project API error paths (Req 18.9, 20.13, 20.18, 12.11, 12.12).

Happy paths, 422 field names for each field and the error envelope are already covered by
test_projects_api.py and Property 27 in test_projects_properties.py. This file adds:
- 413 for oversized bodies on the real project routes, with stored data unchanged (Req 20.18),
- 422 naming `document.schemaVersion` for a version the server cannot store (Req 20.13),
- migration of the fake v0 document through the API (Property 21, Req 12.11),
- invalid stored documents: 500 `document_invalid` naming the field, never overwritten
  (Property 21, Req 12.12),
- a GET racing a DELETE gives 200 or 404, never 500.

Runs against the Docker Compose Postgres with MockVerifier (the `api_app` fixture). No network.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, insert, text, update
from sqlalchemy.engine import Engine

from app.db.models import Project
from app.schemas import migrations
from app.schemas.project import CURRENT_SCHEMA_VERSION, ProjectDocument
from tests.test_projects_api import code, create, doc

BASE = "/api/v1/projects"

ROW_SQL = text(
    "SELECT name, document::text AS document, schema_version, revision, created_at, updated_at"
    " FROM projects WHERE id = :id"
)


def raw_row(engine: Engine, project_id: str) -> dict[str, Any] | None:
    """The stored row exactly as Postgres has it, or None when it is gone."""
    with engine.connect() as conn:
        row = conn.execute(ROW_SQL, {"id": project_id}).first()
    return None if row is None else dict(row._mapping)


def owner_count(engine: Engine, owner_id: UUID) -> int:
    with engine.connect() as conn:
        return conn.execute(
            text("SELECT count(*) FROM projects WHERE owner_id = :o"), {"o": owner_id}
        ).scalar_one()


def insert_raw(engine: Engine, owner_id: UUID, document: Any, schema_version: int) -> str:
    """Store a row directly, bypassing the API's write validation (like data from an old release)."""
    with engine.begin() as conn:
        pid = conn.execute(
            insert(Project)
            .values(owner_id=owner_id, name="Old Song", document=document, schema_version=schema_version)
            .returning(Project.id)
        ).scalar_one()
    return str(pid)


def set_document(engine: Engine, project_id: str, document: Any) -> None:
    with engine.begin() as conn:
        conn.execute(update(Project).where(Project.id == UUID(project_id)).values(document=document))


def details(res) -> list[str]:
    return [d["field"] for d in res.json()["error"]["details"]]


# --- 413: oversized bodies leave stored data unchanged (Req 20.18, Property 27) ---------------


def padded_update(limit: int, extra: int) -> bytes:
    """A valid PUT body of exactly `limit + extra` bytes. `voicePreset` carries the padding."""
    body = {"document": doc(140), "expectedRevision": 1}
    body["document"]["tracks"][0]["voicePreset"] = ""
    base = len(json.dumps(body).encode())
    body["document"]["tracks"][0]["voicePreset"] = "x" * (limit + extra - base)
    raw = json.dumps(body).encode()
    assert len(raw) == limit + extra
    return raw


def test_body_at_the_limit_is_accepted(api_app, user_a):
    limit = api_app.state.settings.max_body_bytes
    p = create(user_a)
    res = user_a.client.put(
        f"{BASE}/{p['id']}", content=padded_update(limit, 0), headers={"Content-Type": "application/json"}
    )
    assert res.status_code == 200, res.text[:300]
    assert res.json()["revision"] == 2


@pytest.mark.parametrize("streamed", [False, True], ids=["content-length", "chunked"])
def test_oversized_update_is_413_and_leaves_the_project_unchanged(api_app, user_a, clean_db, streamed):
    limit = api_app.state.settings.max_body_bytes
    p = create(user_a)
    before = raw_row(clean_db, p["id"])
    raw = padded_update(limit, 1)  # valid JSON and a valid document, just one byte too large
    # A generator body is sent chunked, without Content-Length, so the limit is enforced by counting.
    content = (raw[i : i + 65536] for i in range(0, len(raw), 65536)) if streamed else raw
    res = user_a.client.put(
        f"{BASE}/{p['id']}", content=content, headers={"Content-Type": "application/json"}
    )
    assert res.status_code == 413 and code(res) == "payload_too_large"
    assert f"{limit / (1024 * 1024):g} MB" in res.json()["error"]["message"]
    assert raw_row(clean_db, p["id"]) == before


def test_oversized_create_is_413_and_stores_nothing(api_app, user_a, clean_db):
    limit = api_app.state.settings.max_body_bytes
    document = doc()
    document["tracks"][0]["voicePreset"] = "x" * limit
    res = user_a.client.post(BASE, json={"name": "Huge", "document": document})
    assert res.status_code == 413 and code(res) == "payload_too_large"
    assert owner_count(clean_db, user_a.id) == 0


# --- 422: schemaVersion the server cannot store (Req 20.13, 12.11, 12.12) -----------------------


@pytest.mark.parametrize("version", [CURRENT_SCHEMA_VERSION + 1, 99, 0, -1])
def test_create_with_unsupported_schema_version_is_422_and_stores_nothing(user_a, clean_db, version):
    document = doc()
    document["schemaVersion"] = version
    res = user_a.client.post(BASE, json={"name": "Song", "document": document})
    assert res.status_code == 422 and code(res) == "validation_error", res.text
    assert "document.schemaVersion" in details(res)
    assert owner_count(clean_db, user_a.id) == 0


@pytest.mark.parametrize("version", [CURRENT_SCHEMA_VERSION + 1, 0])
def test_update_with_unsupported_schema_version_is_422_and_changes_nothing(user_a, clean_db, version):
    p = create(user_a)
    before = raw_row(clean_db, p["id"])
    document = doc(90)
    document["schemaVersion"] = version
    res = user_a.client.put(f"{BASE}/{p['id']}", json={"document": document, "expectedRevision": 1})
    assert res.status_code == 422 and code(res) == "validation_error", res.text
    assert "document.schemaVersion" in details(res)
    assert raw_row(clean_db, p["id"]) == before
    assert user_a.client.get(f"{BASE}/{p['id']}").status_code == 200  # still readable


# --- Migration of the fake v0 document (Property 21, Req 12.11) ---------------------------------


def v1_document() -> dict:
    d = doc(100)
    d["tracks"][0]["notes"] = [
        {"id": "n1", "pitch": 36, "startTick": 0, "durationTick": 480, "velocity": 100},
        {"id": "n2", "pitch": 43, "startTick": 960, "durationTick": 240, "velocity": 90},
    ]
    return d


def v0_document() -> dict:
    """The fake v0 shape: like v1 but without `settings.loop`."""
    d = v1_document()
    d["schemaVersion"] = 0
    del d["settings"]["loop"]
    return d


def v0_to_v1(d: dict) -> dict:
    return {**d, "settings": {**d["settings"], "loop": {"bars": 4, "enabled": True}}}


def test_fake_v0_document_is_migrated_on_read_and_rewritten_on_next_save(user_a, clean_db, monkeypatch):
    monkeypatch.setitem(migrations.REGISTRY, 0, v0_to_v1)
    pid = insert_raw(clean_db, user_a.id, v0_document(), 0)
    before = raw_row(clean_db, pid)
    url = f"{BASE}/{pid}"

    res = user_a.client.get(url)
    assert res.status_code == 200, res.text
    migrated = res.json()["document"]
    expected = ProjectDocument.model_validate(v1_document()).model_dump(by_alias=True, mode="json")
    assert migrated == expected  # current version, loop added, tracks and notes kept
    assert raw_row(clean_db, pid) == before  # migrated in memory only

    saved = user_a.client.put(url, json={"document": migrated, "expectedRevision": 1})
    assert saved.status_code == 200 and saved.json()["revision"] == 2
    row = raw_row(clean_db, pid)
    assert row["schema_version"] == CURRENT_SCHEMA_VERSION
    assert json.loads(row["document"]) == expected


def test_v0_document_without_a_migration_is_500_and_unchanged(user_a, clean_db):
    assert 0 not in migrations.REGISTRY  # the real registry has no migrations yet
    pid = insert_raw(clean_db, user_a.id, v0_document(), 0)
    before = raw_row(clean_db, pid)
    res = user_a.client.get(f"{BASE}/{pid}")
    assert res.status_code == 500 and code(res) == "document_invalid"
    assert details(res) == ["schemaVersion"]
    assert raw_row(clean_db, pid) == before


# --- Invalid stored document: 500 naming the field, never overwritten (Property 21, Req 12.12) --


def _bpm_999(d: dict) -> Any:
    return {**d, "settings": {**d["settings"], "bpm": 999}}


CORRUPTIONS = {
    "bpm out of range": (_bpm_999, "settings.bpm"),
    "tracks missing": (lambda d: {k: v for k, v in d.items() if k != "tracks"}, "tracks"),
    "newer schema version": (lambda d: {**d, "schemaVersion": CURRENT_SCHEMA_VERSION + 1}, "schemaVersion"),
    "not an object": (lambda d: [d], "document"),
}


@pytest.mark.parametrize("corruption", sorted(CORRUPTIONS))
def test_invalid_stored_document_is_500_naming_the_field_and_never_overwritten(
    user_a, clean_db, corruption
):
    corrupt, field = CORRUPTIONS[corruption]
    p = create(user_a)
    url = f"{BASE}/{p['id']}"
    set_document(clean_db, p["id"], corrupt(doc()))
    before = raw_row(clean_db, p["id"])

    got = user_a.client.get(url)
    assert got.status_code == 500 and code(got) == "document_invalid"
    assert details(got) == [field]
    assert f"'{field}'" in got.json()["error"]["message"]

    dup = user_a.client.post(url + "/duplicate")
    assert dup.status_code == 500 and code(dup) == "document_invalid"
    assert owner_count(clean_db, user_a.id) == 1  # no copy of a broken document

    renamed = user_a.client.patch(url, json={"name": "Renamed", "expectedRevision": 1})
    assert renamed.status_code == 500 and code(renamed) == "document_invalid"

    assert raw_row(clean_db, p["id"]) == before  # name, document and revision untouched


# --- A GET racing a DELETE ---------------------------------------------------------------------


def test_get_racing_a_delete_is_200_or_404_never_500(api_app, user_a, clean_db):
    p = create(user_a)  # also builds the app's session factory
    factory = api_app.state.session_factory
    deleted: list[bool] = []

    def delete_when_the_read_ends(session) -> None:
        # Runs when the GET ends its read transaction: another request deletes the row right then.
        if not deleted:
            deleted.append(True)
            with clean_db.begin() as conn:
                conn.execute(text("DELETE FROM projects WHERE id = :id"), {"id": p["id"]})

    event.listen(factory, "after_rollback", delete_when_the_read_ends)
    try:
        with TestClient(
            api_app, headers={"Authorization": f"Bearer test:{user_a.id}"}, raise_server_exceptions=False
        ) as client:
            res = client.get(f"{BASE}/{p['id']}")
    finally:
        event.remove(factory, "after_rollback", delete_when_the_read_ends)

    assert deleted, "the concurrent delete did not run"
    assert res.status_code in (200, 404), res.text
    if res.status_code == 200:
        assert res.json()["id"] == p["id"] and res.json()["document"] == p["document"]
    assert user_a.client.get(f"{BASE}/{p['id']}").status_code == 404
