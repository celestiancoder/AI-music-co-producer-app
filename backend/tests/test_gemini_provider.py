"""Gemini provider with a fake SDK client (task 33.4). Covers Req 10.2, 10.4, 10.5, 10.6, 17.2. No network."""
import json
import logging
from types import SimpleNamespace

import httpx
import pytest
from google.genai import errors as genai_errors
from hypothesis import given, settings, strategies as st

from app.ai.providers.base import AiProvider, ProviderError
from app.ai.providers import gemini as gemini_module
from app.ai.providers.gemini import GeminiProvider, RenderedPrompt, create_provider
from app.ai.providers.registry import ProviderConfigError, get_provider
from app.schemas.ai import FallbackCause, LlmOutput
from tests.test_ai_providers import make_input
from tests.test_ai_schemas import llm_output_json

KEY = "AIzaSy-SECRET-KEY-1234567890"


def reply(text=None, *, finish="STOP", candidates=True, block=None, usage=(11, 22)):
    parts = [SimpleNamespace(text=text, thought=False)] if text is not None else []
    cands = [SimpleNamespace(finish_reason=SimpleNamespace(name=finish), content=SimpleNamespace(parts=parts))]
    return SimpleNamespace(
        candidates=cands if candidates else [],
        prompt_feedback=SimpleNamespace(block_reason=block) if block else None,
        usage_metadata=SimpleNamespace(prompt_token_count=usage[0], candidates_token_count=usage[1]),
    )


class FakeClient:
    def __init__(self, result):
        self.result = result
        self.calls = []
        self.models = self

    def generate_content(self, **kw):
        self.calls.append(kw)
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


def provider(result, **kw):
    client = FakeClient(result)
    return GeminiProvider(api_key=KEY, model="gemini-test", client=client, **kw), client


def test_success_parses_output_tokens_and_model():
    p, client = provider(reply(json.dumps(llm_output_json())))
    assert isinstance(p, AiProvider)
    res = p.generate(make_input(), timeout_s=7.5)
    assert res.output == LlmOutput.model_validate(llm_output_json())
    assert (res.provider, res.model, res.input_tokens, res.output_tokens) == ("gemini", "gemini-test", 11, 22)
    call = client.calls[0]
    assert call["model"] == "gemini-test"
    cfg = call["config"]
    assert cfg.response_mime_type == "application/json"
    schema = cfg.response_json_schema  # the lean schema, built from this request's constraints
    assert "1 to 3" in schema["properties"]["suggestions"]["description"]
    assert schema["properties"]["targetLayer"]["enum"] == ["bass"]
    assert cfg.http_options.timeout == 7500  # milliseconds


def test_injected_renderer_supplies_prompt_and_params():
    r = lambda inp: RenderedPrompt(system="SYS", user="USR", temperature=0.2, top_p=0.5, max_output_tokens=99)
    p, client = provider(reply(json.dumps(llm_output_json())), render=r)
    p.generate(make_input(), timeout_s=1)
    call = client.calls[0]
    cfg = call["config"]
    assert call["contents"] == "USR" and cfg.system_instruction == "SYS"
    assert (cfg.temperature, cfg.top_p, cfg.max_output_tokens) == (0.2, 0.5, 99)


@pytest.mark.parametrize(
    "result,cause",
    [
        (genai_errors.ClientError(429, {"error": {"message": "quota"}}), FallbackCause.rate_limited),
        (genai_errors.ServerError(504, {"error": {"message": "deadline"}}), FallbackCause.timeout),
        (genai_errors.ServerError(503, {"error": {"message": "down"}}), FallbackCause.network_error),
        (genai_errors.ClientError(400, {"error": {"message": "bad"}}), FallbackCause.network_error),
        (httpx.ReadTimeout("slow"), FallbackCause.timeout),
        (httpx.ConnectError("refused"), FallbackCause.network_error),
        (OSError("down"), FallbackCause.network_error),
        (reply("not json"), FallbackCause.schema_invalid),
        (reply(json.dumps({"suggestions": "x"})), FallbackCause.schema_invalid),
        (reply(finish="SAFETY"), FallbackCause.safety_block),
        (reply(block="SAFETY"), FallbackCause.safety_block),
        (reply(candidates=False), FallbackCause.empty_candidates),
        (reply(None), FallbackCause.empty_candidates),
        (reply("   "), FallbackCause.empty_candidates),
    ],
)
def test_error_mapping(result, cause):
    p, _ = provider(result)
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    assert ei.value.cause == cause


