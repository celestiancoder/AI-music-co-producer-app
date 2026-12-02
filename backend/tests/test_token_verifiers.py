"""Unit tests for the token verifiers (task 14.2). Local keys only, no network.

Covers Req 21.8, 21.9, 21.10, 21.13, 21.14, 18.17. The full authentication
property tests are task 14.5.
"""

import json
import time
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec, rsa

from app.auth.mock import MockVerifier
from app.auth.supabase_hs256 import SupabaseHS256Verifier
from app.auth.supabase_jwks import SupabaseJwksVerifier
from app.errors import AppError

SUPABASE_URL = "https://abc.supabase.co"
ISS = f"{SUPABASE_URL}/auth/v1"
EC_KEY = ec.generate_private_key(ec.SECP256R1())
RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
OTHER_EC_KEY = ec.generate_private_key(ec.SECP256R1())


def jwk_of(private_key, kid: str, alg: str) -> dict:
    jwk = json.loads(jwt.algorithms.get_default_algorithms()[alg].to_jwk(private_key.public_key()))
    return {**jwk, "kid": kid, "alg": alg, "use": "sig"}


def make_token(key, alg="ES256", kid="k1", **overrides) -> str:
    claims = {
        "sub": str(uuid4()),
        "aud": "authenticated",
        "iss": ISS,
        "exp": int(time.time()) + 600,
        **overrides,
    }
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, key, algorithm=alg, headers={"kid": kid})


def verifier(keys_by_call, **kw) -> SupabaseJwksVerifier:
    """keys_by_call: list of JWKS docs (or Exceptions) returned per fetch."""
    calls = iter(keys_by_call)
    state = {"n": 0}

    def fetch():
        state["n"] += 1
        item = next(calls)
        if isinstance(item, Exception):
            raise item
        return item

    v = SupabaseJwksVerifier(
        supabase_url=SUPABASE_URL, fetcher=fetch, refresh_cooldown_seconds=0, **kw
    )
    v.fetch_count = state  # type: ignore[attr-defined]
    return v


def code_of(exc: pytest.ExceptionInfo[AppError]) -> tuple[int, str]:
    return exc.value.status_code, exc.value.code


# ---------- JWKS verifier ----------


@pytest.mark.parametrize("alg,key", [("ES256", EC_KEY), ("RS256", RSA_KEY)])
def test_valid_token_accepted(alg, key):
    v = verifier([{"keys": [jwk_of(key, "k1", alg)]}])
    sub = str(uuid4())
    user = v.verify(make_token(key, alg, sub=sub))
    assert str(user.id) == sub and user.is_anonymous is False


def test_is_anonymous_claim_read_from_token():
    v = verifier([{"keys": [jwk_of(EC_KEY, "k1", "ES256")]}])
    assert v.verify(make_token(EC_KEY, is_anonymous=True)).is_anonymous is True


@pytest.mark.parametrize(
    "overrides",
    [
        {"exp": int(time.time()) - 10},
        {"aud": "anon"},
        {"iss": "https://evil.example/auth/v1"},
        {"sub": "not-a-uuid"},
        {"sub": None},
        {"exp": None},
    ],
)
def test_bad_claims_rejected_with_401(overrides):
    v = verifier([{"keys": [jwk_of(EC_KEY, "k1", "ES256")]}])
    with pytest.raises(AppError) as exc:
        v.verify(make_token(EC_KEY, **overrides))
    assert code_of(exc) == (401, "unauthorized")


def test_wrong_signature_and_garbage_rejected():
    v = verifier([{"keys": [jwk_of(EC_KEY, "k1", "ES256")]}])
    for token in (make_token(OTHER_EC_KEY), "not.a.jwt", ""):
        with pytest.raises(AppError) as exc:
            v.verify(token)
        assert code_of(exc) == (401, "unauthorized")


def test_alg_none_and_hs256_rejected():
    v = verifier([{"keys": [jwk_of(EC_KEY, "k1", "ES256")]}])
    claims = {"sub": str(uuid4()), "aud": "authenticated", "iss": ISS, "exp": int(time.time()) + 60}
    none_token = jwt.encode(claims, None, algorithm="none", headers={"kid": "k1"})
    hs_token = jwt.encode(claims, "x" * 32, algorithm="HS256", headers={"kid": "k1"})
    for token in (none_token, hs_token):
        with pytest.raises(AppError) as exc:
            v.verify(token)
        assert code_of(exc) == (401, "unauthorized")


