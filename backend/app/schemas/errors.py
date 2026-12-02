"""The single error envelope (Req 20.14). Wire format is camelCase."""

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class _Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class FieldError(_Camel):
    field: str
    message: str


class ErrorBody(_Camel):
    code: str
    message: str
    request_id: str
    details: list[FieldError] | None = None
    retry_after_seconds: int | None = None


class ApiError(_Camel):
    error: ErrorBody


STATUS_CODES: dict[int, str] = {
    400: "bad_request",
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    413: "payload_too_large",
    422: "validation_error",
    429: "rate_limited",
    500: "internal_error",
    503: "db_unavailable",
}


def build_error(
    *,
    code: str,
    message: str,
    request_id: str,
    details: list[FieldError] | None = None,
    retry_after_seconds: int | None = None,
) -> dict:
    body = ApiError(
        error=ErrorBody(
            code=code,
            message=message,
            request_id=request_id,
            details=details,
            retry_after_seconds=retry_after_seconds,
        )
    )
    return body.model_dump(by_alias=True, exclude_none=True)
