"""Task 17.6: property tests for concurrency, duplication, errors and pagination.

Property 20 (Optimistic concurrency). Validates: Requirements 12.18, 20.12.
Property 22 (Duplicate copies content with a unique name). Validates: Requirements 12.7.
Property 27 (Errors use one envelope and pagination is consistent).
Validates: Requirements 20.13, 20.14, 20.16.

Everything runs through the real API on the Docker Compose Postgres. Only the token verifier is
replaced (MockVerifier, from the `api_app` fixture). Each Hypothesis example uses fresh owner ids
and deletes those owners' rows when it ends, so examples never see each other's data.
"""

from __future__ import annotations

import json
import math
import re
import string
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from dataclasses import field as dc_field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from sqlalchemy import insert, text
from sqlalchemy.engine import Engine

from app.db.models import Project
from tests.test_projects_api import code, create, doc

BASE = "/api/v1/projects"
LANES = ("kick", "snare", "closed_hat", "open_hat")
TYPES = ("drums", "bass", "chords", "melody", "lead")
DB_SETTINGS = settings(
    max_examples=100,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow],
)


# --- Shared helpers -----------------------------------------------------------------------


@dataclass
class Owner:
    id: UUID
    client: TestClient


@contextmanager
def owners(app, engine: Engine, count: int = 1) -> Iterator[list[Owner]]:
    """Fresh users with their own clients. Their projects are deleted afterwards."""
    users: list[Owner] = []
    try:
        with ExitStack() as stack:
            for _ in range(count):
                uid = uuid4()
                client = TestClient(
                    app, headers={"Authorization": f"Bearer test:{uid}"}, raise_server_exceptions=False
                )
                # Entering the client keeps one event loop for all its requests (much faster).
                users.append(Owner(uid, stack.enter_context(client)))
            yield users
    finally:
        with engine.begin() as conn:
            conn.execute(
                text("DELETE FROM projects WHERE owner_id = ANY(:ids)"), {"ids": [u.id for u in users]}
            )


ROW_SQL = text(
    "SELECT id, owner_id, name, document::text AS document, schema_version, revision,"
    " created_at, updated_at FROM projects WHERE id = :id"
)


def raw_row(engine: Engine, project_id: str) -> dict[str, Any]:
    """The stored row exactly as Postgres has it (JSONB as its canonical text)."""
    with engine.connect() as conn:
        return dict(conn.execute(ROW_SQL, {"id": project_id}).one()._mapping)


def owner_names(engine: Engine, owner_id: UUID) -> list[str]:
    with engine.connect() as conn:
        return list(
            conn.execute(text("SELECT name FROM projects WHERE owner_id = :o"), {"o": owner_id}).scalars()
        )


# --- Property 20: Optimistic concurrency --------------------------------------------------

# Expected revision sent with an update: the stored one, one near it, or any integer at all.
expected_revisions = st.one_of(
    st.just(("stored", 0)),
    st.tuples(st.just("offset"), st.integers(-3, 3).filter(lambda d: d != 0)),
    st.tuples(st.just("any"), st.integers()),
)
update_attempts = st.lists(
    st.tuples(st.sampled_from(["put", "patch"]), expected_revisions, st.integers(40, 240)),
    min_size=1,
    max_size=6,
)


def resolve_revision(choice: tuple[str, int], stored: int) -> int:
    mode, value = choice
    if mode == "stored":
        return stored
    return stored + value if mode == "offset" else value