def test_key_never_in_error_repr_or_logs(caplog):
    caplog.set_level(logging.DEBUG)
    err = genai_errors.ClientError(429, {"error": {"message": f"bad key {KEY}"}})
    p, _ = provider(err)
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    assert KEY not in str(ei.value) and KEY not in repr(p) and KEY not in caplog.text
    assert ei.value.__cause__ is None and ei.value.__suppress_context__


def test_key_only_given_to_client_constructor(monkeypatch):
    seen = {}

    class Spy:
        def __init__(self, **kw):
            seen.update(kw)
            self.models = self

        def generate_content(self, **kw):
            seen["call"] = kw
            return reply(json.dumps(llm_output_json()))

    monkeypatch.setattr("app.ai.providers.gemini.genai.Client", Spy)
    GeminiProvider(api_key=KEY, model="m").generate(make_input(), timeout_s=1)
    assert seen["api_key"] == KEY
    assert KEY not in repr(seen["call"])


def test_factory_and_registry():
    s = SimpleNamespace(ai_provider="gemini", gemini_api_key=KEY, gemini_model="gemini-test")
    assert isinstance(create_provider(s), GeminiProvider)
    assert get_provider(s).name == "gemini"
    with pytest.raises(ProviderConfigError):
        create_provider(SimpleNamespace(gemini_api_key=None, gemini_model="m"))


@settings(max_examples=100, deadline=None)
@given(st.text(max_size=200))
def test_arbitrary_text_is_parsed_or_schema_invalid(text):
    """Any reply is either a valid LlmOutput or ProviderError (schema_invalid / empty_candidates)."""
    p, _ = provider(reply(text))
    try:
        p.generate(make_input(), timeout_s=1)
    except ProviderError as e:
        assert e.cause in (FallbackCause.schema_invalid, FallbackCause.empty_candidates)


# ---- thinking config (live run: default thinking + JSON schema exceeded the 20 s timeout) ----


def _thinking_of(p, client):
    p.generate(make_input(), timeout_s=5)
    return client.calls[-1]["config"].thinking_config


def test_thinking_level_is_sent_by_default_and_configurable():
    from google.genai import types

    p, client = provider(reply(json.dumps(llm_output_json())))
    assert _thinking_of(p, client).thinking_level == types.ThinkingLevel.LOW
    p, client = provider(reply(json.dumps(llm_output_json())), thinking="Minimal")
    assert _thinking_of(p, client).thinking_level == types.ThinkingLevel.MINIMAL


def test_thinking_budget_number_and_off_values():
    p, client = provider(reply(json.dumps(llm_output_json())), thinking="0")
    cfg = _thinking_of(p, client)
    assert cfg.thinking_budget == 0 and cfg.thinking_level is None
    for off in ("off", "default", "", None):
        p, client = provider(reply(json.dumps(llm_output_json())), thinking=off)
        assert _thinking_of(p, client) is None


def test_bad_thinking_value_is_a_config_error():
    with pytest.raises(ProviderConfigError):
        create_provider(SimpleNamespace(gemini_api_key=KEY, gemini_model="m", gemini_thinking="sideways"))
    s = SimpleNamespace(gemini_api_key=KEY, gemini_model="m", gemini_thinking="medium")
    assert create_provider(s)._thinking.thinking_level.name == "MEDIUM"


class RejectThenOk(FakeClient):
    def __init__(self, error, ok):
        super().__init__(ok)
        self.error = error

    def generate_content(self, **kw):
        self.calls.append(kw)
        if kw["config"].thinking_config is not None:
            raise self.error
        return self.result


