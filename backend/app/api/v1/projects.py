"""Project routes (Req 12.3 to 12.7, 20.2, 20.12, 20.15, 20.16, 21.12).

The owner id comes only from the verified token. Every repo call receives it.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.auth.verifier import AuthUser
from app.db.repos import projects as repo
from app.deps import get_current_user, get_db
from app.schemas.project import (
    Page,
    ProjectCreate,
    ProjectRename,
    ProjectSummary,
    ProjectUpdate,
    StoredProject,
)

router = APIRouter(tags=["projects"])

_BY_ALIAS = {"response_model_by_alias": True}


@router.get("/projects", response_model=Page[ProjectSummary], **_BY_ALIAS)
def list_projects(
    page: int = Query(default=1, ge=1, le=1_000_000),
    page_size: int = Query(default=20, ge=1, le=100, alias="pageSize"),
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Page[ProjectSummary]:
    return repo.list_projects(db, user.id, page=page, page_size=page_size)


@router.post("/projects", response_model=StoredProject, status_code=201, **_BY_ALIAS)
def create_project(
    body: ProjectCreate,
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StoredProject:
    return repo.create_project(db, user.id, body.name, body.document)


@router.get("/projects/{project_id}", response_model=StoredProject, **_BY_ALIAS)
def get_project(
    project_id: UUID,
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StoredProject:
    return repo.get_project(db, user.id, project_id)


@router.put("/projects/{project_id}", response_model=StoredProject, **_BY_ALIAS)
def update_project(
    project_id: UUID,
    body: ProjectUpdate,
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StoredProject:
    return repo.update_project(db, user.id, project_id, body.document, body.expected_revision)


@router.patch("/projects/{project_id}", response_model=StoredProject, **_BY_ALIAS)
def rename_project(
    project_id: UUID,
    body: ProjectRename,
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StoredProject:
    return repo.rename_project(db, user.id, project_id, body.name, body.expected_revision)


@router.delete("/projects/{project_id}", status_code=204)
def delete_project(
    project_id: UUID,
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    repo.delete_project(db, user.id, project_id)
    return Response(status_code=204)


@router.post("/projects/{project_id}/duplicate", response_model=StoredProject, status_code=201, **_BY_ALIAS)
def duplicate_project(
    project_id: UUID,
    user: AuthUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StoredProject:
    return repo.duplicate_project(db, user.id, project_id)