# Feature: ai-music-co-producer, Property 20: Optimistic concurrency
@DB_SETTINGS
@given(earlier_saves=st.integers(0, 3), attempts=update_attempts)
def test_property_20_update_applies_only_at_the_stored_revision(
    api_app, db_engine, earlier_saves, attempts
):
    """**Validates: Requirements 12.18, 20.12**"""
    with owners(api_app, db_engine) as (user,):
        p = create(user, "Song")
        url = f"{BASE}/{p['id']}"
        stored = 1
        for i in range(earlier_saves):
            res = user.client.put(url, json={"document": doc(100 + i), "expectedRevision": stored})
            assert res.status_code == 200, res.text
            stored += 1

        for n, (kind, choice, bpm) in enumerate(attempts):
            expected = resolve_revision(choice, stored)
            row_before = raw_row(db_engine, p["id"])
            body_before = user.client.get(url).content
            name = f"Song {n}"
            if kind == "put":
                res = user.client.put(url, json={"document": doc(bpm), "expectedRevision": expected})
            else:
                res = user.client.patch(url, json={"name": name, "expectedRevision": expected})

            if expected == stored:
                assert res.status_code == 200, res.text
                body = res.json()
                assert body["revision"] == stored + 1
                if kind == "put":
                    assert body["document"]["settings"]["bpm"] == bpm
                else:
                    assert body["name"] == name
                stored += 1
                assert raw_row(db_engine, p["id"])["revision"] == stored
            else:
                assert res.status_code == 409, (expected, stored, res.text)
                assert code(res) == "revision_conflict"
                assert raw_row(db_engine, p["id"]) == row_before
                assert user.client.get(url).content == body_before


# Feature: ai-music-co-producer, Property 20: Optimistic concurrency
def test_property_20_concurrent_saves_at_one_revision_have_exactly_one_winner(api_app, db_engine):
    """Several clients save at the same revision at once: one wins, the rest get 409.

    **Validates: Requirements 12.18, 20.12**
    """
    writers = 6
    with owners(api_app, db_engine) as (user,):
        p = create(user, "Race")
        url = f"{BASE}/{p['id']}"
        stored = 1
        for round_no in range(4):
            start = threading.Barrier(writers, timeout=10)

            def save(i: int, expected: int = stored, round_no: int = round_no):
                start.wait()
                bpm = 41 + round_no * writers + i
                return user.client.put(url, json={"document": doc(bpm), "expectedRevision": expected})

            with ThreadPoolExecutor(writers) as pool:
                results = list(pool.map(save, range(writers)))

            winners = [r for r in results if r.status_code == 200]
            losers = [r for r in results if r.status_code != 200]
            assert len(winners) == 1, [r.status_code for r in results]
            assert all(r.status_code == 409 and code(r) == "revision_conflict" for r in losers)
            stored += 1
            assert winners[0].json()["revision"] == stored
            assert user.client.get(url).json() == winners[0].json()  # the winner's save is stored


# --- Property 22: Duplicate copies content with a unique name -----------------------------

# Letters whose lower/upper case differ between Python and some C libraries, plus plain ones.
TRICKY = "ΑΣσςİıßẞKÅåÉé"
name_chars = st.one_of(
    st.sampled_from("abcABC xyz()0123"),
    st.sampled_from(TRICKY),
    st.characters(blacklist_categories=("Cs", "Cc")),
)
names = st.text(name_chars, min_size=1, max_size=100)
base_names = st.one_of(
    names,
    st.text(st.sampled_from("abAB"), min_size=90, max_size=100),
    names.map(lambda s: s[:93] + " (copy)"),
)
SUFFIXES = ("", " (copy)", " (copy 2)", " (copy 3)")
TRANSFORMS = ("same", "upper", "lower", "swapcase", "db_lower", "db_upper")


@st.composite
def small_documents(draw):
    tracks = []
    for i in range(draw(st.integers(1, 3))):
        ttype = draw(st.sampled_from(TYPES))
        track = {
            "id": f"t{i}",
            "name": f"Track {i}",
            "type": ttype,
            "voicePreset": "kit" if ttype == "drums" else "pad",
            "mixer": {
                "volume": draw(st.floats(0, 1, allow_nan=False, allow_infinity=False)),
                "mute": draw(st.booleans()),
                "solo": draw(st.booleans()),
            },
            "notes": [],
        }
        if ttype == "drums":
            steps = draw(st.sampled_from([16, 32]))
            track["drumPattern"] = {
                "stepCount": steps,
                "steps": {
                    lane: draw(st.lists(st.booleans(), min_size=steps, max_size=steps)) for lane in LANES
                },
            }
        else:
            for j in range(draw(st.integers(0, 4))):
                track["notes"].append(
                    {
                        "id": f"n{i}_{j}",
                        "pitch": draw(st.integers(0, 127)),
                        "startTick": draw(st.integers(0, 480 * 16)),
                        "durationTick": draw(st.integers(1, 1920)),
                        "velocity": draw(st.integers(1, 127)),
                    }
                )
        tracks.append(track)
    return {
        "schemaVersion": 1,
        "settings": {
            "bpm": draw(st.integers(40, 240)),
            "key": draw(st.integers(0, 11)),
            "scale": draw(st.sampled_from(["major", "natural_minor"])),
            "loop": {"bars": draw(st.integers(1, 8)), "enabled": draw(st.booleans())},
        },
        "tracks": tracks,
    }


