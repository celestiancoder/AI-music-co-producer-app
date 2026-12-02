"""AI routes (Req 8.13, 9.6, 20.2, 22.1, 22.2).

The owner id comes only from the verified token. The project must belong to that user (404 otherwise)
before the orchestrator runs.
"""

from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.ai.orchestrator import AiOrchestrator
from app.auth.verifier import AuthUser
from app.db.repos import projects as repo
from app.deps import get_current_user, get_db, get_orchestrator
from app.schemas.ai import AiRecommendRequest, AiRecommendResponse

router = APIRouter(tags=["ai"])


@router.post(
    "/projects/{project_id}/ai/recommend",
    response_model=AiRecommendResponse,
    response_model_by_alias=True,
)
def recommend(
    project_id: UUID,
    body: AiRecommendRequest,
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
    orchestrator: AiOrchestrator = Depends(get_orchestrator),
) -> AiRecommendResponse:
    repo.get_project(db, user.id, project_id)  # 404 not_found for a missing or foreign project
    return orchestrator.recommend(user, project_id, body)
