"""Provider interface, registry and mock provider (task 25.5). Covers Req 10.1, 10.9, 10.10, 18.4. No network."""

import subprocess
import sys
import time
from types import SimpleNamespace

import pytest

from app.ai.providers.base import AiProvider, ProviderError, ProviderResult
from app.ai.providers.mock import MockProvider
from app.ai.providers.registry import ProviderConfigError, get_provider
from app.schemas.ai import FallbackCause, LlmInput, LlmOutput
from tests.test_ai_schemas import llm_output_json, snapshot_json


def make_input() -> LlmInput:
    return LlmInput.model_validate({
        "schemaVersion": 1, "task": "recommend", "snapshot": snapshot_json(),
        "memory": {"countsByLayer": {}, "featureStats": {}, "recent": []},
        "constraints": {"loopSteps": 32, "candidateLayers": ["bass"], "blockedFeatures": {},
                        "allowedCitationIds": []},
    })


def make_output() -> LlmOutput:
    return LlmOutput.model_validate(llm_output_json())


def test_mock_returns_canned_output_and_records_calls():
    out = make_output()
    p = MockProvider([out], latency_ms=42, input_tokens=10, output_tokens=20)
    assert isinstance(p, AiProvider)
    inp = make_input()
    res = p.generate(inp, timeout_s=3.0)
    assert isinstance(res, ProviderResult)
    assert res.output == out and res.provider == "mock" and res.latency_ms == 42
    assert (res.input_tokens, res.output_tokens) == (10, 20)
    assert p.calls == [(inp, 3.0)] and p.call_count == 1


def test_mock_queue_and_function_modes():
    out = make_output()
    p = MockProvider([FallbackCause.rate_limited, out])
    with pytest.raises(ProviderError):
        p.generate(make_input(), timeout_s=1)
    assert p.generate(make_input(), timeout_s=1).output == out
    assert p.generate(make_input(), timeout_s=1).output == out  # last step repeats
    f = MockProvider(lambda inp: out)
    assert f.generate(make_input(), timeout_s=1).output == out


@pytest.mark.parametrize("cause", list(FallbackCause))
def test_mock_raises_each_cause(cause):
    p = MockProvider([cause])
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    assert ei.value.cause is cause
    assert p.call_count == 1


def test_mock_timeout_does_not_sleep():
    p = MockProvider([FallbackCause.timeout])
    start = time.monotonic()
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=30)
    assert ei.value.cause is FallbackCause.timeout
    assert time.monotonic() - start < 1


def test_registry_picks_by_name():
    assert get_provider(SimpleNamespace(ai_provider="mock")).name == "mock"
    assert get_provider(SimpleNamespace(ai_provider=" MOCK ")).name == "mock"


def test_registry_unknown_name_errors():
    with pytest.raises(ProviderConfigError, match="nope"):
        get_provider(SimpleNamespace(ai_provider="nope"))


def test_registry_known_names_without_module_give_config_error_or_provider():
    for name in ("gemini", "rule_based"):
        try:
            get_provider(SimpleNamespace(ai_provider=name, gemini_api_key=None))
        except ProviderConfigError:
            pass  # module not written yet, or missing key


def test_registry_import_does_not_import_google_libs():
    code = (
        "import sys; import app.ai.providers.registry as r; r.get_provider(type('S',(),{'ai_provider':'mock'})());"
        "bad=[m for m in sys.modules if m=='google' or m.startswith('google.genai')];"
        "sys.exit(1 if bad else 0)"
    )
    assert subprocess.run([sys.executable, "-c", code]).returncode == 0