def fitted(base: str, suffix: str) -> str:
    """Same truncation the duplicate naming uses, so long names can collide too."""
    return base[: 100 - len(suffix)] + suffix


def transform(engine: Engine, name: str, how: str) -> str:
    if how == "same":
        return name
    if how in ("upper", "lower", "swapcase"):
        return getattr(name, how)()
    fn = {"db_lower": "lower", "db_upper": "upper"}[how]
    with engine.connect() as conn:
        return conn.execute(text(f"SELECT {fn}(:s)"), {"s": name}).scalar_one()


# Feature: ai-music-co-producer, Property 22: Duplicate copies content with a unique name
@DB_SETTINGS
@given(
    document=small_documents(),
    base=base_names,
    lookalikes=st.lists(st.tuples(st.sampled_from(SUFFIXES), st.sampled_from(TRANSFORMS)), max_size=5),
    unrelated=st.lists(names, max_size=2),
    picks=st.lists(st.integers(0, 20), min_size=1, max_size=5),
)
def test_property_22_duplicate_copies_document_and_picks_an_unused_name(
    api_app, db_engine, document, base, lookalikes, unrelated, picks
):
    """**Validates: Requirements 12.7**"""
    with owners(api_app, db_engine) as (user,):
        res = user.client.post(BASE, json={"name": base, "document": document})
        assert res.status_code == 201, res.text
        ids = [res.json()["id"]]

        # Other projects whose names look like the copy names (any case, any length).
        others = [transform(db_engine, fitted(base, s), how) for s, how in lookalikes] + unrelated
        for name in others:
            r = user.client.post(BASE, json={"name": name, "document": doc()})
            if r.status_code == 201:
                ids.append(r.json()["id"])
            else:  # clashes with an existing name, or too long after changing case
                assert r.status_code in (409, 422), r.text
                assert code(r) in ("name_conflict", "validation_error")

        for pick in picks:
            source_id = ids[pick % len(ids)]
            source_before = raw_row(db_engine, source_id)
            names_before = owner_names(db_engine, user.id)

            res = user.client.post(f"{BASE}/{source_id}/duplicate")
            assert res.status_code == 201, (source_before["name"], names_before, res.text)
            copy = res.json()

            assert copy["id"] not in ids
            assert copy["revision"] == 1
            assert raw_row(db_engine, source_id) == source_before  # source untouched
            assert raw_row(db_engine, copy["id"])["document"] == source_before["document"]
            source_doc = user.client.get(f"{BASE}/{source_id}").json()["document"]
            assert copy["document"] == source_doc
            assert 1 <= len(copy["name"]) <= 100
            assert copy["name"] not in names_before
            with db_engine.connect() as conn:
                same_name = conn.execute(
                    text("SELECT count(*) FROM projects WHERE owner_id = :o AND lower(name) = lower(:n)"),
                    {"o": user.id, "n": copy["name"]},
                ).scalar_one()
            assert same_name == 1  # unique under the case-insensitive rule too
            ids.append(copy["id"])

        listed = user.client.get(BASE, params={"pageSize": 100}).json()
        assert listed["total"] == len(ids)


# --- Property 27: one error envelope ------------------------------------------------------

_NO_BODY = object()
_OWNER_TOKEN = object()
ENVELOPE_KEYS = {"code", "message", "requestId", "details", "retryAfterSeconds"}
CODE_RE = re.compile(r"[a-z][a-z_]*")
TAKEN_NAME = "Taken Name"


@dataclass
class Case:
    method: str
    route: str  # "{pid}" is replaced by the owner's project id
    status: int
    code: str
    field: str | None = None  # a field name the 422 details must include
    body: Any = _NO_BODY
    raw: bytes | None = None
    oversize: bool = False
    auth: Any = dc_field(default=_OWNER_TOKEN)
    params: dict | None = None
    note: str = ""


