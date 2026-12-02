"""Task 14.5. Property 24: Authentication accepts only valid tokens and trusts only `sub`.

**Validates: Requirements 21.8, 21.9, 21.10, 18.18**

Real locally generated ES256/RS256 keys, the real SupabaseJwksVerifier (injected fetcher, no
network) and the real `get_current_user`, exercised through `GET /api/v1/me`.
"""

import base64
import hashlib
import hmac
import json
import string
import time
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from fastapi.testclient import TestClient
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from app.auth.supabase_jwks import SupabaseJwksVerifier
from app.config import Settings
from app.deps import get_token_verifier
from app.main import create_app
from tests.test_token_verifiers import (
    EC_KEY,
    ISS,
    OTHER_EC_KEY,
    RSA_KEY,
    SUPABASE_URL,
    jwk_of,
    make_token,
)

PBT = settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])

KEYS = {"ES256": EC_KEY, "RS256": RSA_KEY}
JWKS = {"keys": [jwk_of(EC_KEY, "k1", "ES256"), jwk_of(RSA_KEY, "k2", "RS256")]}
KID = {"ES256": "k1", "RS256": "k2"}

token_chars = st.text(alphabet=string.ascii_letters + string.digits + "._-", min_size=1, max_size=200)
algs = st.sampled_from(["ES256", "RS256"])


def make_client(fetcher=None) -> TestClient:
    app = create_app(Settings())
    verifier = SupabaseJwksVerifier(
        supabase_url=SUPABASE_URL, fetcher=fetcher or (lambda: JWKS), refresh_cooldown_seconds=0
    )
    app.dependency_overrides[get_token_verifier] = lambda: verifier
    return TestClient(app, raise_server_exceptions=False)


CLIENT = make_client()


def signed(alg: str, **overrides) -> str:
    return make_token(KEYS[alg], alg, kid=KID[alg], **overrides)


def me(token: str | None, client: TestClient = CLIENT, **kwargs):
    headers = dict(kwargs.pop("headers", {}))
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    return client.request("GET", "/api/v1/me", headers=headers, **kwargs)


def assert_401(res) -> None:
    assert res.status_code == 401
    err = res.json()["error"]
    assert err["code"] == "unauthorized"
    assert err["requestId"] == res.headers["x-request-id"]


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


# ---------- valid tokens ----------


@PBT
@given(alg=algs, sub=st.uuids(), anon=st.booleans())
def test_property24_valid_token_returns_sub(alg, sub, anon):
    """Property 24: a valid ES256/RS256 token is accepted and the user id equals `sub`."""
    res = me(signed(alg, sub=str(sub), is_anonymous=anon))
    assert res.status_code == 200
    assert res.json() == {"userId": str(sub), "isAnonymous": anon}


@PBT
@given(
    alg=algs,
    sub=st.uuids(),
    other=st.uuids(),
    junk=st.text(alphabet=string.ascii_letters + string.digits, max_size=40),
)
def test_property24_user_id_in_body_query_headers_is_ignored(alg, sub, other, junk):
    """Property 24: sub wins over any user id carried in body, query or headers."""
    res = me(
        signed(alg, sub=str(sub)),
        params={"userId": str(other), "user_id": str(other), "owner_id": junk},
        headers={"X-User-Id": str(other), "X-Owner-Id": str(other), "X-Sub": junk or "x"},
        json={"userId": str(other), "user_id": str(other), "sub": str(other)},
    )
    assert res.status_code == 200
    assert res.json()["userId"] == str(sub)


# ---------- invalid tokens ----------


def test_property24_missing_authorization_is_401():
    """Property 24: no Authorization header gives 401 with the error envelope."""
    assert_401(me(None))


@PBT
@given(token=token_chars)
def test_property24_malformed_token_is_401(token):
    """Property 24: arbitrary non-JWT bearer strings give 401."""
    assert_401(me(token))


@PBT
@given(alg=algs, data=st.data())
def test_property24_tampered_token_is_401(alg, data):
    """Property 24: changing the payload or the signature of a valid token gives 401."""
    token = signed(alg)
    header, payload, signature = token.split(".")
    if data.draw(st.booleans()):
        claims = json.loads(unb64(payload))
        claims["sub"] = str(uuid4())
        tampered = ".".join([header, b64(json.dumps(claims).encode()), signature])
    else:
        raw = bytearray(unb64(signature))
        raw[data.draw(st.integers(0, len(raw) - 1))] ^= 1 << data.draw(st.integers(0, 7))
        tampered = ".".join([header, payload, b64(bytes(raw))])
    assert_401(me(tampered))


