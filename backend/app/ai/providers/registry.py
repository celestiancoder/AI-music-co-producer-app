"""Provider registry (Req 10.10). To add a provider: write a module and add one entry to _FACTORIES.

Factories import their module lazily, so tests never need the google SDK or an API key.
"""

from __future__ import annotations

from importlib import import_module
from typing import Any, Callable

from app.ai.providers.base import AiProvider


class ProviderConfigError(RuntimeError):
    """AI_PROVIDER names an unknown provider, or the provider module is not available."""


def _lazy(module: str, factory: str, label: str) -> Callable[[Any], AiProvider]:
    def build(settings: Any) -> AiProvider:
        try:
            mod = import_module(module)
        except ModuleNotFoundError as exc:
            if exc.name == module:
                raise ProviderConfigError(f"AI provider '{label}' is not implemented yet ({module} is missing)") from exc
            raise ProviderConfigError(f"AI provider '{label}' needs the missing module '{exc.name}'") from exc
        except ImportError as exc:
            # Only the module name is reported; the original error stays in __cause__ for debugging.
            raise ProviderConfigError(f"AI provider '{label}' could not be imported ({exc.name or module})") from exc
        return getattr(mod, factory)(settings)

    return build


def _build_mock(settings: Any) -> AiProvider:
    from app.ai.providers.mock import MockProvider

    return MockProvider()


_FACTORIES: dict[str, Callable[[Any], AiProvider]] = {
    "gemini": _lazy("app.ai.providers.gemini", "create_provider", "gemini"),
    "rule_based": _lazy("app.ai.providers.rule_based", "create_provider", "rule_based"),
    "mock": _build_mock,
}


def available_providers() -> list[str]:
    return sorted(_FACTORIES)


def get_provider(settings: Any) -> AiProvider:
    """Build the provider named by ``settings.ai_provider``."""
    name = str(getattr(settings, "ai_provider", "") or "").strip().lower()
    factory = _FACTORIES.get(name)
    if factory is None:
        raise ProviderConfigError(
            f"Unknown AI_PROVIDER '{name}'. Choose one of: {', '.join(available_providers())}"
        )
    return factory(settings)