def rich_doc() -> dict:
    return {
        "schemaVersion": 1,
        "settings": {"bpm": 120, "key": 0, "scale": "major", "loop": {"bars": 4, "enabled": True}},
        "tracks": [
            {
                "id": "t1",
                "name": "Bass",
                "type": "bass",
                "voicePreset": "bass",
                "mixer": {"volume": 0.8, "mute": False, "solo": False},
                "notes": [{"id": "n1", "pitch": 36, "startTick": 0, "durationTick": 480, "velocity": 100}],
            },
            {
                "id": "t2",
                "name": "Drums",
                "type": "drums",
                "voicePreset": "kit",
                "mixer": {"volume": 1.0, "mute": False, "solo": False},
                "notes": [],
                "drumPattern": {"stepCount": 16, "steps": {lane: [False] * 16 for lane in LANES}},
            },
        ],
    }


ROUTES = {
    "create": ("post", "/projects"),
    "update": ("put", "/projects/{pid}"),
    "rename": ("patch", "/projects/{pid}"),
}
BODIES = {
    "create": lambda: {"name": "Fresh Song", "document": rich_doc()},
    "update": lambda: {"document": rich_doc(), "expectedRevision": 1},
    "rename": lambda: {"name": "Fresh Name", "expectedRevision": 1},
}
ID_ROUTES = {
    "get": ("get", "/projects/{id}"),
    "update": ("put", "/projects/{id}"),
    "rename": ("patch", "/projects/{id}"),
    "delete": ("delete", "/projects/{id}"),
    "duplicate": ("post", "/projects/{id}/duplicate"),
}
ID_BODIES = {"update": BODIES["update"], "rename": BODIES["rename"]}

DOC_REQUIRED = [
    ("schemaVersion",),
    ("settings",),
    ("settings", "bpm"),
    ("settings", "key"),
    ("settings", "scale"),
    ("settings", "loop"),
    ("settings", "loop", "bars"),
    ("settings", "loop", "enabled"),
    ("tracks",),
    ("tracks", 0, "id"),
    ("tracks", 0, "name"),
    ("tracks", 0, "type"),
    ("tracks", 0, "voicePreset"),
    ("tracks", 0, "mixer"),
    ("tracks", 0, "mixer", "volume"),
    ("tracks", 0, "mixer", "mute"),
    ("tracks", 0, "mixer", "solo"),
    ("tracks", 0, "notes", 0, "id"),
    ("tracks", 0, "notes", 0, "pitch"),
    ("tracks", 0, "notes", 0, "startTick"),
    ("tracks", 0, "notes", 0, "durationTick"),
    ("tracks", 0, "notes", 0, "velocity"),
    ("tracks", 1, "drumPattern", "stepCount"),
    ("tracks", 1, "drumPattern", "steps"),
]
REQUIRED = {
    "create": [("name",), ("document",)] + [("document", *p) for p in DOC_REQUIRED],
    "update": [("expectedRevision",), ("document",)] + [("document", *p) for p in DOC_REQUIRED],
    "rename": [("name",), ("expectedRevision",)],
}


def outside(lo: int | None, hi: int | None):
    parts = []
    if lo is not None:
        parts.append(st.integers(max_value=lo - 1))
    if hi is not None:
        parts.append(st.integers(min_value=hi + 1))
    return st.one_of(parts)


