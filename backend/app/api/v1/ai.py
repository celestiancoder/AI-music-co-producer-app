"""AI routes (Req 8.13, 9.6, 20.2, 22.1, 22.2).

The owner id comes only from the verified token. The project must belong to that user (404 otherwise)
before the orchestrator runs.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.ai.orchestrator import AiOrchestrator
from app.auth.verifier import AuthUser
from app.db.repos import ai_logs
from app.db.repos import projects as repo
from app.deps import get_current_user, get_db, get_orchestrator
from app.errors import AppError
from app.schemas.ai import (
    AiFeedbackRequest,
    AiRecommendRequest,
    AiRecommendResponse,
    AiRefineRequest,
)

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


@router.post(
    "/projects/{project_id}/ai/refine",
    response_model=AiRecommendResponse,
    response_model_by_alias=True,
)
def refine(
    project_id: UUID,
    body: AiRefineRequest,
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
    orchestrator: AiOrchestrator = Depends(get_orchestrator),
) -> AiRecommendResponse:
    repo.get_project(db, user.id, project_id)  # 404 not_found for a missing or foreign project
    return orchestrator.refine(user, project_id, body)


@router.post("/projects/{project_id}/ai/feedback", status_code=204)
def feedback(
    project_id: UUID,
    body: AiFeedbackRequest,
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Store a thumbs rating on the caller's log row. A later rating overwrites the earlier one."""
    repo.get_project(db, user.id, project_id)  # 404 not_found for a missing or foreign project
    if not ai_logs.set_feedback(db, user.id, body.request_id, body.rating, project_id):
        raise AppError(404, "not_found", "AI request not found.")
    return Response(status_code=204)
