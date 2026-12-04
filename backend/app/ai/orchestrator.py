"""AI_Orchestrator: the only caller of AI providers (design.md "Orchestrator pipeline").

Pipeline for `recommend` and `refine`:

1. quota check (429 rate_limited), then one request per project at a time (429 request_in_progress)
2. decision memory summary (a pluggable `MemorySource`, see app/ai/memory.py in task 31.1)
3. response cache lookup (skipped with bypassCache). A hit calls no provider.
4. build LlmInput and call the primary provider
5. validate every suggestion with the Suggestion_Validator. This also enforces memory rules in code:
   suggestions whose features the user rejected twice are dropped unless the refinement text asks
   for that feature.
6. nothing valid: retry the SAME provider once (within 5 s), then fall back to the Rule_Based_Provider.
   Provider errors fall back with their machine-readable cause. Network errors, rate limits,
   timeouts and safety blocks skip the retry because a retry would only waste the time budget.
7. truncate to 3, convert steps to ticks, assign server ids, attach notices
8. write one AI_Request_Log row, then cache the response

Nothing from a provider reaches the client unless the validator accepted it. Logs never contain
API keys, tokens, or project contents.
"""

from __future__ import annotations

import datetime as dt
import logging
import time
import uuid
from collections.abc import Callable
from contextlib import ExitStack
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.ai import inflight
from app.ai.cache import ResponseCache, build_cache_key
from app.ai.mapping import (
    draft_to_llm_note,
    llm_drums_to_pattern,
    llm_notes_to_drafts,
    new_suggestion_id,
)
from app.ai.providers.base import AiProvider, ProviderError, ProviderResult, validation_details
from app.ai import memory_rules
from app.ai.providers.rule_based import layer_from_instruction, suggestion_feature_keys
from app.ai.quota import check_quota
from app.ai.validator import validate_suggestions
from app.auth.verifier import AuthUser
from app.config import Settings
from app.db.repos import ai_cache, ai_logs
from app.errors import AppError
from app.schemas.ai import (
    LAYERS,
    AiNotice,
    AiRecommendRequest,
    AiRecommendResponse,
    AiRefineRequest,
    CompositionSnapshot,
    Constraints,
    DecisionMemorySummary,
    DrumsPattern,
    FallbackCause,
    Layer,
    LlmDrumSteps,
    LlmInput,
    LlmSuggestion,
    MemoryForLlm,
    NotesPattern,
    Refinement,
    Suggestion,
)

logger = logging.getLogger("app.ai.orchestrator")

MAX_SUGGESTIONS = 3
# A retry is only worth taking when the first call finished this fast (Req 22.5; design.md assumed a 30 s budget, now AI_TIMEOUT_SECONDS).
RETRY_WINDOW_SECONDS = 5.0
# Causes where a second call to the same provider would not help.
NO_RETRY_CAUSES = frozenset(
    {FallbackCause.network_error, FallbackCause.rate_limited, FallbackCause.timeout, FallbackCause.safety_block}
)
RULE_BASED = "rule_based"

FALLBACK_MESSAGE = "The AI helper was not available, so these ideas come from the built-in rule-based helper."
DISCARDED_MESSAGE = "Some AI ideas did not pass our checks and were left out."
CACHE_HIT_MESSAGE = "These ideas were reused from a recent identical request."
MEMORY_EXHAUSTED_MESSAGE = (
    "Your past rejections rule out every option I can offer for this layer. "
    "Clear decision memory or pick another layer."
)


class MemorySource(Protocol):
    """Builds the decision memory summary for one project. Task 31.1 provides the real one."""

    def __call__(self, session: Session, owner_id: uuid.UUID, project_id: uuid.UUID) -> DecisionMemorySummary: ...


def empty_memory_source(session: Session, owner_id: uuid.UUID, project_id: uuid.UUID) -> DecisionMemorySummary:
    """Default until app/ai/memory.py exists: no history and nothing blocked."""
    return DecisionMemorySummary(counts_by_layer={}, feature_stats={}, blocked_features={}, recent=[])


@dataclass(frozen=True)
class _MemoryContext:
    """Inputs of memory_rules.enforce that stay the same for the whole request."""

    memory: DecisionMemorySummary
    refinement_text: str | None