BAD_DOC_VALUES = {
    ("settings", "bpm"): outside(40, 240),
    ("settings", "key"): outside(0, 11),
    ("settings", "loop", "bars"): outside(1, 8),
    ("settings", "scale"): st.text(max_size=12).filter(lambda s: s not in ("major", "natural_minor")),
    ("tracks", 0, "type"): st.text(max_size=12).filter(lambda s: s not in TYPES),
    ("tracks", 0, "name"): st.just("") | st.text(min_size=51, max_size=60),
    ("tracks", 0, "mixer", "volume"): st.floats(1, exclude_min=True, allow_infinity=False)
    | st.floats(max_value=0, exclude_max=True, allow_infinity=False),
    ("tracks", 0, "notes", 0, "pitch"): outside(0, 127),
    ("tracks", 0, "notes", 0, "velocity"): outside(1, 127),
    ("tracks", 0, "notes", 0, "startTick"): outside(0, None),
    ("tracks", 0, "notes", 0, "durationTick"): outside(1, None),
    ("tracks", 1, "drumPattern", "stepCount"): st.integers().filter(lambda v: v not in (16, 32)),
}
BAD_NAMES = st.just("") | st.text(min_size=101, max_size=110)
DOC_OBJECTS = [
    (),
    ("settings",),
    ("settings", "loop"),
    ("tracks", 0),
    ("tracks", 0, "mixer"),
    ("tracks", 0, "notes", 0),
    ("tracks", 1, "drumPattern"),
]
OBJECT_PATHS = {
    "create": [()] + [("document", *p) for p in DOC_OBJECTS],
    "update": [()] + [("document", *p) for p in DOC_OBJECTS],
    "rename": [()],
}

json_values = st.recursive(
    st.none()
    | st.booleans()
    | st.integers()
    | st.floats(allow_nan=False, allow_infinity=False)
    | st.text(max_size=10),
    # Keys of at most 7 characters can never spell "document" or "expectedRevision", so a random
    # body can never be a valid request.
    lambda kids: st.lists(kids, max_size=4) | st.dictionaries(st.text(max_size=7), kids, max_size=4),
    max_leaves=10,
)


def dotted(path: tuple) -> str:
    return ".".join(str(p) for p in path)


def walk(obj: Any, path: tuple) -> Any:
    for p in path:
        obj = obj[p]
    return obj


def without(kind_path: tuple[str, tuple]) -> Case:
    kind, path = kind_path
    body = BODIES[kind]()
    del walk(body, path[:-1])[path[-1]]
    method, route = ROUTES[kind]
    return Case(method, route, 422, "validation_error", dotted(path), body=body, note=f"missing {dotted(path)}")


@st.composite
def out_of_range(draw) -> Case:
    if draw(st.booleans()):
        kind = draw(st.sampled_from(["create", "rename"]))
        path, value = ("name",), draw(BAD_NAMES)
    else:
        kind = draw(st.sampled_from(["create", "update"]))
        doc_path = draw(st.sampled_from(sorted(BAD_DOC_VALUES, key=dotted)))
        path, value = ("document", *doc_path), draw(BAD_DOC_VALUES[doc_path])
    body = BODIES[kind]()
    walk(body, path[:-1])[path[-1]] = value
    method, route = ROUTES[kind]
    return Case(method, route, 422, "validation_error", dotted(path), body=body, note=f"bad {dotted(path)}")


@st.composite
def extra_field(draw) -> Case:
    kind = draw(st.sampled_from(sorted(ROUTES)))
    path = draw(st.sampled_from(OBJECT_PATHS[kind]))
    key = "zz" + draw(st.text(string.ascii_lowercase, max_size=6))
    body = BODIES[kind]()
    walk(body, path)[key] = draw(json_values)
    method, route = ROUTES[kind]
    return Case(method, route, 422, "validation_error", dotted((*path, key)), body=body, note="extra")


@st.composite
def random_body(draw) -> Case:
    method, route = ROUTES[draw(st.sampled_from(sorted(ROUTES)))]
    return Case(method, route, 422, "validation_error", body=draw(json_values), note="random body")


@st.composite
def malformed_json(draw) -> Case:
    method, route = ROUTES[draw(st.sampled_from(sorted(ROUTES)))]
    junk = draw(st.text(string.ascii_letters + string.digits, max_size=10))
    return Case(method, route, 422, "validation_error", raw=b"{" + junk.encode(), note="bad json")


def _not_uuid(s: str) -> bool:
    try:
        UUID(s)
    except ValueError:
        return True
    return False


@st.composite
def bad_path_id(draw) -> Case:
    op = draw(st.sampled_from(sorted(ID_ROUTES)))
    bad = draw(st.text(string.ascii_letters + string.digits + "-_", min_size=1, max_size=40).filter(_not_uuid))
    method, route = ID_ROUTES[op]
    body = ID_BODIES[op]() if op in ID_BODIES else _NO_BODY
    return Case(method, route.format(id=bad), 422, "validation_error", "project_id", body=body)