def test_retries_once_without_thinking_when_model_rejects_it():
    err = genai_errors.ClientError(400, {"error": {"message": "Thinking level is not supported", "status": "INVALID_ARGUMENT"}})
    client = RejectThenOk(err, reply(json.dumps(llm_output_json())))
    p = GeminiProvider(api_key=KEY, model="m", client=client, thinking="minimal")
    assert p.generate(make_input(), timeout_s=10).output is not None
    assert [c["config"].thinking_config is None for c in client.calls] == [False, True]
    assert client.calls[1]["config"].http_options.timeout <= 10_000  # same total budget
    p.generate(make_input(), timeout_s=10)  # remembered: no third failed attempt
    assert len(client.calls) == 3


def test_non_400_client_errors_are_not_retried():
    p, client = provider(genai_errors.ClientError(403, {"error": {"message": "nope", "status": "PERMISSION_DENIED"}}))
    with pytest.raises(ProviderError):
        p.generate(make_input(), timeout_s=1)
    assert len(client.calls) == 1


def test_deadline_exceeded_status_maps_to_timeout():
    err = genai_errors.ServerError(500, {"error": {"message": "slow", "status": "DEADLINE_EXCEEDED"}})
    p, _ = provider(err)
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    assert ei.value.cause == FallbackCause.timeout


def test_failure_log_records_latency(caplog):
    caplog.set_level(logging.WARNING)
    p, _ = provider(genai_errors.ServerError(504, {"error": {"message": "deadline"}}))
    with pytest.raises(ProviderError):
        p.generate(make_input(), timeout_s=1)
    assert "cause=timeout" in caplog.text and "code=504" in caplog.text and "latency_ms=" in caplog.text
    assert "message=deadline" in caplog.text  # Google's own message is logged (scrubbed, cut short)


# ---- diagnostics for unusable replies (live run: schema_invalid with no detail of what failed) ----


def _reply_usage(text, finish, out, thinking):
    r = reply(text, finish=finish)
    r.usage_metadata = SimpleNamespace(prompt_token_count=4000, candidates_token_count=out, thoughts_token_count=thinking)
    return r


def test_schema_error_records_field_locations_but_no_reply_text(caplog):
    caplog.set_level(logging.WARNING)
    bad = llm_output_json()
    bad["suggestions"][0]["title"] = 123
    bad["suggestions"][0]["secretWord"] = "PLUGH-REPLY-TEXT"
    bad["targetLayer"] = "vocals"
    p, _ = provider(reply(json.dumps(bad)))
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    d = ei.value.details
    assert ei.value.cause == FallbackCause.schema_invalid
    assert "targetLayer: literal_error" in d
    assert "suggestions.0.title: string_type" in d
    assert "suggestions.0.secretWord: extra_forbidden" in d
    assert "finish_reason: MAX_TOKENS" not in d
    assert "PLUGH-REPLY-TEXT" not in " ".join(d) and "PLUGH-REPLY-TEXT" not in caplog.text
    assert "Gemini reply unusable: cause=schema_invalid" in caplog.text and "suggestions.0.title: string_type" in caplog.text


def test_invalid_json_is_reported_as_json_invalid():
    p, _ = provider(reply('{"schemaVersion": 1, "targetLayer": "bass", "sugg'))
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    assert ei.value.details == ["(root): json_invalid"]


def test_truncated_reply_is_reported_as_max_tokens(caplog):
    caplog.set_level(logging.WARNING)
    text = json.dumps(llm_output_json())[:-20]  # cut off mid-object, as Gemini does at the limit
    r = lambda inp: RenderedPrompt(system="S", user="U", max_output_tokens=2000)
    client = FakeClient(_reply_usage(text, "MAX_TOKENS", 1350, 650))
    p = GeminiProvider(api_key=KEY, model="m", client=client, render=r)
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    e = ei.value
    assert e.cause == FallbackCause.schema_invalid and "max_output_tokens" in e.message
    assert e.details[:3] == ["finish_reason: MAX_TOKENS", "usage: output=1350 thinking=650 limit=2000", "(root): json_invalid"]
    assert "finish_reason=MAX_TOKENS" in caplog.text


