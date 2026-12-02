"""HS256 fallback for legacy Supabase projects. Used only when JWT_VERIFY_MODE=hs256."""

import jwt

from app.auth.verifier import (
    EXPECTED_AUDIENCE,
    AuthUser,
    issuer_from_url,
    unauthorized,
    user_from_claims,
)


class SupabaseHS256Verifier:
    ALGORITHMS = ["HS256"]  # fixed, never taken from the token header

    def __init__(self, *, secret: str, supabase_url: str) -> None:
        if not secret:
            raise ValueError("SUPABASE_JWT_SECRET is required in hs256 mode")
        self._secret = secret
        self._issuer = issuer_from_url(supabase_url)

    def verify(self, token: str) -> AuthUser:
        try:
            claims = jwt.decode(
                token,
                self._secret,
                algorithms=self.ALGORITHMS,
                audience=EXPECTED_AUDIENCE,
                issuer=self._issuer,
                options={"require": ["exp", "iss", "aud", "sub"]},
            )
        except jwt.PyJWTError:
            raise unauthorized() from None
        return user_from_claims(claims)
