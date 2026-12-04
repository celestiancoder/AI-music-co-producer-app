"""Gemini provider (Req 10.2, 10.4, 10.5, 10.6, 17.2). Server-side only, through the ``google-genai`` SDK.

The model is asked for structured output: ``response_mime_type="application/json"`` plus
``response_json_schema`` (a lean mirror of the ``LlmOutput`` schema, limits in descriptions only, see
gemini_schema.py). The reply is still validated with Pydantic, because the model can ignore the schema. The
LLM never touches the database; the Suggestion_Validator checks its output later.

Prompt seam: the provider does not build prompts itself. A ``render`` callable turns an ``LlmInput`` into
a ``RenderedPrompt`` (system text, user text, generation params). The default just JSON-dumps the input;
task 33.3 passes a template-based renderer to ``create_provider``/``GeminiProvider``.

The API key is handed only to the SDK client (which sends it as a credential header). It is never put in
a log line, an exception message or a prompt.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Any, Callable

import httpx
from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from pydantic import ValidationError

from app.ai.providers.base import ProviderError, ProviderResult, validation_details
from app.ai.providers.gemini_schema import build_response_schema
from app.ai.providers.registry import ProviderConfigError
from app.schemas.ai import FallbackCause, LlmInput, LlmOutput

log = logging.getLogger(__name__)

DEFAULT_SYSTEM_INSTRUCTION = (
    "You are a music co-producer. Read the composition JSON and reply only with JSON that matches the "
    "response schema. Positions are 16th-step indices."
)

# One short pause and one retry when Google answers 503 UNAVAILABLE (busy). Only taken when enough of the
# time budget is left for a real second attempt.
UNAVAILABLE_RETRY_DELAY_S = 2.0
UNAVAILABLE_RETRY_MIN_BUDGET_S = 5.0
# Longest deadline we ask Google to enforce. The orchestrator budget may be larger; Google only gets this much.
# (No limit is documented, and the installed google-genai SDK sets none; 600 s is our own conservative cap.)
MAX_SERVER_DEADLINE_S = 600.0
# Deadline for the plain-mode retry after a 400.
PLAIN_DEADLINE_S = 120.0
# Longest piece of Google's error text we log or keep.
_ERROR_TEXT_MAX = 300
# A Google message sharing this many characters in a row with our prompt or input is treated as an echo.
_ECHO_CHUNK = 40
_warned_clamp = False

_BLOCK_FINISH_REASONS = {"SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "IMAGE_SAFETY"}


@dataclass(frozen=True)
class RenderedPrompt:
    """Already-rendered prompt text and generation parameters."""

    system: str
    user: str
    temperature: float | None = None
    top_p: float | None = None
    max_output_tokens: int | None = None


_THINKING_OFF = {"", "off", "default", "none"}
_THINKING_LEVELS = {"minimal": types.ThinkingLevel.MINIMAL, "low": types.ThinkingLevel.LOW,
                    "medium": types.ThinkingLevel.MEDIUM, "high": types.ThinkingLevel.HIGH}


def parse_thinking(value: str | None) -> types.ThinkingConfig | None:
    """GEMINI_THINKING -> ThinkingConfig. "off"/"default" send nothing (the model default applies).

    A level name (minimal, low, medium, high) sets ``thinking_level`` (Gemini 3 and newer).
    A whole number sets ``thinking_budget`` in tokens (Gemini 2.5; 0 turns thinking off).
    """
    v = (value or "").strip().lower()
    if v in _THINKING_OFF:
        return None
    if v in _THINKING_LEVELS:
        return types.ThinkingConfig(thinking_level=_THINKING_LEVELS[v])
    try:
        return types.ThinkingConfig(thinking_budget=int(v))
    except ValueError:
        raise ValueError(f"GEMINI_THINKING must be off, minimal, low, medium, high or a token number, got {v!r}") from None


PromptRenderer = Callable[[LlmInput], RenderedPrompt]


def _server_deadline(timeout_s: float) -> float:
    """The deadline sent to Google: the budget, capped at MAX_SERVER_DEADLINE_S (warns once when it caps)."""
    global _warned_clamp
    if timeout_s > MAX_SERVER_DEADLINE_S:
        if not _warned_clamp:
            _warned_clamp = True
            log.warning(
                "AI timeout %.0f s is above %.0f s; Google gets a %.0f s deadline (the app budget is unchanged)",
                timeout_s, MAX_SERVER_DEADLINE_S, MAX_SERVER_DEADLINE_S,
            )
        return MAX_SERVER_DEADLINE_S
    return timeout_s


def _pause(seconds: float) -> None:
    time.sleep(seconds)


def default_render(inp: LlmInput) -> RenderedPrompt:
    """Minimal renderer used until the template loader (task 33.3) is plugged in."""
    return RenderedPrompt(
        system=DEFAULT_SYSTEM_INSTRUCTION,
        user=inp.model_dump_json(by_alias=True),
        temperature=0.7,
        top_p=0.95,
        max_output_tokens=4096,
    )


class GeminiProvider:
    name = "gemini"

    def __init__(
        self,
        *,
        api_key: str,
        model: str,
        render: PromptRenderer | None = None,
        client: Any | None = None,
        thinking: str | None = "low",
    ) -> None:
        if not api_key or not model:
            raise ValueError("GeminiProvider needs an API key and a model name")
        self._api_key = api_key
        self.model = model
        self._render = render or default_render
        self._client = client  # injectable for tests; built lazily otherwise
        self._plain = False  # True once plain mode worked after a 400 (see _call_with_recovery)
        self._thinking = parse_thinking(thinking)

    def __repr__(self) -> str:  # never show the key
        return f"GeminiProvider(model={self.model!r})"

    def _get_client(self) -> Any:
        if self._client is None:
            self._client = genai.Client(api_key=self._api_key)
        return self._client

    def _scrub(self, text: str) -> str:
        return text.replace(self._api_key, "***") if self._api_key else text

    def build_config(
        self,
        prompt: RenderedPrompt,
        timeout_s: float,
        schema: dict[str, Any],
        *,
        with_thinking: bool = True,
    ) -> types.GenerateContentConfig:
        return types.GenerateContentConfig(
            system_instruction=prompt.system,
            response_mime_type="application/json",
            response_json_schema=schema,
            temperature=prompt.temperature,
            top_p=prompt.top_p,
            max_output_tokens=prompt.max_output_tokens,
            thinking_config=self._thinking if with_thinking else None,
            http_options=types.HttpOptions(timeout=max(1, int(_server_deadline(timeout_s) * 1000))),  # milliseconds
        )

    def generate(self, inp: LlmInput, *, timeout_s: float) -> ProviderResult:
        prompt = self._render(inp)
        started = time.monotonic()
        try:
            response = self._call_with_recovery(inp, prompt, timeout_s, started)
        except ProviderError:
            raise
        except Exception as exc:  # noqa: BLE001 - mapped to a machine-readable cause
            cause = self._map_exception(exc)
            safe = self._safe_error_text(exc, prompt, inp)
            log.warning(
                "Gemini call failed: cause=%s error=%s code=%s status=%s latency_ms=%d message=%s",
                cause.value, type(exc).__name__, getattr(exc, "code", None), getattr(exc, "status", None),
                int((time.monotonic() - started) * 1000), safe or None,
            )
            code = f"gemini_error: {getattr(exc, 'code', None)} {getattr(exc, 'status', None)}".strip()
            details = [code]
            if isinstance(exc, genai_errors.APIError) and self._is_api_key_error(exc):
                details.append("api_key_invalid")
            if safe:
                details.append(f"google: {safe}")
            raise ProviderError(cause, self._scrub(f"{type(exc).__name__} from Gemini"), details) from None
        latency_ms = int((time.monotonic() - started) * 1000)

        usage = getattr(response, "usage_metadata", None)
        text, finish = self._extract_text(response, prompt, usage, latency_ms)
        try:
            output = LlmOutput.model_validate_json(text)
        except ValidationError as exc:
            details = self._truncation_details(finish, prompt, usage) + validation_details(exc)
            truncated = finish == "MAX_TOKENS"
            message = (
                "Gemini reply was cut off at max_output_tokens" if truncated
                else "Gemini reply did not match the schema"
            )
            self._log_unusable(FallbackCause.schema_invalid, finish, usage, latency_ms, len(text), details)
            raise ProviderError(FallbackCause.schema_invalid, message, details) from None

        return ProviderResult(
            output=output,
            provider=self.name,
            model=self.model,
            latency_ms=latency_ms,
            input_tokens=getattr(usage, "prompt_token_count", None),
            output_tokens=getattr(usage, "candidates_token_count", None),
        )

    def _call_with_recovery(self, inp: LlmInput, prompt: RenderedPrompt, timeout_s: float, started: float) -> Any:
        """One generate call plus the known recoveries. All attempts share ONE time budget.

        - 400 INVALID_ARGUMENT (cause unknown: thinking setting, schema, ...): retry once in "plain mode"
          (same schema, no thinking config, short deadline). If that works, plain mode is kept for this
          provider instance. An invalid API key is not retried.
        - 503 UNAVAILABLE (the model is busy): wait a moment and retry once, if enough time is left.
        """
        plain = self._plain
        first_reason = ""
        unavailable_retried = False
        while True:
            remaining = max(1.0, timeout_s - (time.monotonic() - started))
            try:
                response = self._call(inp, prompt, remaining, plain=plain)
            except genai_errors.APIError as exc:
                if self._is_invalid_argument(exc) and not self._is_api_key_error(exc) and not plain:
                    first_reason = self._safe_error_text(exc, prompt, inp)
                    log.warning("Gemini 400 INVALID_ARGUMENT for %s; retrying once in plain mode: %s",
                                self.model, first_reason or "(reason hidden)")
                    plain = True
                elif (
                    getattr(exc, "code", None) == 503
                    and not unavailable_retried
                    and remaining - UNAVAILABLE_RETRY_DELAY_S >= UNAVAILABLE_RETRY_MIN_BUDGET_S
                ):
                    log.warning("Gemini 503 UNAVAILABLE for %s; retrying once in %.0f s", self.model, UNAVAILABLE_RETRY_DELAY_S)
                    unavailable_retried = True
                    _pause(UNAVAILABLE_RETRY_DELAY_S)
                else:
                    raise
            else:
                if plain and not self._plain:
                    self._plain = True
                    log.warning("Gemini plain mode worked for %s after a 400; using it from now on. First error: %s",
                                self.model, first_reason or "(reason hidden)")
                return response

    def _call(self, inp: LlmInput, prompt: RenderedPrompt, timeout_s: float, *, plain: bool) -> Any:
        """Plain mode sends the same schema, without the thinking config and with a shorter deadline."""
        deadline = min(timeout_s, PLAIN_DEADLINE_S) if plain else timeout_s
        config = self.build_config(prompt, deadline, build_response_schema(inp.constraints), with_thinking=not plain)
        return self._get_client().models.generate_content(model=self.model, contents=prompt.user, config=config)

    def _safe_error_text(self, exc: Exception, prompt: RenderedPrompt, inp: LlmInput | None = None) -> str:
        """Google's own error message, key removed and cut short. Empty if it seems to echo our prompt."""
        text = str(getattr(exc, "message", "") or "") if isinstance(exc, genai_errors.APIError) else ""
        text = " ".join(self._scrub(text).split())[:_ERROR_TEXT_MAX]
        haystack = f"{prompt.system}\n{prompt.user}"
        if inp is not None:
            haystack += "\n" + inp.model_dump_json(by_alias=True)
        n = _ECHO_CHUNK
        if any(text[i : i + n] in haystack for i in range(0, len(text) - n + 1)):
            return ""
        return text

    @staticmethod
    def _is_invalid_argument(exc: Exception) -> bool:
        status = str(getattr(exc, "status", "") or "").upper()
        return getattr(exc, "code", None) == 400 and status in ("", "INVALID_ARGUMENT")

    @staticmethod
    def _is_api_key_error(exc: Exception) -> bool:
        text = str(getattr(exc, "message", "") or exc).lower()
        return "api key" in text or "api_key_invalid" in text

    @staticmethod
    def _map_exception(exc: Exception) -> FallbackCause:
        if isinstance(exc, (httpx.TimeoutException, TimeoutError)):
            return FallbackCause.timeout
        if isinstance(exc, genai_errors.APIError):
            code = getattr(exc, "code", None)
            if code == 429:
                return FallbackCause.rate_limited
            status = str(getattr(exc, "status", "") or "").upper()
            if code in (408, 504) or status == "DEADLINE_EXCEEDED":
                return FallbackCause.timeout
            return FallbackCause.network_error
        # httpx transport errors, OSError, anything else from the SDK.
        return FallbackCause.network_error

    @staticmethod
    def _enum_name(value: Any) -> str:
        return str(getattr(value, "name", value) or "").split(".")[-1].upper()

    def _extract_text(
        self, response: Any, prompt: RenderedPrompt, usage: Any, latency_ms: int
    ) -> tuple[str, str]:
        """Reply text (thought parts removed) and the finish reason name, e.g. "STOP" or "MAX_TOKENS"."""
        feedback = getattr(response, "prompt_feedback", None)
        if feedback is not None and getattr(feedback, "block_reason", None):
            raise ProviderError(FallbackCause.safety_block, "Gemini blocked the prompt")
        candidates = getattr(response, "candidates", None)
        if not candidates:
            raise ProviderError(FallbackCause.empty_candidates, "Gemini returned no candidates")
        candidate = candidates[0]
        finish = self._enum_name(getattr(candidate, "finish_reason", None))
        if finish in _BLOCK_FINISH_REASONS:
            raise ProviderError(FallbackCause.safety_block, "Gemini blocked the reply")
        content = getattr(candidate, "content", None)
        parts = getattr(content, "parts", None) or []
        text = "".join(p.text for p in parts if getattr(p, "text", None) and not getattr(p, "thought", False))
        if not text.strip():
            # Thinking can use up the whole output limit before any answer text is written.
            details = self._truncation_details(finish, prompt, usage)
            self._log_unusable(FallbackCause.empty_candidates, finish, usage, latency_ms, 0, details)
            raise ProviderError(FallbackCause.empty_candidates, "Gemini returned an empty reply", details)
        return text, finish

    @staticmethod
    def _truncation_details(finish: str, prompt: RenderedPrompt, usage: Any) -> list[str]:
        """When the reply hit max_output_tokens, say so first, with the numbers that explain it."""
        if finish != "MAX_TOKENS":
            return []
        return [
            "finish_reason: MAX_TOKENS",
            "usage: output={} thinking={} limit={}".format(
                getattr(usage, "candidates_token_count", None),
                getattr(usage, "thoughts_token_count", None),
                prompt.max_output_tokens,
            ),
        ]

    def _log_unusable(
        self, cause: FallbackCause, finish: str, usage: Any, latency_ms: int, text_len: int, details: list[str]
    ) -> None:
        # Numbers and contract field locations only, never the reply text.
        log.warning(
            "Gemini reply unusable: cause=%s model=%s finish_reason=%s latency_ms=%d reply_chars=%d "
            "output_count=%s thinking_count=%s details=%s",
            cause.value, self.model, finish or None, latency_ms, text_len,
            getattr(usage, "candidates_token_count", None), getattr(usage, "thoughts_token_count", None),
            "; ".join(details) or None,
        )


def create_provider(settings: Any, render: PromptRenderer | None = None) -> GeminiProvider:
    """Factory used by the provider registry (`AI_PROVIDER=gemini`)."""
    api_key = getattr(settings, "gemini_api_key", None)
    model = getattr(settings, "gemini_model", None)
    if not api_key or not model:
        raise ProviderConfigError("AI provider 'gemini' needs GEMINI_API_KEY and GEMINI_MODEL")
    if render is None:
        from app.ai.prompts import PromptError, make_renderer  # lazy: prompts imports this module

        try:
            render = make_renderer(
                getattr(settings, "prompt_version", None) or "v1",
                getattr(settings, "prompts_dir", None),
            )
        except PromptError as exc:
            raise ProviderConfigError(f"AI provider 'gemini' could not load prompt templates: {exc}") from None
    try:
        return GeminiProvider(
            api_key=api_key, model=model, render=render, thinking=getattr(settings, "gemini_thinking", "low")
        )
    except ValueError as exc:
        raise ProviderConfigError(str(exc)) from None
