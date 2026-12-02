"""One AI request in flight per project (Req 17.8).

The guard lives in process memory, so it is correct for ONE uvicorn worker only (design.md,
"Single worker constraints"). For more workers, replace it with a Postgres advisory lock
(`pg_try_advisory_lock(hashtext(project_id))`).
"""

from __future__ import annotations

import threading
import uuid
from collections.abc import Iterator
from contextlib import contextmanager

from app.errors import AppError

_lock = threading.Lock()
_active: set[tuple[uuid.UUID, uuid.UUID]] = set()


@contextmanager
def guard(owner_id: uuid.UUID, project_id: uuid.UUID) -> Iterator[None]:
    """Hold the slot for (owner, project). A second concurrent entry raises 429."""
    key = (owner_id, project_id)
    with _lock:
        if key in _active:
            raise AppError(
                429,
                "request_in_progress",
                "An AI request for this project is already in progress.",
            )
        _active.add(key)
    try:
        yield
    finally:
        with _lock:
            _active.discard(key)
