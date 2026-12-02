"""Project document schema migrations (Req 12.10 to 12.12).

REGISTRY[n] upgrades a document from version n to n + 1. Migration runs in memory on read.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from pydantic import ValidationError

from app.errors import AppError
from app.schemas.errors import FieldError
from app.schemas.project import CURRENT_SCHEMA_VERSION, ProjectDocument

Migration = Callable[[dict[str, Any]], dict[str, Any]]

# No real migrations exist yet: version 1 is the first schema.
REGISTRY: dict[int, Migration] = {}


def _invalid(field: str, message: str) -> AppError:
    return AppError(
        500,
        "document_invalid",
        f"Stored project document is invalid at '{field}': {message}",
        details=[FieldError(field=field, message=message)],
    )


def _loc_to_field(loc: tuple[Any, ...]) -> str:
    return ".".join(str(p) for p in loc) or "document"


def migrate_document(
    raw: Any,
    *,
    registry: dict[int, Migration] | None = None,
    current_version: int = CURRENT_SCHEMA_VERSION,
) -> ProjectDocument:
    """Migrate a raw stored document to the current version and validate it."""
    reg = REGISTRY if registry is None else registry
    if not isinstance(raw, dict):
        raise _invalid("document", "must be an object")
    doc: dict[str, Any] = dict(raw)
    version = doc.get("schemaVersion", doc.get("schema_version"))
    if isinstance(version, bool) or not isinstance(version, int):
        raise _invalid("schemaVersion", "must be an integer")
    if version < 0:
        raise _invalid("schemaVersion", "must not be negative")
    if version > current_version:
        raise _invalid("schemaVersion", f"version {version} is newer than supported {current_version}")
    while version < current_version:
        step = reg.get(version)
        if step is None:
            raise _invalid("schemaVersion", f"no migration from version {version}")
        try:
            doc = step(doc)
        except AppError:
            raise
        except Exception as exc:  # a failing migration must not leak a stack trace
            raise _invalid("document", f"migration {version} failed: {type(exc).__name__}") from exc
        version += 1
        doc.pop("schema_version", None)
        doc["schemaVersion"] = version
    try:
        return ProjectDocument.model_validate(doc)
    except ValidationError as exc:
        first = exc.errors()[0]
        raise _invalid(_loc_to_field(first["loc"]), first["msg"]) from exc
