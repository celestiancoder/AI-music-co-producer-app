"""Integration tests for app/db/repos/projects.py against the Compose Postgres (task 17.2)."""

import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db.repos import projects as repo
from app.errors import AppError
from app.schemas.project import ProjectDocument


def make_doc(bpm: int = 120) -> ProjectDocument:
    return ProjectDocument.model_validate(
        {
            "schemaVersion": 1,
            "settings": {
                "bpm": bpm,
                "key": 0,
                "scale": "major",
                "loop": {"bars": 4, "enabled": True},
            },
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
    )


@pytest.fixture
def session(clean_db):
    with Session(clean_db, expire_on_commit=False) as s:
        yield s


def code_of(call) -> tuple[int, str]:
    with pytest.raises(AppError) as info:
        call()
    return info.value.status_code, info.value.code


def test_create_and_get_round_trip(session):
    owner = uuid.uuid4()
    created = repo.create_project(session, owner, "Song", make_doc())
    assert created.revision == 1
    got = repo.get_project(session, owner, created.id)
    assert got.document == make_doc() and got.name == "Song"


def test_other_owner_gets_404_everywhere(session):
    a, b = uuid.uuid4(), uuid.uuid4()
    p = repo.create_project(session, a, "Song", make_doc())
    assert code_of(lambda: repo.get_project(session, b, p.id)) == (404, "not_found")
    assert code_of(lambda: repo.update_project(session, b, p.id, make_doc(), 1)) == (404, "not_found")
    assert code_of(lambda: repo.rename_project(session, b, p.id, "X", 1)) == (404, "not_found")
    assert code_of(lambda: repo.delete_project(session, b, p.id)) == (404, "not_found")
    assert code_of(lambda: repo.duplicate_project(session, b, p.id)) == (404, "not_found")
    assert repo.list_projects(session, b).total == 0
    assert repo.get_project(session, a, p.id).name == "Song"  # untouched


def test_update_bumps_revision_and_detects_stale(session):
    owner = uuid.uuid4()
    p = repo.create_project(session, owner, "Song", make_doc())
    u = repo.update_project(session, owner, p.id, make_doc(bpm=90), 1)
    assert u.revision == 2 and u.document.settings.bpm == 90
    assert u.updated_at > p.updated_at
    assert code_of(lambda: repo.update_project(session, owner, p.id, make_doc(bpm=70), 1)) == (
        409,
        "revision_conflict",
    )
    assert repo.get_project(session, owner, p.id).document.settings.bpm == 90


def test_rename_optimistic_and_name_conflict(session):
    owner = uuid.uuid4()
    p = repo.create_project(session, owner, "Song", make_doc())
    repo.create_project(session, owner, "Other", make_doc())
    r = repo.rename_project(session, owner, p.id, "Renamed", 1)
    assert (r.name, r.revision) == ("Renamed", 2)
    assert code_of(lambda: repo.rename_project(session, owner, p.id, "Z", 1)) == (
        409,
        "revision_conflict",
    )
    assert code_of(lambda: repo.rename_project(session, owner, p.id, "oTHER", 2)) == (
        409,
        "name_conflict",
    )
    assert repo.get_project(session, owner, p.id).revision == 2  # nothing written


def test_name_unique_per_owner_case_insensitive(session):
    a, b = uuid.uuid4(), uuid.uuid4()
    repo.create_project(session, a, "Song", make_doc())
    assert code_of(lambda: repo.create_project(session, a, "SONG", make_doc())) == (
        409,
        "name_conflict",
    )
    repo.create_project(session, b, "Song", make_doc())  # other owner may reuse it


def test_list_pages_ordered_by_updated_desc(session):
    owner = uuid.uuid4()
    ps = [repo.create_project(session, owner, f"P{i}", make_doc()) for i in range(3)]
    repo.update_project(session, owner, ps[0].id, make_doc(bpm=100), 1)  # P0 is now newest
    page1 = repo.list_projects(session, owner, page=1, page_size=2)
    assert page1.total == 3 and [i.name for i in page1.items] == ["P0", "P2"]
    page2 = repo.list_projects(session, owner, page=2, page_size=2)
    assert [i.name for i in page2.items] == ["P1"]


def test_delete_removes_project(session):
    owner = uuid.uuid4()
    p = repo.create_project(session, owner, "Song", make_doc())
    repo.delete_project(session, owner, p.id)
    assert code_of(lambda: repo.get_project(session, owner, p.id)) == (404, "not_found")


def test_duplicate_names_increment(session):
    owner = uuid.uuid4()
    p = repo.create_project(session, owner, "Song", make_doc())
    names = [repo.duplicate_project(session, owner, p.id).name for _ in range(3)]
    assert names == ["Song (copy)", "Song (copy 2)", "Song (copy 3)"]
    fourth = repo.duplicate_project(session, owner, p.id)
    assert (fourth.name, fourth.revision) == ("Song (copy 4)", 1)


def test_duplicate_is_case_insensitive_and_fits_100_chars(session):
    owner = uuid.uuid4()
    repo.create_project(session, owner, "SONG (COPY)", make_doc())
    song = repo.create_project(session, owner, "Song", make_doc())
    assert repo.duplicate_project(session, owner, song.id).name == "Song (copy 2)"
    long = repo.create_project(session, owner, "x" * 100, make_doc())
    dup = repo.duplicate_project(session, owner, long.id)
    assert len(dup.name) == 100 and dup.name.endswith(" (copy)")


def test_copy_name_pure():
    assert repo.copy_name("A", set()) == "A (copy)"
    assert repo.copy_name("A", {"a (copy)"}) == "A (copy 2)"


def test_invalid_stored_document_reads_as_document_invalid(session):
    owner = uuid.uuid4()
    p = repo.create_project(session, owner, "Song", make_doc())
    session.execute(
        text("UPDATE projects SET document = '{\"schemaVersion\": 1}'::jsonb WHERE id = :id"),
        {"id": p.id},
    )
    session.commit()
    assert code_of(lambda: repo.get_project(session, owner, p.id)) == (500, "document_invalid")