def test_thinking_that_uses_the_whole_limit_is_reported():
    client = FakeClient(_reply_usage(None, "MAX_TOKENS", 0, 2000))
    p = GeminiProvider(api_key=KEY, model="m", client=client)
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    assert ei.value.cause == FallbackCause.empty_candidates
    assert ei.value.details[0] == "finish_reason: MAX_TOKENS"


def test_detail_list_is_capped():
    bad = llm_output_json()
    bad["suggestions"] = [{"layer": "x"} for _ in range(10)]
    p, _ = provider(reply(json.dumps(bad)))
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    d = ei.value.details
    assert len(d) == 11 and d[-1].startswith("... ") and all(len(x) <= 80 for x in d)

# ---- lean response schema and 503 retry (live: 400 "too many states", 503 after 12 s, 504 after 98 s) ----


def _sent_schema(inp=None):
    p, client = provider(reply(json.dumps(llm_output_json())))
    p.generate(inp or make_input(), timeout_s=30)
    return client.calls[-1]["config"].response_json_schema


def _schema_keywords(node):
    """Schema keywords used anywhere. Names inside `properties` are field names (e.g. `title`), not keywords."""
    if isinstance(node, dict):
        yield from node
        for k, v in node.items():
            for sub in (v.values() if k == "properties" else [v]):
                yield from _schema_keywords(sub)
    elif isinstance(node, list):
        for v in node:
            yield from _schema_keywords(v)


def test_sent_schema_is_lean():
    """Live 400 'too many states for serving': no array/number bounds, branches or references anywhere."""
    s = _sent_schema()
    used = set(_schema_keywords(s))
    banned = {"minItems", "maxItems", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "anyOf",
              "oneOf", "allOf", "format", "$ref", "$defs", "const", "additionalProperties", "title", "default",
              "minLength", "maxLength", "pattern"}
    assert not used & banned, used & banned
    assert used <= {"type", "properties", "required", "items", "enum", "description"}
    item = s["properties"]["suggestions"]["items"]["properties"]
    assert item["notes"]["type"] == ["array", "null"] and item["drumSteps"]["type"] == ["object", "null"]
    assert s["properties"]["schemaVersion"]["enum"] == [1]
    assert len(json.dumps(s)) < 2500  # the old contract-derived schema was 2741 characters


def test_schema_descriptions_carry_this_requests_limits():
    from uuid import uuid4

    s = _sent_schema()  # make_input(): loopSteps 32, candidateLayers ["bass"], no citations
    item = s["properties"]["suggestions"]["items"]["properties"]
    note = item["notes"]["items"]["properties"]
    assert "1 to 3" in s["properties"]["suggestions"]["description"]
    assert "32-step loop" in item["notes"]["description"] and "0-31" in note["startStep"]["description"]
    assert "<= 32" in note["lengthSteps"]["description"]
    assert "0-127" in note["pitch"]["description"] and "1-127" in note["velocity"]["description"]
    assert all("0-15" in lane["description"] for lane in item["drumSteps"]["properties"].values())
    assert ("1-8" in item["title"]["description"] and "1-20" in item["plainDescription"]["description"]
            and "1-60" in item["rationale"]["description"])
    assert "empty" in item["citedDecisionIds"]["description"]

    inp = make_input()
    c = inp.constraints.model_copy(update={
        "loop_steps": 64, "forced_layer": "melody", "allowed_citation_ids": [uuid4(), uuid4()],
    })
    s = _sent_schema(inp.model_copy(update={"constraints": c}))
    item = s["properties"]["suggestions"]["items"]["properties"]
    assert s["properties"]["targetLayer"]["enum"] == ["melody"] and item["layer"]["enum"] == ["melody"]
    assert "0-63" in item["notes"]["items"]["properties"]["startStep"]["description"]
    cited = item["citedDecisionIds"]
    assert "0 to 2 ids" in cited["description"] and cited["items"] == {"type": "string"}  # ids stay in the input