@st.composite
def bad_page(draw) -> Case:
    param = draw(st.sampled_from(["page", "pageSize"]))
    too_big = st.integers(min_value=1_000_001) if param == "page" else st.integers(min_value=101)
    value = draw(st.integers(max_value=0) | too_big | st.text(string.ascii_letters, min_size=1, max_size=5))
    return Case("get", "/projects", 422, "validation_error", param, params={param: str(value)})


BAD_TOKENS = st.one_of(
    st.none(),
    st.sampled_from(
        [
            "",
            "Bearer",
            "Bearer ",
            "Basic dXNlcjpwYXNz",
            "Bearer test:not-a-uuid",
            "bearer  test:x",
            f"Bearer test:{uuid4()}:aud=someone-else",
            f"Bearer test:{uuid4()}:exp=1",
            f"Token test:{uuid4()}",
        ]
    ),
    st.text(string.ascii_letters + string.digits + ":-._", min_size=1, max_size=30)
    .filter(lambda t: not t.startswith("test:"))
    .map(lambda t: f"Bearer {t}"),
)
ALL_ROUTES = [ROUTES["create"], ("get", "/projects")] + [
    (m, r.format(id="{pid}")) for m, r in ID_ROUTES.values()
]


@st.composite
def unauthenticated(draw) -> Case:
    method, route = draw(st.sampled_from(ALL_ROUTES))
    body = _NO_BODY
    if method == "post" and route == "/projects":
        body = BODIES["create"]()
    elif method in ("put", "patch"):
        body = BODIES["update" if method == "put" else "rename"]()
    return Case(method, route, 401, "unauthorized", body=body, auth=draw(BAD_TOKENS))


@st.composite
def unknown_project(draw) -> Case:
    op = draw(st.sampled_from(sorted(ID_ROUTES)))
    method, route = ID_ROUTES[op]
    body = ID_BODIES[op]() if op in ID_BODIES else _NO_BODY
    return Case(method, route.format(id=draw(st.uuids())), 404, "not_found", body=body)


@st.composite
def stale_revision(draw) -> Case:
    kind = draw(st.sampled_from(["update", "rename"]))
    body = BODIES[kind]()
    body["expectedRevision"] = draw(st.integers().filter(lambda r: r != 1))
    method, route = ROUTES[kind]
    return Case(method, route, 409, "revision_conflict", body=body)


taken_name = st.sampled_from([TAKEN_NAME, TAKEN_NAME.lower(), TAKEN_NAME.upper(), TAKEN_NAME.swapcase()]).map(
    lambda n: Case("post", "/projects", 409, "name_conflict", body={"name": n, "document": rich_doc()})
)
wrong_method = st.sampled_from(
    [
        ("delete", "/projects"),
        ("put", "/projects"),
        ("patch", "/projects"),
        ("post", "/projects/{pid}"),
        ("get", "/projects/{pid}/duplicate"),
        ("delete", "/projects/{pid}/duplicate"),
    ]
).map(lambda mr: Case(mr[0], mr[1], 405, "method_not_allowed"))
too_large = st.sampled_from(sorted(ROUTES)).map(
    lambda kind: Case(*ROUTES[kind], 413, "payload_too_large", oversize=True)
)

failing_requests = st.one_of(
    st.sampled_from([(k, p) for k, paths in REQUIRED.items() for p in paths]).map(without),
    out_of_range(),
    extra_field(),
    random_body(),
    malformed_json(),
    bad_path_id(),
    bad_page(),
    unauthenticated(),
    unknown_project(),
    stale_revision(),
    taken_name,
    wrong_method,
    too_large,
)


def send(app, bare: TestClient, user: Owner, pid: str, case: Case):
    headers: dict[str, str] = {}
    if case.auth is _OWNER_TOKEN:
        headers["Authorization"] = f"Bearer test:{user.id}"
    elif case.auth is not None:
        headers["Authorization"] = case.auth
    content = None
    if case.oversize:
        content = b" " * (app.state.settings.max_body_bytes + 1)
    elif case.raw is not None:
        content = case.raw
    elif case.body is not _NO_BODY:
        content = json.dumps(case.body).encode()
    if content is not None:
        headers["Content-Type"] = "application/json"
    url = "/api/v1" + case.route.replace("{pid}", pid)
    return bare.request(case.method.upper(), url, content=content, headers=headers, params=case.params)


