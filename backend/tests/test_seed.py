"""Demo project and seed command (Req 15.7, 18.15)."""

from uuid import uuid4

from sqlalchemy.orm import Session

from app.db.repos import projects as repo
from app.seed import DEMO_PATH, load_demo, seed_demo


def test_bundled_demo_validates_and_has_drums_and_chords_but_no_bass():
    demo = load_demo()
    types = [t.type for t in demo.document.tracks]
    assert "drums" in types and "chords" in types and "bass" not in types
    assert DEMO_PATH.name == "demo-project.json"


def test_demo_notes_are_in_ticks_within_loop():
    demo = load_demo()
    loop_end = demo.document.settings.loop.bars * 1920
    for track in demo.document.tracks:
        for n in track.notes:
            assert n.start_tick % 120 == 0 and n.start_tick + n.duration_tick <= loop_end


def test_seed_stores_demo_only_for_chosen_owner_and_is_idempotent(clean_db):
    owner, other = uuid4(), uuid4()
    with Session(clean_db) as s:
        stored = seed_demo(s, owner)
        assert stored is not None
        assert seed_demo(s, owner) is None  # second run adds nothing
        assert repo.list_projects(s, owner).total == 1
        assert repo.list_projects(s, other).total == 0
        assert repo.get_project(s, owner, stored.id).document == load_demo().document