def _fits(value, schema, path="$"):
    """Tiny JSON-schema check for the keywords the lean schema uses (jsonschema is not installed).

    Stricter than JSON Schema on one point: keys not declared in `properties` fail. That keeps the schema's
    property names in step with the contract.
    """
    kinds = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
    py = {"object": dict, "array": list, "string": str, "integer": int, "null": type(None)}
    kind = next((k for k in kinds if isinstance(value, py[k]) and not isinstance(value, bool)), None)
    assert kind, f"{path}: {value!r} is not {kinds}"
    if "enum" in schema:
        assert value in schema["enum"], f"{path}: {value!r} not in {schema['enum']}"
    if kind == "object":
        props = schema["properties"]
        assert set(value) <= set(props), f"{path}: undeclared {set(value) - set(props)}"
        assert set(schema["required"]) <= set(value), f"{path}: missing {set(schema['required']) - set(value)}"
        for k, v in value.items():
            _fits(v, props[k], f"{path}.{k}")
    elif kind == "array":
        for i, v in enumerate(value):
            _fits(v, schema["items"], f"{path}[{i}]")


def test_valid_contract_output_fits_the_lean_schema():
    from app.ai.providers.gemini_schema import build_response_schema
    from app.schemas.ai import LAYERS

    drums = llm_output_json()
    notes = llm_output_json()
    notes["targetLayer"] = "bass"
    notes["suggestions"][0].update(layer="bass", drumSteps=None, notes=[
        {"pitch": 36, "startStep": 0, "lengthSteps": 4, "velocity": 96},
        {"pitch": 43, "startStep": 8, "lengthSteps": 2, "velocity": 80},
    ])
    schema = build_response_schema(make_input().constraints.model_copy(update={"candidate_layers": list(LAYERS)}))
    for out in (drums, notes):
        LlmOutput.model_validate(out)  # valid for the contract ...
        _fits(out, schema)  # ... and for the schema Gemini gets
    with pytest.raises(AssertionError):  # the checker itself is not a no-op
        _fits({**drums, "extra": 1}, schema)
    with pytest.raises(AssertionError):
        _fits({k: v for k, v in notes.items() if k != "schemaVersion"}, schema)


def test_too_many_states_400_is_retried_once_without_thinking_and_reports_the_reason():
    """Live: 400 'schema produces a constraint that has too many states'. Plain mode keeps the same schema."""
    msg = "The specified schema produces a constraint that has too many states for serving."
    p, client = provider(_err400(msg))
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=30)
    first, second = (c["config"] for c in client.calls)
    assert first.response_json_schema == second.response_json_schema
    assert first.thinking_config is not None and second.thinking_config is None
    assert ei.value.cause == FallbackCause.network_error and f"google: {msg}" in ei.value.details


class FailThenOk(FakeClient):
    """Raises `error` for the first `fails` calls, then returns the reply."""

    def __init__(self, error, ok, fails=1):
        super().__init__(ok)
        self.error, self.fails = error, fails

    def generate_content(self, **kw):
        self.calls.append(kw)
        if len(self.calls) <= self.fails:
            raise self.error
        return self.result


@pytest.fixture
def pauses(monkeypatch):
    waited = []
    monkeypatch.setattr(gemini_module, "_pause", waited.append)
    return waited


def test_503_is_retried_once_after_a_short_pause(pauses):
    err = genai_errors.ServerError(503, {"error": {"message": "busy", "status": "UNAVAILABLE"}})
    client = FailThenOk(err, reply(json.dumps(llm_output_json())))
    p = GeminiProvider(api_key=KEY, model="m", client=client)
    assert p.generate(make_input(), timeout_s=30).output is not None
    assert len(client.calls) == 2 and pauses == [gemini_module.UNAVAILABLE_RETRY_DELAY_S]
    assert client.calls[1]["config"].http_options.timeout <= 30_000  # same total budget


