"""Write the OpenAPI schema to a file without starting the server.

Usage (from backend/):  .venv/Scripts/python scripts/export_openapi.py [output.json]
Default output: openapi.json in the current directory.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "openapi.json")
    schema = create_app(Settings()).openapi()
    out.write_text(json.dumps(schema, indent=2), encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
