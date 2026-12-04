"""Few-shot prompt examples must stay valid against the LLM contract (Req 10.12, 22.9)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml

from app.schemas.ai import LlmInput, LlmOutput

PROMPTS = Path(__file__).resolve().parents[1] / "prompts" / "v1"
FEWSHOT = PROMPTS / "fewshot"
NAMES = ["drums", "bass"]


def _load(name: str) -> dict:
    return json.loads((FEWSHOT / name).read_text(encoding="utf-8"))


@pytest.mark.parametrize("name", NAMES)
def test_fewshot_input_is_valid_llm_input(name: str) -> None:
    LlmInput.model_validate(_load(f"{name}.input.json"))


@pytest.mark.parametrize("name", NAMES)
def test_fewshot_output_is_valid_llm_output(name: str) -> None:
    out = LlmOutput.model_validate(_load(f"{name}.output.json"))
    inp = LlmInput.model_validate(_load(f"{name}.input.json"))
    assert out.target_layer == name
    assert out.target_layer in inp.constraints.candidate_layers
    allowed = set(inp.constraints.allowed_citation_ids)
    for s in out.suggestions:
        assert s.layer == out.target_layer
        assert set(s.cited_decision_ids) <= allowed
        assert (s.notes is None) != (s.drum_steps is None)


def test_params_yaml_has_expected_keys() -> None:
    params = yaml.safe_load((PROMPTS / "params.yaml").read_text(encoding="utf-8"))
    assert params["response_mime_type"] == "application/json"
    assert 0 <= params["temperature"] <= 2
    assert 0 < params["top_p"] <= 1
    assert params["max_output_tokens"] > 0