@PBT
@given(alg=algs)
def test_property24_signed_by_unknown_key_is_401(alg):
    """Property 24: a token signed by a key not in the JWKS gives 401."""
    assert_401(me(make_token(OTHER_EC_KEY, "ES256", kid=KID[alg])))


@PBT
@given(alg=algs, age=st.integers(min_value=3600, max_value=10**8))
def test_property24_expired_token_is_401(alg, age):
    """Property 24: an expired token gives 401."""
    assert_401(me(signed(alg, exp=int(time.time()) - age)))


@PBT
@given(alg=algs, aud=st.text(max_size=30).filter(lambda a: a != "authenticated"))
def test_property24_wrong_audience_is_401(alg, aud):
    """Property 24: any audience other than `authenticated` gives 401."""
    assert_401(me(signed(alg, aud=aud)))


@PBT
@given(alg=algs, iss=st.text(max_size=60).filter(lambda i: i != ISS))
def test_property24_wrong_issuer_is_401(alg, iss):
    """Property 24: any issuer other than the project's gives 401."""
    assert_401(me(signed(alg, iss=iss)))


def _claims() -> dict:
    return {"sub": str(uuid4()), "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 600}


def _forged_hs256_with_public_key(kid: str, public_key_bytes: bytes) -> str:
    """HS256 token whose HMAC secret is the public key (classic algorithm confusion attack).

    Built by hand because PyJWT refuses to encode with a PEM key as an HMAC secret.
    """
    header = b64(json.dumps({"alg": "HS256", "typ": "JWT", "kid": kid}).encode())
    payload = b64(json.dumps(_claims()).encode())
    mac = hmac.new(public_key_bytes, f"{header}.{payload}".encode(), hashlib.sha256).digest()
    return f"{header}.{payload}.{b64(mac)}"


@PBT
@given(alg=algs, kind=st.sampled_from(["none", "hs256_public_pem", "hs256_plain", "hs256_jwk_json"]))
def test_property24_wrong_algorithm_is_401(alg, kind):
    """Property 24: alg none and HS256 (including signed with the public key) give 401."""
    public = KEYS[alg].public_key()
    pem = public.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    if kind == "none":
        token = jwt.encode(_claims(), None, algorithm="none", headers={"kid": KID[alg]})
    elif kind == "hs256_public_pem":
        token = _forged_hs256_with_public_key(KID[alg], pem)
    elif kind == "hs256_jwk_json":
        token = _forged_hs256_with_public_key(KID[alg], json.dumps(JWKS["keys"][0]).encode())
    else:
        token = jwt.encode(_claims(), "x" * 32, algorithm="HS256", headers={"kid": KID[alg]})
    assert_401(me(token))


def test_property24_unsigned_token_with_empty_signature_is_401():
    """Property 24: a hand-built alg=none token with an empty signature gives 401."""
    header = b64(json.dumps({"alg": "none", "typ": "JWT", "kid": "k1"}).encode())
    payload = b64(json.dumps(_claims()).encode())
    assert_401(me(f"{header}.{payload}."))
    assert_401(me(f"{header}.{payload}"))


# ---------- JWKS unreachable ----------


def test_property24_unreachable_jwks_is_503_auth_unavailable():
    """Property 24: when the JWKS cannot be fetched, the API answers 503 auth_unavailable."""

    def down():
        raise OSError("jwks unreachable")

    res = me(signed("ES256"), client=make_client(down))
    assert res.status_code == 503
    err = res.json()["error"]
    assert err["code"] == "auth_unavailable"
    assert err["requestId"] == res.headers["x-request-id"]


# ---------- 401 then valid ----------


def test_property24_401_then_valid_token_succeeds_on_same_client():
    """Property 24: a rejected request does not poison the client; the next valid token works."""
    client = make_client()
    sub = uuid4()
    assert_401(me("garbage", client=client))
    assert_401(me(signed("ES256", exp=int(time.time()) - 7200), client=client))
    res = me(signed("RS256", sub=str(sub)), client=client)
    assert res.status_code == 200
    assert res.json()["userId"] == str(sub)


def test_property24_jwks_recovers_after_outage():
    """Property 24: 503 while the JWKS is down, then 200 once it is reachable again."""
    state = {"up": False}

    def fetch():
        if not state["up"]:
            raise OSError("down")
        return JWKS

    client = make_client(fetch)
    token = signed("ES256")
    assert me(token, client=client).status_code == 503
    state["up"] = True
    assert me(token, client=client).status_code == 200
