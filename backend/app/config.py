"""Application settings. Read from environment variables only (no config files)."""

from functools import lru_cache
from typing import Annotated

from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    # env_file is intentionally not set: environment only (Req 17 secrets rule).
    model_config = SettingsConfigDict(extra="ignore")

    database_url: str | None = None
    # Comma-separated list in the env var, e.g. "http://localhost:5173,https://app.example.com".
    allowed_origins: Annotated[list[str], NoDecode] = []
    max_body_bytes: int = 2 * 1024 * 1024  # Req 20.18 default 2 MB
    db_connect_timeout_seconds: int = 3

    @field_validator("allowed_origins", mode="before")
    @classmethod
    def _split_origins(cls, v: object) -> object:
        if isinstance(v, str):
            return [o.strip() for o in v.split(",") if o.strip()]
        return v

    @field_validator("allowed_origins")
    @classmethod
    def _no_wildcard(cls, v: list[str]) -> list[str]:
        if "*" in v:
            raise ValueError("ALLOWED_ORIGINS must list explicit origins, not '*'")
        return v

    @field_validator("max_body_bytes")
    @classmethod
    def _positive(cls, v: int) -> int:
        if v <= 0:
            raise ValueError("MAX_BODY_BYTES must be positive")
        return v


@lru_cache
def get_settings() -> Settings:
    return Settings()
