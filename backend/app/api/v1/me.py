"""GET /api/v1/me: who the verified token belongs to. Creates nothing, issues no tokens."""

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from app.auth.verifier import AuthUser
from app.deps import get_current_user

router = APIRouter(tags=["me"])


class MeResponse(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    user_id: str
    is_anonymous: bool


@router.get("/me", response_model=MeResponse, response_model_by_alias=True)
def me(user: AuthUser = Depends(get_current_user)) -> MeResponse:
    return MeResponse(user_id=str(user.id), is_anonymous=user.is_anonymous)