def test_unknown_kid_triggers_refresh():
    first = {"keys": [jwk_of(EC_KEY, "k1", "ES256")]}
    rotated = {"keys": [jwk_of(EC_KEY, "k1", "ES256"), jwk_of(RSA_KEY, "k2", "RS256")]}
    v = verifier([first, rotated])
    v.verify(make_token(EC_KEY, kid="k1"))
    assert v.fetch_count["n"] == 1  # type: ignore[attr-defined]
    v.verify(make_token(RSA_KEY, "RS256", kid="k2"))
    assert v.fetch_count["n"] == 2  # type: ignore[attr-defined]


def test_unreachable_jwks_without_cache_is_503():
    v = verifier([OSError("down")])
    with pytest.raises(AppError) as exc:
        v.verify(make_token(EC_KEY))
    assert code_of(exc) == (503, "auth_unavailable")


def test_empty_key_set_is_never_cached():
    v = verifier([{"keys": []}, {"keys": [jwk_of(EC_KEY, "k1", "ES256")]}])
    with pytest.raises(AppError) as exc:
        v.verify(make_token(EC_KEY))
    assert code_of(exc) == (503, "auth_unavailable")
    assert v.verify(make_token(EC_KEY)).id  # second fetch succeeds


def test_cached_key_still_works_when_jwks_goes_down():
    v = verifier([{"keys": [jwk_of(EC_KEY, "k1", "ES256")]}, OSError("down")])
    v.verify(make_token(EC_KEY))
    v.verify(make_token(EC_KEY))  # cached, no fetch
    with pytest.raises(AppError) as exc:
        v.verify(make_token(RSA_KEY, "RS256", kid="unknown"))
    assert code_of(exc) == (401, "unauthorized")


def test_jwks_verifier_requires_url_without_fetcher():
    with pytest.raises(ValueError):
        SupabaseJwksVerifier(supabase_url=SUPABASE_URL)


# ---------- HS256 verifier ----------

SECRET = "s" * 40


def hs_token(secret=SECRET, **overrides) -> str:
    claims = {
        "sub": str(uuid4()),
        "aud": "authenticated",
        "iss": ISS,
        "exp": int(time.time()) + 600,
        **overrides,
    }
    return jwt.encode(claims, secret, algorithm="HS256")


def test_hs256_accepts_valid_and_rejects_bad():
    v = SupabaseHS256Verifier(secret=SECRET, supabase_url=SUPABASE_URL)
    assert v.verify(hs_token(is_anonymous=True)).is_anonymous is True
    for token in (
        hs_token(secret="t" * 40),
        hs_token(exp=int(time.time()) - 5),
        hs_token(aud="anon"),
        hs_token(iss="https://evil.example/auth/v1"),
        hs_token(sub="nope"),
        make_token(EC_KEY),
    ):
        with pytest.raises(AppError) as exc:
            v.verify(token)
        assert code_of(exc) == (401, "unauthorized")


def test_hs256_requires_secret():
    with pytest.raises(ValueError):
        SupabaseHS256Verifier(secret="", supabase_url=SUPABASE_URL)


# ---------- MockVerifier ----------


def test_mock_defaults_and_token_overrides():
    uid = uuid4()
    m = MockVerifier(user_id=uid, is_anonymous=True)
    other = uuid4()
    assert m.verify(f"test:{other}").id == other
    assert m.verify(f"test:{other}").is_anonymous is True
    assert m.verify(f"test:{other}:anon=false").is_anonymous is False


def test_mock_rejections():
    now = 1000.0
    m = MockVerifier(now=lambda: now)
    uid = uuid4()
    for token in (
        "garbage",
        "test:not-a-uuid",
        f"test:{uid}:exp=999",
        f"test:{uid}:aud=anon",
        f"test:{uid}:bogus=1",
    ):
        with pytest.raises(AppError) as exc:
            m.verify(token)
        assert code_of(exc) == (401, "unauthorized")
    assert m.verify(f"test:{uid}:exp=2000").id == uid
    with pytest.raises(AppError):
        MockVerifier(expires_at=1.0, now=lambda: now).verify(f"test:{uid}")
    with pytest.raises(AppError):
        MockVerifier(audience="anon").verify(f"test:{uid}")
