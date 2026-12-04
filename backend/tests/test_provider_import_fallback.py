"""Bug fix for task 33.4: a missing Python package must not turn /ai/recommend into a 500.

No network. The Compose Postgres is used through the api_app fixtures.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

from app.ai.providers import registry
from app.ai.providers.registry import ProviderConfigError
from app.config import Settings
from app.deps import _build_primary_provider
from tests.test_ai_api import body, url
from tests.test_projects_api import create

REQUIREMENTS = Path(__file__).resolve().parents[1] / "requirements.txt"


def _break_gemini(monkeypatch, exc: ImportError) -> None:
    real = registry.import_module

    def fake(name: str, *a, **kw):
        if name == "app.ai.providers.gemini":
            raise exc
        return real(name, *a, **kw)

    monkeypatch.setattr(registry, "import_module", fake)


def test_registry_converts_missing_dependency_to_config_error(monkeypatch):
    _break_gemini(monkeypatch, ModuleNotFoundError("No module named 'httpx'", name="httpx"))
    with pytest.raises(ProviderConfigError) as info:
        registry.get_provider(Settings(ai_provider="gemini", gemini_api_key="sk-secret-123", gemini_model="m"))
    assert "httpx" in str(info.value)
    assert "sk-secret-123" not in str(info.value)


def test_registry_converts_plain_import_error(monkeypatch):
    _break_gemini(monkeypatch, ImportError("boom with details", name="somepkg"))
    with pytest.raises(ProviderConfigError, match="somepkg"):
        registry.get_provider(Settings(ai_provider="gemini"))


def test_recommend_falls_back_to_rule_based_when_gemini_import_fails(monkeypatch, api_app, user_a):
    _break_gemini(monkeypatch, ModuleNotFoundError("No module named 'httpx'", name="httpx"))
    api_app.state.ai_provider = None
    api_app.state.settings = Settings(
        database_url=api_app.state.settings.database_url,
        ai_provider="gemini",
        gemini_api_key="sk-secret-123",
        gemini_model="some-model",
    )
    assert _build_primary_provider(api_app.state.settings).name == "rule_based"
    p = create(user_a)
    res = user_a.client.post(url(p["id"]), json=body())
    assert res.status_code == 200, res.text
    assert res.json()["provider"] == "rule_based"
    assert "sk-secret-123" not in res.text


def test_requirements_lists_runtime_packages_imported_by_app():
    names = set()
    for line in REQUIREMENTS.read_text().splitlines():
        line = line.split("#")[0].strip()
        if line:
            names.add(re.split(r"[\[<>=!~; ]", line, maxsplit=1)[0].lower().replace("_", "-"))
    assert {"httpx", "google-genai", "jinja2", "pyyaml"} <= names
