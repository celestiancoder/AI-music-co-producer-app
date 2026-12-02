"""Deterministic provider for tests. No network, no sleeping."""

from __future__ import annotations

from collections import deque
from typing import Callable, Iterable

from app.ai.providers.base import ProviderError, ProviderResult
from app.schemas.ai import FallbackCause, LlmInput, LlmOutput

# One scripted step: a canned output, a failure cause, or a ready-made ProviderError.
Step = LlmOutput | FallbackCause | ProviderError
ResponseFn = Callable[[LlmInput], Step]


class MockProvider:
    """Replays scripted responses.

    ``responses`` is either an iterable (a queue, consumed one per call; the last step repeats once
    the queue is down to one item) or a function ``(LlmInput) -> Step``. ``FallbackCause`` steps raise
    ``ProviderError``. A ``timeout`` cause raises immediately and never sleeps.
    """

    name = "mock"

    def __init__(
        self,
        responses: Iterable[Step] | ResponseFn | None = None,
        *,
        latency_ms: int = 5,
        model: str | None = "mock-model",
        input_tokens: int | None = None,
        output_tokens: int | None = None,
    ) -> None:
        self._fn: ResponseFn | None = responses if callable(responses) else None
        self._queue: deque[Step] = deque() if self._fn or responses is None else deque(responses)
        self.latency_ms = latency_ms
        self.model = model
        self.input_tokens = input_tokens
        self.output_tokens = output_tokens
        self.calls: list[tuple[LlmInput, float]] = []

    @property
    def call_count(self) -> int:
        return len(self.calls)

    def push(self, step: Step) -> None:
        self._queue.append(step)

    def _next(self, inp: LlmInput) -> Step:
        if self._fn is not None:
            return self._fn(inp)
        if not self._queue:
            raise ProviderError(FallbackCause.empty_candidates, "MockProvider has no scripted response")
        return self._queue.popleft() if len(self._queue) > 1 else self._queue[0]

    def generate(self, inp: LlmInput, *, timeout_s: float) -> ProviderResult:
        self.calls.append((inp, timeout_s))
        step = self._next(inp)
        if isinstance(step, ProviderError):
            raise step
        if isinstance(step, FallbackCause):
            raise ProviderError(step, f"mock {step.value}")
        return ProviderResult(
            output=step,
            provider=self.name,
            model=self.model,
            latency_ms=self.latency_ms,
            input_tokens=self.input_tokens,
            output_tokens=self.output_tokens,
        )