@dataclass
class _Run:
    """What happened while generating, used to build the response and the log row."""

    valid: list[LlmSuggestion] = field(default_factory=list)
    target_layer: Layer | None = None
    provider_name: str = ""
    model: str | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    fallback_cause: FallbackCause | None = None
    memory_exhausted: bool = False
    discarded: int = 0
    primary_called: bool = False
    rejections: list[dict[str, Any]] = field(default_factory=list)

    def add_tokens(self, result: ProviderResult) -> None:
        if result.input_tokens is not None:
            self.input_tokens = (self.input_tokens or 0) + result.input_tokens
        if result.output_tokens is not None:
            self.output_tokens = (self.output_tokens or 0) + result.output_tokens


class AiOrchestrator:
    def __init__(
        self,
        session: Session,
        settings: Settings,
        primary: AiProvider,
        fallback: AiProvider,
        *,
        memory_source: MemorySource = empty_memory_source,
        clock: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC),
        id_factory: Callable[[], uuid.UUID] = uuid.uuid4,
        timer: Callable[[], float] = time.monotonic,
    ) -> None:
        self._session = session
        self._settings = settings
        self._primary = primary
        self._fallback = fallback
        self._memory_source = memory_source
        self._clock = clock
        self._id_factory = id_factory
        self._timer = timer
        self._cache = ResponseCache(session, settings.ai_cache_ttl_seconds)

    # ------------------------------------------------------------------ public API

    def recommend(self, user: AuthUser, project_id: uuid.UUID, request: AiRecommendRequest) -> AiRecommendResponse:
        return self._run(
            user, project_id, kind="recommend", snapshot=request.snapshot, forced_layer=None,
            refinement=None, bypass_cache=request.bypass_cache,
        )

    def refine(self, user: AuthUser, project_id: uuid.UUID, request: AiRefineRequest) -> AiRecommendResponse:
        base = request.base_suggestion
        refinement = Refinement(instruction=request.instruction, base_suggestion=_to_llm_suggestion(base))
        # The base layer stays unless the instruction names another layer.
        forced = layer_from_instruction(request.instruction, base.layer)
        return self._run(
            user, project_id, kind="refine", snapshot=request.snapshot, forced_layer=forced,  # type: ignore[arg-type]
            refinement=refinement, bypass_cache=False,
        )

    # ------------------------------------------------------------------ pipeline

    def _run(
        self,
        user: AuthUser,
        project_id: uuid.UUID,
        *,
        kind: Literal["recommend", "refine"],
        snapshot: CompositionSnapshot,
        forced_layer: Layer | None,
        refinement: Refinement | None,
        bypass_cache: bool,
    ) -> AiRecommendResponse:
        now = self._clock()
        try:
            check_quota(self._session, user, self._settings, now)
        except AppError as exc:
            self._log_rejection(user, project_id, kind, "rate_limited", now)
            raise exc

        with ExitStack() as stack:
            try:
                stack.enter_context(inflight.guard(user.id, project_id))
            except AppError:
                self._log_rejection(user, project_id, kind, "request_in_progress", now)
                raise
            return self._pipeline(user, project_id, kind, snapshot, forced_layer, refinement, bypass_cache, now)

    def _pipeline(
        self,
        user: AuthUser,
        project_id: uuid.UUID,
        kind: Literal["recommend", "refine"],
        snapshot: CompositionSnapshot,
        forced_layer: Layer | None,
        refinement: Refinement | None,
        bypass_cache: bool,
        now: dt.datetime,
    ) -> AiRecommendResponse:
        started = self._timer()
        memory = self._memory_source(self._session, user.id, project_id)
        inp = self._build_input(kind, snapshot, memory, forced_layer, refinement)
        key = self._cache_key(kind, inp, memory)

        if not bypass_cache:
            cached = self._cache.get(key, now)
            if cached is not None:
                request_id = self._write_log(
                    user, project_id, kind, outcome="cache_hit", started=started, now=now,
                    provider=cached.provider, model=cached.model, prompt_version=cached.prompt_version,
                    cache_hit=True,
                )
                notices = [*cached.notices, AiNotice(code="cache_hit", cause=None, message=CACHE_HIT_MESSAGE)]
                self._log_event(
                    request_id, "cache_hit", cached.provider, started, model=cached.model,
                    prompt_version=cached.prompt_version,
                )
                return cached.model_copy(update={"request_id": request_id, "notices": notices})

        # End the read transaction so the DB connection goes back to the pool during the long Gemini
        # call (up to AI_TIMEOUT_SECONDS). Nothing is pending here; the session keeps working after.
        self._session.commit()

        run = _Run()
        try:
            self._generate(inp, memory, refinement, run)
        except AppError as exc:
            self._write_log(
                user, project_id, kind, outcome="failed", started=started, now=now, run=run,
                provider=run.provider_name or self._fallback.name,
            )
            raise exc

        wire_provider: Literal["gemini", "rule_based"] = "rule_based" if run.provider_name == RULE_BASED else "gemini"
        prompt_version = self._settings.prompt_version if wire_provider == "gemini" else None
        outcome = "fallback" if run.fallback_cause is not None or run.memory_exhausted else "ok"
        request_id = self._write_log(
            user, project_id, kind, outcome=outcome, started=started, now=now, run=run,
            provider=run.provider_name, model=run.model,
            prompt_version=self._settings.prompt_version if run.primary_called else None,
        )

        assert run.target_layer is not None
        suggestions = [
            _to_wire_suggestion(s, snapshot, wire_provider, new_suggestion_id(self._id_factory))
            for s in run.valid[:MAX_SUGGESTIONS]
        ]
        response = AiRecommendResponse(
            request_id=request_id, provider=wire_provider, model=run.model if wire_provider == "gemini" else None,
            prompt_version=prompt_version, target_layer=run.target_layer, suggestions=suggestions,
            notices=self._notices(run),
        )
        self._log_event(
            request_id, outcome, run.provider_name, started, run.fallback_cause, model=run.model,
            prompt_version=self._settings.prompt_version if run.primary_called else None,
            input_tokens=run.input_tokens, output_tokens=run.output_tokens,
        )
        # A fallback answer is not cached, so the next request tries the real provider again.
        if outcome == "ok":
            self._cache.put(key, response, now)
        return response

    # ------------------------------------------------------------------ input and cache key

    @staticmethod
    def _build_input(
        kind: Literal["recommend", "refine"],
        snapshot: CompositionSnapshot,
        memory: DecisionMemorySummary,
        forced_layer: Layer | None,
        refinement: Refinement | None,
    ) -> LlmInput:
        missing = [layer for layer in LAYERS if layer in snapshot.missing_layers]
        candidates = missing + [layer for layer in LAYERS if layer not in missing]
        constraints = Constraints(
            loop_steps=snapshot.loop_bars * 16,
            candidate_layers=candidates,  # type: ignore[arg-type]
            forced_layer=forced_layer,
            blocked_features={layer: list(keys) for layer, keys in memory.blocked_features.items() if keys},
            allowed_citation_ids=[d.id for d in memory.recent],
        )
        return LlmInput(
            schema_version=1, task=kind, snapshot=snapshot,
            memory=MemoryForLlm(
                counts_by_layer=memory.counts_by_layer, feature_stats=memory.feature_stats, recent=memory.recent
            ),
            constraints=constraints, refinement=refinement,
        )

    def _cache_key(self, kind: str, inp: LlmInput, memory: DecisionMemorySummary) -> str:
        model = getattr(self._primary, "model", None) or self._settings.gemini_model
        return build_cache_key(
            kind, inp, memory, prompt_version=self._settings.prompt_version, model=f"{self._primary.name}:{model}"
        )
    # ------------------------------------------------------------------ generation

    def _generate(
        self, inp: LlmInput, memory: DecisionMemorySummary, refinement: Refinement | None, run: _Run
    ) -> None:
        rules = _MemoryContext(memory, refinement.instruction if refinement else None)
        timeout = float(self._settings.ai_timeout_seconds)

        if self._primary.name == self._fallback.name:
            # The configured provider is already the offline one: no retry, no fallback notice.
            run.provider_name = self._primary.name
            found = self._attempt(self._primary, inp, rules, run, 1, timeout)
            if found is None:
                return
            self._mark_memory_exhausted(found, rules, run)
            raise self._no_suggestions(run)

        cause = self._try_primary(inp, rules, run, timeout)
        if cause is None:
            return

        run.fallback_cause = cause
        run.provider_name = self._fallback.name
        run.model = None
        try:
            result = self._fallback.generate(inp, timeout_s=timeout)
        except ProviderError as exc:
            logger.warning("fallback provider failed: %s", exc.cause.value)
            run.memory_exhausted = False
            self._mark_memory_exhausted(exc.cause, rules, run)
            raise self._no_suggestions(run) from exc
        self._accept(result, inp, rules, run, attempt=3)
        if not run.valid:
            raise self._no_suggestions(run)

    def _try_primary(
        self, inp: LlmInput, rules: _MemoryContext, run: _Run, timeout: float
    ) -> FallbackCause | None:
        """Call the primary provider, retrying once for unusable output. None means success."""
        run.primary_called = True
        first_started = self._timer()
        cause: FallbackCause = FallbackCause.schema_invalid
        for attempt in (1, 2):
            # The retry only gets what is left, so both calls together stay within AI_TIMEOUT_SECONDS
            # and the browser's limit (AI_TIMEOUT_SECONDS + 10 s) still leaves room for the rule-based fallback.
            budget = timeout if attempt == 1 else max(1.0, timeout - (self._timer() - first_started))
            found = self._attempt(self._primary, inp, rules, run, attempt, budget)
            if found is None:
                run.provider_name = self._primary.name
                return None
            cause = found
            if cause in NO_RETRY_CAUSES or run.memory_exhausted:
                return cause
            if self._timer() - first_started >= RETRY_WINDOW_SECONDS:
                return cause
        return cause

    def _attempt(
        self, provider: AiProvider, inp: LlmInput, rules: _MemoryContext, run: _Run,
        attempt: int, timeout: float,
    ) -> FallbackCause | None:
        """One provider call plus validation. Returns None when at least one suggestion is valid."""
        try:
            result = provider.generate(inp, timeout_s=timeout)
        except ProviderError as exc:
            entry: dict[str, Any] = {"attempt": attempt, "provider": provider.name, "error": exc.cause.value}
            if exc.details:
                entry["details"] = list(exc.details)
            run.rejections.append(entry)
            return exc.cause
        except (ValidationError, ValueError) as exc:
            # Malformed JSON or a body that does not fit LlmOutput. Nothing of it is used.
            entry = {"attempt": attempt, "provider": provider.name, "error": "schema_invalid"}
            if isinstance(exc, ValidationError):
                entry["details"] = validation_details(exc)
            run.rejections.append(entry)
            return FallbackCause.schema_invalid
        except Exception:
            logger.exception("provider %s crashed", provider.name)
            run.rejections.append({"attempt": attempt, "provider": provider.name, "error": "network_error"})
            return FallbackCause.network_error

        run.add_tokens(result)
        memory_dropped = self._accept(result, inp, rules, run, attempt)
        if run.valid:
            return None
        # Every suggestion was dropped. If memory rules alone did it, retrying the model is pointless.
        run.memory_exhausted = memory_dropped
        return FallbackCause.empty_candidates if run.memory_exhausted else FallbackCause.schema_invalid

    def _accept(
        self, result: ProviderResult, inp: LlmInput, rules: _MemoryContext, run: _Run, attempt: int
    ) -> bool:
        """Validate a result, enforce decision memory in code, and store the valid part in `run`.

        Returns True when memory rules alone removed every suggestion that passed validation.
        """
        verdicts = validate_suggestions(result.output, inp.snapshot, inp.constraints)
        for v in verdicts:
            if v.reasons:
                run.rejections.append(
                    {"attempt": attempt, "provider": result.provider, "index": v.index, "reasons": list(v.reasons)}
                )
        passed = [v for v in verdicts if v.suggestion is not None]
        enforced = memory_rules.enforce(
            [v.suggestion for v in passed if v.suggestion is not None],
            rules.memory,
            rules.refinement_text,
            lambda s: suggestion_feature_keys(s, inp.snapshot),
        )
        for i, reasons in enforced.reasons.items():
            if memory_rules.BLOCKED_FEATURE in reasons:
                run.rejections.append(
                    {"attempt": attempt, "provider": result.provider, "index": passed[i].index,
                     "reasons": list(reasons)}
                )
        if enforced.kept:
            run.valid = enforced.kept
            run.discarded = len(verdicts) - len(enforced.kept)
            run.target_layer = result.output.target_layer
            run.provider_name = result.provider
            run.model = result.model
        return enforced.memory_exhausted
    @staticmethod
    def _mark_memory_exhausted(cause: FallbackCause, rules: _MemoryContext, run: _Run) -> None:
        """The offline provider reports "nothing left" as empty_candidates. With blocked features
        in memory that means the memory rules removed every option, so tell the user (Req 11.6)."""
        has_blocked = any(rules.memory.blocked_features.values())
        if cause == FallbackCause.empty_candidates and has_blocked:
            run.memory_exhausted = True

    @staticmethod
    def _no_suggestions(run: _Run) -> AppError:
        if run.memory_exhausted:
            return AppError(409, "memory_exhausted", MEMORY_EXHAUSTED_MESSAGE)
        return AppError(502, "ai_unavailable", "No suggestions could be produced right now. Please try again.")

    def _notices(self, run: _Run) -> list[AiNotice]:
        notices: list[AiNotice] = []
        if run.fallback_cause is not None:
            notices.append(AiNotice(code="fallback", cause=run.fallback_cause, message=FALLBACK_MESSAGE))
        if run.memory_exhausted:
            notices.append(AiNotice(code="memory_exhausted", cause=None, message=MEMORY_EXHAUSTED_MESSAGE))
        if run.discarded > 0:
            notices.append(AiNotice(code="suggestion_discarded", cause=None, message=DISCARDED_MESSAGE))
        return notices

    # ------------------------------------------------------------------ logging

    def _write_log(
        self,
        user: AuthUser,
        project_id: uuid.UUID,
        kind: str,
        *,
        outcome: str,
        started: float,
        now: dt.datetime,
        run: _Run | None = None,
        provider: str | None = None,
        model: str | None = None,
        prompt_version: str | None = None,
        cache_hit: bool = False,
    ) -> uuid.UUID:
        """Write the AI_Request_Log row and return its id, which is also the response requestId."""
        counts = bool(run and run.primary_called and self._primary.name != RULE_BASED)
        return ai_logs.insert_log(
            self._session, user.id,
            kind=kind, outcome=outcome, project_id=project_id,
            prompt_version=prompt_version, provider=provider, model=model,
            latency_ms=int((self._timer() - started) * 1000),
            input_tokens=run.input_tokens if run else None,
            output_tokens=run.output_tokens if run else None,
            fallback_cause=run.fallback_cause.value if run and run.fallback_cause else None,
            rejection_reasons=(run.rejections if run and run.rejections else None),
            cache_hit=cache_hit, counts_toward_quota=counts, created_at=now,
        )

    def _log_rejection(
        self, user: AuthUser, project_id: uuid.UUID, kind: str, outcome: str, now: dt.datetime
    ) -> None:
        try:
            ai_logs.insert_log(
                self._session, user.id, kind=kind, outcome=outcome, project_id=project_id,
                counts_toward_quota=False, created_at=now,
            )
        except Exception:
            logger.warning("could not log %s", outcome, exc_info=True)

    def _log_event(
        self, request_id: uuid.UUID, outcome: str, provider: str, started: float,
        cause: FallbackCause | None = None,
        *,
        model: str | None = None,
        prompt_version: str | None = None,
        input_tokens: int | None = None,
        output_tokens: int | None = None,
    ) -> None:
        """Structured log line. Only ids, names and numbers, never content, keys or tokens."""
        logger.info(
            "ai request %s", outcome,
            extra={
                "request_id": str(request_id), "outcome": outcome, "provider": provider,
                "fallback_cause": cause.value if cause else None,
                "model": model, "prompt_version": prompt_version,
                # Token counts sit under a neutral name: the redactor drops any key containing "token".
                "llm_usage": {"input": input_tokens, "output": output_tokens},
                "latency_ms": int((self._timer() - started) * 1000),
            },
        )