def test_503_twice_gives_network_error_after_exactly_two_calls(pauses):
    err = genai_errors.ServerError(503, {"error": {"message": "busy", "status": "UNAVAILABLE"}})
    client = FailThenOk(err, reply(json.dumps(llm_output_json())), fails=5)
    p = GeminiProvider(api_key=KEY, model="m", client=client)
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=30)
    assert ei.value.cause == FallbackCause.network_error and len(client.calls) == 2 and len(pauses) == 1


def test_503_is_not_retried_when_too_little_time_is_left(pauses):
    err = genai_errors.ServerError(503, {"error": {"message": "busy"}})
    client = FailThenOk(err, reply(json.dumps(llm_output_json())))
    p = GeminiProvider(api_key=KEY, model="m", client=client)
    with pytest.raises(ProviderError):
        p.generate(make_input(), timeout_s=3)
    assert len(client.calls) == 1 and pauses == []


def test_other_server_errors_are_not_retried(pauses):
    client = FailThenOk(genai_errors.ServerError(500, {"error": {"message": "x"}}), reply("{}"))
    with pytest.raises(ProviderError):
        GeminiProvider(api_key=KEY, model="m", client=client).generate(make_input(), timeout_s=30)
    assert len(client.calls) == 1 and pauses == []


def test_ai_timeout_default_is_1000_seconds():
    from app.config import Settings

    assert Settings().ai_timeout_seconds == 1000


# ---- live-debugging fixes: schema property names, 400 fallback, deadline clamp, safe error logging ----


def _walk(node, path=""):
    if isinstance(node, dict):
        yield path, node
        for k, v in node.items():
            yield from _walk(v, f"{path}.{k}")
    elif isinstance(node, list):
        for i, v in enumerate(node):
            yield from _walk(v, f"{path}[{i}]")


def test_every_object_requires_exactly_its_declared_properties():
    """Live 400: 'requires unspecified property title'. Also: no optional properties (they add states)."""
    schema = _sent_schema()
    objects = [(path, node) for path, node in _walk(schema) if "properties" in node and "type" in node]
    assert len(objects) == 4  # root, suggestion, note, drumSteps
    for path, node in objects:
        assert node["required"] == list(node["properties"]), path
    assert "title" in schema["properties"]["suggestions"]["items"]["properties"]


def test_deadline_sent_to_google_is_clamped_and_warned_once(caplog, monkeypatch):
    monkeypatch.setattr(gemini_module, "_warned_clamp", False)
    caplog.set_level(logging.WARNING)
    p, client = provider(reply(json.dumps(llm_output_json())))
    p.generate(make_input(), timeout_s=1000)
    p.generate(make_input(), timeout_s=1000)
    sent = [c["config"].http_options.timeout for c in client.calls]
    assert sent == [int(gemini_module.MAX_SERVER_DEADLINE_S * 1000)] * 2
    assert caplog.text.count("Google gets a") == 1


def test_deadline_below_the_cap_is_sent_unchanged():
    p, client = provider(reply(json.dumps(llm_output_json())))
    p.generate(make_input(), timeout_s=30)
    assert client.calls[0]["config"].http_options.timeout == 30_000


def test_google_error_message_is_logged_scrubbed_and_truncated_and_code_is_kept(caplog):
    caplog.set_level(logging.WARNING)
    msg = f"quota problem {KEY} " + "x" * 600
    p, _ = provider(genai_errors.ClientError(403, {"error": {"message": msg, "status": "PERMISSION_DENIED"}}))
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=1)
    assert "quota problem ***" in caplog.text and KEY not in caplog.text
    assert "x" * 300 not in caplog.text
    assert ei.value.details[0] == "gemini_error: 403 PERMISSION_DENIED"
    assert ei.value.details[1].startswith("google: quota problem ***") and len(ei.value.details[1]) <= 320
    assert KEY not in " ".join(ei.value.details)


