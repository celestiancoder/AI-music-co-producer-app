"""Default verifier: public-key (JWKS) verification of Supabase access tokens."""

import json
import threading
import time
import urllib.request
from collections.abc import Callable
from typing import Any

import jwt

from app.auth.verifier import (
    EXPECTED_AUDIENCE,
    AuthUser,
    auth_unavailable,
    issuer_from_url,
    unauthorized,
    user_from_claims,
)

# A callable returning the parsed JWKS document. Tests inject one (no network).
JwksFetcher = Callable[[], dict[str, Any]]


def http_jwks_fetcher(url: str, timeout: float = 3.0) -> JwksFetcher:
    def fetch() -> dict[str, Any]:
        if not url.lower().startswith("https://") and not url.lower().startswith("http://localhost"):
            raise ValueError("JWKS URL must be https")
        with urllib.request.urlopen(url, timeout=timeout) as resp:  # noqa: S310
            return json.load(resp)

    return fetch


class SupabaseJwksVerifier:
    ALGORITHMS = ["ES256", "RS256"]  # fixed, never taken from the token header

    def __init__(
        self,
        *,
        jwks_url: str | None = None,
        supabase_url: str,
        fetcher: JwksFetcher | None = None,
        refresh_cooldown_seconds: float = 10.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if fetcher is None:
            if not jwks_url:
                raise ValueError("SUPABASE_JWKS_URL is required in jwks mode")
            fetcher = http_jwks_fetcher(jwks_url)
        self._fetch = fetcher
        self._issuer = issuer_from_url(supabase_url)
        self._cooldown = refresh_cooldown_seconds
        self._clock = clock
        self._keys: dict[str, Any] = {}  # kid -> public key
        self._last_refresh: float | None = None
        self._lock = threading.Lock()

    def _refresh(self) -> None:
        """Fetch the key set. Raises on network or parse failure. Never stores an empty set."""
        self._last_refresh = self._clock()
        doc = self._fetch()
        keys: dict[str, Any] = {}
        for jwk in doc.get("keys", []):
            kid = jwk.get("kid")
            if not kid or jwk.get("alg", None) not in (None, *self.ALGORITHMS):
                continue
            try:
                keys[kid] = jwt.PyJWK(jwk).key
            except jwt.PyJWTError:
                continue
        if keys:
            self._keys = keys

    def _key_for(self, kid: str) -> Any:
        with self._lock:
            key = self._keys.get(kid)
            if key is not None:
                return key
            cooling = (
                self._last_refresh is not None
                and self._clock() - self._last_refresh < self._cooldown
            )
            if not cooling:
                try:
                    self._refresh()
                except Exception:
                    if not self._keys:
                        raise auth_unavailable() from None
                    # Cached keys exist but this kid is unknown: treat as a bad token.
            elif not self._keys:
                raise auth_unavailable()
            key = self._keys.get(kid)
        if key is None:
            if not self._keys:
                raise auth_unavailable()
            raise unauthorized()
        return key

    def verify(self, token: str) -> AuthUser:
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError:
            raise unauthorized() from None
        kid = header.get("kid")
        if header.get("alg") not in self.ALGORITHMS or not isinstance(kid, str):
            raise unauthorized()
        key = self._key_for(kid)
        try:
            claims = jwt.decode(
                token,
                key,
                algorithms=self.ALGORITHMS,
                audience=EXPECTED_AUDIENCE,
                issuer=self._issuer,
                options={"require": ["exp", "iss", "aud", "sub"]},
            )
        except (jwt.PyJWTError, TypeError, ValueError):
            # TypeError/ValueError: the token's alg does not fit the key type of its kid
            # (for example ES256 header with an RSA key). That is a bad token, not a 500.
            raise unauthorized() from None
        return user_from_claims(claims)