def assert_envelope(res, case: Case) -> None:
    assert res.status_code == case.status, (case, res.status_code, res.text)
    assert res.headers["content-type"].startswith("application/json")
    body = res.json()
    assert set(body) == {"error"}, body
    err = body["error"]
    assert {"code", "message", "requestId"} <= set(err) <= ENVELOPE_KEYS, err
    assert isinstance(err["code"], str) and CODE_RE.fullmatch(err["code"]), err
    assert err["code"] == case.code, (case, err)
    assert isinstance(err["message"], str) and err["message"].strip(), err
    assert err["requestId"] == res.headers["x-request-id"]
    if res.status_code == 422:
        details = err["details"]
        assert details, err
        # Every detail names its field. A JSON key that is itself "" is reported as "".
        assert all(isinstance(d["field"], str) for d in details), err
        assert all(isinstance(d["message"], str) and d["message"] for d in details), err
        if case.field is not None:
            assert case.field in [d["field"] for d in details], (case, details)


# Feature: ai-music-co-producer, Property 27: Errors use one envelope and pagination is consistent
@DB_SETTINGS
@given(cases=st.lists(failing_requests, min_size=1, max_size=3))
def test_property_27_every_failing_request_uses_the_error_envelope(api_app, db_engine, cases):
    """**Validates: Requirements 20.13, 20.14**"""
    with owners(api_app, db_engine) as (user,):
        pid = create(user, TAKEN_NAME)["id"]
        with TestClient(api_app, raise_server_exceptions=False) as bare:
            for case in cases:
                assert_envelope(send(api_app, bare, user, pid, case), case)


# --- Property 27: pagination ----------------------------------------------------------------


# Feature: ai-music-co-producer, Property 27: Errors use one envelope and pagination is consistent
@DB_SETTINGS
@given(
    # One entry per project: seconds added to a shared timestamp, so many projects tie.
    offsets=st.lists(st.integers(0, 2), max_size=30),
    foreign=st.integers(0, 3),
    page_size=st.none() | st.integers(1, 100),
    beyond=st.integers(1, 1_000_000),
)
def test_property_27_pages_split_the_owners_projects_without_overlap(
    api_app, db_engine, offsets, foreign, page_size, beyond
):
    """**Validates: Requirements 20.16**"""
    with owners(api_app, db_engine, 2) as (user, other):
        t0 = datetime(2024, 1, 1, tzinfo=UTC)
        document = doc()
        rows = [
            {
                "owner_id": user.id,
                "name": f"P{i}",
                "document": document,
                "schema_version": 1,
                "revision": 1,
                "created_at": t0,
                "updated_at": t0 + timedelta(seconds=o),
            }
            for i, o in enumerate(offsets)
        ] + [
            {"owner_id": other.id, "name": f"Q{i}", "document": document, "schema_version": 1}
            for i in range(foreign)
        ]
        with db_engine.begin() as conn:
            for chunk in ([r for r in rows if r["owner_id"] == user.id], rows[len(offsets) :]):
                if chunk:
                    conn.execute(insert(Project), chunk)
            mine = {
                str(i)
                for i in conn.execute(
                    text("SELECT id FROM projects WHERE owner_id = :o"), {"o": user.id}
                ).scalars()
            }

        n = len(offsets)
        size = page_size or 20
        size_param = {} if page_size is None else {"pageSize": page_size}
        last = max(1, math.ceil(n / size))
        seen: list[str] = []
        for page in range(1, last + 1):
            params = size_param if page == 1 else {**size_param, "page": page}
            res = user.client.get(BASE, params=params)
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["total"] == n
            assert body["page"] == page and body["pageSize"] == size
            assert len(body["items"]) <= size <= 100
            seen.extend(item["id"] for item in body["items"])

        assert len(seen) == len(set(seen)), "pages overlap"
        assert set(seen) == mine

        after = user.client.get(BASE, params={**size_param, "page": min(1_000_000, last + beyond)})
        assert after.status_code == 200, after.text
        assert after.json()["items"] == [] and after.json()["total"] == n
