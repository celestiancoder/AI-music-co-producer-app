"""Provider interface (design.md: AiProvider). Providers know nothing about HTTP or the database."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from pydantic import ValidationError

from app.schemas.ai import FallbackCause, LlmInput, LlmOutput


MAX_DETAILS = 10
_MAX_DETAIL_CHARS = 80


class ProviderError(Exception):
    """Raised by a provider for every machine-readable failure (Req 10.8).

    ``details`` is an optional short list of diagnostic codes for the AI_Request_Log, for example
    ``"finish_reason: MAX_TOKENS"`` or ``"suggestions.0.title: string_type"``. It never holds reply text,
    prompt text or user data.
    """

    def __init__(self, cause: FallbackCause, message: str = "", details: list[str] | None = None) -> None:
        self.cause = cause
        self.message = message or cause.value
        self.details = list(details or [])
        super().__init__(f"{cause.value}: {self.message}")


def validation_details(exc: ValidationError) -> list[str]:
    """Compact ``location: error_type`` strings for a Pydantic error, without the input values.

    Locations are field names and list indices from the contract (an unknown key the model invented
    also shows up as its name). At most ``MAX_DETAILS`` entries, each cut to a short length.
    """
    out: list[str] = []
    errors = exc.errors(include_url=False, include_input=False, include_context=False)
    for err in errors[:MAX_DETAILS]:
        loc = ".".join(str(part) for part in err.get("loc", ())) or "(root)"
        out.append(f"{loc}: {err.get('type', 'unknown')}"[:_MAX_DETAIL_CHARS])
    if len(errors) > MAX_DETAILS:
        out.append(f"... {len(errors) - MAX_DETAILS} more")
    return out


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