def test_google_message_that_echoes_the_prompt_is_not_logged(caplog):
    caplog.set_level(logging.WARNING)
    inp = make_input()
    user = p_user = None
    r = lambda i: RenderedPrompt(system="SYS", user="the secret melody request text for this user", max_output_tokens=9)
    echo = "Invalid value near: the secret melody request text for this user"
    p, _ = provider(genai_errors.ClientError(400, {"error": {"message": echo, "status": "INVALID_ARGUMENT"}}), render=r)
    with pytest.raises(ProviderError):
        p.generate(inp, timeout_s=1)
    assert "secret melody" not in caplog.text
    assert "code=400" in caplog.text

# ---- plain mode after a 400 (live: every real request failed with 400 INVALID_ARGUMENT) ----


def _err400(msg="Request contains an invalid argument.", status="INVALID_ARGUMENT"):
    return genai_errors.ClientError(400, {"error": {"message": msg, "status": status}})


def test_400_retries_once_in_plain_mode_and_remembers_it(caplog):
    caplog.set_level(logging.WARNING)
    client = FailThenOk(_err400("weird schema thing"), reply(json.dumps(llm_output_json())))
    p = GeminiProvider(api_key=KEY, model="m", client=client, thinking="low")
    assert p.generate(make_input(), timeout_s=300).output is not None
    first, second = (c["config"] for c in client.calls)
    assert first.thinking_config is not None and second.thinking_config is None
    assert first.response_json_schema == second.response_json_schema  # plain mode only drops thinking
    assert second.http_options.timeout == int(gemini_module.PLAIN_DEADLINE_S * 1000)
    p.generate(make_input(), timeout_s=300)  # remembered: straight to plain mode
    assert len(client.calls) == 3 and client.calls[2]["config"].thinking_config is None
    assert caplog.text.count("plain mode worked") == 1 and "weird schema thing" in caplog.text


def test_plain_mode_deadline_never_exceeds_the_remaining_budget():
    client = FailThenOk(_err400(), reply(json.dumps(llm_output_json())))
    GeminiProvider(api_key=KEY, model="m", client=client).generate(make_input(), timeout_s=30)
    assert client.calls[1]["config"].http_options.timeout <= 30_000


@pytest.mark.parametrize("msg", ["API key not valid. Please pass a valid API key.", "API_KEY_INVALID"])
def test_invalid_api_key_400_is_not_retried_and_is_flagged(msg):
    p, client = provider(_err400(msg))
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=30)
    assert len(client.calls) == 1 and "api_key_invalid" in ei.value.details


def test_second_400_in_plain_mode_gives_network_error_with_the_reason():
    p, client = provider(_err400("field x is bad"))
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=30)
    assert len(client.calls) == 2 and ei.value.cause == FallbackCause.network_error
    assert "gemini_error: 400 INVALID_ARGUMENT" in ei.value.details and "google: field x is bad" in ei.value.details
    assert p._plain is False  # plain mode is remembered only after it works


def test_400_with_a_non_argument_status_is_not_retried():
    p, client = provider(_err400("region", status="FAILED_PRECONDITION"))
    with pytest.raises(ProviderError):
        p.generate(make_input(), timeout_s=30)
    assert len(client.calls) == 1


def test_reason_that_echoes_the_input_json_is_dropped_from_details_and_logs(caplog):
    caplog.set_level(logging.WARNING)
    inp = make_input()
    piece = inp.model_dump_json(by_alias=True)[20:75]  # 55 chars of our own input
    p, _ = provider(_err400(f"bad near {piece}"))
    with pytest.raises(ProviderError) as ei:
        p.generate(inp, timeout_s=30)
    assert not any(d.startswith("google:") for d in ei.value.details)
    assert piece not in caplog.text


def test_short_overlap_with_the_prompt_is_not_treated_as_an_echo():
    p, _ = provider(_err400("field schemaVersion is bad"))
    with pytest.raises(ProviderError) as ei:
        p.generate(make_input(), timeout_s=30)
    assert "google: field schemaVersion is bad" in ei.value.details