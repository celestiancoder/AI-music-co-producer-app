"""Provider interface (design.md: AiProvider). Providers know nothing about HTTP or the database."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from app.schemas.ai import FallbackCause, LlmInput, LlmOutput


class ProviderError(Exception):
    """Raised by a provider for every machine-readable failure (Req 10.8)."""

    def __init__(self, cause: FallbackCause, message: str = "") -> None:
        self.cause = cause
        self.message = message or cause.value
        super().__init__(f"{cause.value}: {self.message}")


@dataclass(frozen=True)
class ProviderResult:
    output: LlmOutput
    provider: str
    model: str | None = None
    latency_ms: int = 0
    input_tokens: int | None = None
    output_tokens: int | None = None


@runtime_checkable
class AiProvider(Protocol):
    name: str  # "gemini" | "rule_based" | "mock"

    def generate(self, inp: LlmInput, *, timeout_s: float) -> ProviderResult:
        """Return the model output or raise ProviderError(cause)."""
        ...