# ---------------------------------------------------------------------- conversions


def _to_llm_suggestion(s: Suggestion) -> LlmSuggestion:
    """Wire Suggestion (ticks) to the LLM format (16th steps), for the refine input."""
    if isinstance(s.pattern, NotesPattern):
        notes = [draft_to_llm_note(n) for n in s.pattern.notes]
        drums = None
    else:
        notes = None
        steps = s.pattern.steps
        drums = LlmDrumSteps(
            kick=list(steps.kick), snare=list(steps.snare),
            closed_hat=list(steps.closed_hat), open_hat=list(steps.open_hat),
        )
    return LlmSuggestion(
        layer=s.layer, title=s.title, plain_description=s.plain_description, rationale=s.rationale,
        cited_decision_ids=list(s.cited_decision_ids), notes=notes, drum_steps=drums,
    )


def _to_wire_suggestion(
    s: LlmSuggestion, snapshot: CompositionSnapshot, provider: Literal["gemini", "rule_based"], suggestion_id: str
) -> Suggestion:
    """Validated LLM suggestion to the wire Suggestion: steps become ticks, the server assigns the id."""
    pattern: NotesPattern | DrumsPattern
    if s.drum_steps is not None:
        pattern = llm_drums_to_pattern(s.drum_steps, 16)
    else:
        pattern = NotesPattern(kind="notes", notes=llm_notes_to_drafts(s.notes or [], snapshot.loop_bars))
    return Suggestion(
        id=suggestion_id, layer=s.layer, title=s.title, plain_description=s.plain_description,
        rationale=s.rationale, cited_decision_ids=list(s.cited_decision_ids), pattern=pattern, provider=provider,
    )
