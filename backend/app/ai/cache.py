"""Response_Cache (Req 22.4, 22.5; design.md "Orchestrator pipeline").

The key is a SHA-256 of canonical JSON (sorted keys, no spaces) over the request inputs: task kind,
snapshot, decision memory summary, refinement (instruction and base pattern), forced layer, prompt
version and model. It holds no user id or project id, so identical requests share an entry and the
cached value contains only model output. Storage is the `ai_response_cache` table through
`app.db.repos.ai_cache`; entries expire after the configured TTL.

Fallback (rule-based) answers are never stored. The caller decides that, `put` just writes.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
from typing import Any

from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.db.repos import ai_cache
from app.schemas.ai import AiRecommendResponse, DecisionMemorySummary, LlmInput

logger = logging.getLogger("app.ai.cache")


def build_cache_key(
    kind: str,
    inp: LlmInput,
    memory: DecisionMemorySummary,
    *,
    prompt_version: str,
    model: str | None,
) -> str:
    """Deterministic key. Changes when any of snapshot, memory, refinement, prompt version or model changes."""
    payload: dict[str, Any] = {
        "task": kind,
        "snapshot": inp.snapshot.model_dump(mode="json", by_alias=True),
        "memory": memory.model_dump(mode="json", by_alias=True),
        "refinement": inp.refinement.model_dump(mode="json", by_alias=True) if inp.refinement else None,
        "forcedLayer": inp.constraints.forced_layer,
        "promptVersion": prompt_version,
        "model": model,
    }
    text = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class ResponseCache:
    def __init__(self, session: Session, ttl_seconds: int) -> None:
        self._session = session
        self._ttl = ttl_seconds

    def get(self, key: str, now: dt.datetime) -> AiRecommendResponse | None:
        """The cached response, or None on a miss, an expired entry or an entry that no longer validates."""
        raw = ai_cache.get(self._session, key, now)
        if raw is None:
            return None
        try:
            return AiRecommendResponse.model_validate(raw)
        except ValidationError:
            return None

    def put(self, key: str, response: AiRecommendResponse, now: dt.datetime) -> None:
        """Store a response. A write problem is logged and ignored, the answer is already good."""
        try:
            ai_cache.put(
                self._session, key, response.model_dump(mode="json", by_alias=True),
                now=now, ttl_seconds=self._ttl,
            )
        except Exception:
            logger.warning("ai cache write failed", exc_info=True)
