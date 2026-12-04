"""Seed command: store the bundled demo Project for a chosen dev user (Req 15.7, 18.15).

    python -m app.seed --owner <user-uuid>

The demo JSON is shared/demo/demo-project.json, the same file the frontend bundles for its
"Open demo" button. Running the command twice does not create a duplicate: if the user already
has a project with the demo name, nothing is added. Uses DATABASE_URL from the environment and
prints no secrets.
"""

from __future__ import annotations

import argparse
import json
import sys
import uuid
from pathlib import Path

from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.engine import create_app_engine
from app.db.repos import projects as projects_repo
from app.errors import AppError
from app.schemas.project import ProjectCreate, StoredProject

DEMO_PATH = Path(__file__).resolve().parents[2] / "shared" / "demo" / "demo-project.json"


def load_demo(path: Path = DEMO_PATH) -> ProjectCreate:
    """Read and validate the bundled demo (name + document)."""
    if not path.is_file():
        raise FileNotFoundError(f"Demo project file not found: {path}")
    return ProjectCreate.model_validate(json.loads(path.read_text(encoding="utf-8")))


def seed_demo(session: Session, owner_id: uuid.UUID, path: Path = DEMO_PATH) -> StoredProject | None:
    """Create the demo for `owner_id`. Returns None when the user already has it."""
    demo = load_demo(path)
    try:
        return projects_repo.create_project(session, owner_id, demo.name, demo.document)
    except AppError as exc:
        if exc.code == "name_conflict":
            return None
        raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.seed", description=__doc__.split("\n")[0])
    parser.add_argument("--owner", required=True, type=uuid.UUID, help="user id (UUID) to own the demo")
    args = parser.parse_args(argv)

    engine = create_app_engine(get_settings())
    try:
        with Session(engine) as session:
            stored = seed_demo(session, args.owner)
    finally:
        engine.dispose()

    if stored is None:
        print(f"User {args.owner} already has the demo project. Nothing added.")
    else:
        print(f"Stored demo project {stored.id} for user {args.owner}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
