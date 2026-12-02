"""AI schemas (task 25.1). Covers Req 7.7, 8.15, 10.11, 22.8. No database needed."""

import copy
import uuid

import pytest
from pydantic import ValidationError

from app.config import Settings
from app.main import create_app
from app.schemas.ai import (
    AiRecommendRequest,
    AiRecommendResponse,
    AiRefineRequest,
    CompositionSnapshot,
    FallbackCause,
    LlmInput,
    LlmOutput,
    Suggestion,
)


def snapshot_json() -> dict:
    return {
        "snapshotVersion": 1,
        "bpm": 120,
        "key": 0,
        "scale": "major",
        "loopBars": 2,
        "tracks": [
            {"type": "drums", "noteCount": 0, "lowestPitch": None, "highestPitch": None,
             "avgVelocity": None, "notesPerBar": 0},
            {"type": "chords", "noteCount": 6, "lowestPitch": 48, "highestPitch": 67,
             "avgVelocity": 90, "notesPerBar": 3},
        ],
        "chordsPerBar": [["C"], ["F"]],
        "drumSteps": {"kick": [0, 8, 16], "snare": [4], "closed_hat": [], "open_hat": []},
        "missingLayers": ["bass", "melody"],
    }


def suggestion_json() -> dict:
    return {
        "id": str(uuid.uuid4()),
        "layer": "bass",
        "title": "Bass that follows your chords",
        "plainDescription": "A low line on the root of each chord.",
        "rationale": "Your chords are in C major at 120 BPM but there is no bass.",
        "citedDecisionIds": [],
        "pattern": {"kind": "notes", "notes": [
            {"pitch": 36, "startTick": 0, "durationTick": 480, "velocity": 90}]},
        "provider": "rule_based",
    }


def test_valid_snapshot_round_trips_camel_case():
    snap = CompositionSnapshot.model_validate(snapshot_json())
    assert snap.loop_bars == 2
    assert snap.model_dump(by_alias=True, mode="json") == snapshot_json()


@pytest.mark.parametrize(
    "mutate",
    [
        lambda s: s.update(snapshotVersion=2),
        lambda s: s.update(bpm=39),
        lambda s: s.update(key=12),
        lambda s: s.update(scale="dorian"),
        lambda s: s.update(loopBars=9),
        lambda s: s.update(chordsPerBar=[["C"]]),
        lambda s: s["tracks"][0].update(lowestPitch=10),
        lambda s: s["tracks"][1].update(lowestPitch=None),
        lambda s: s["tracks"].extend(copy.deepcopy(s["tracks"]) * 8),
        lambda s: s["drumSteps"].update(kick=[8, 0]),
        lambda s: s["drumSteps"].update(kick=[0, 0]),
        lambda s: s["drumSteps"].update(kick=[32]),
        lambda s: s.update(missingLayers=["bass", "bass"]),
        lambda s: s["tracks"][0].update(name="Secret"),
    ],
)
def test_invalid_snapshot_rejected(mutate):
    data = snapshot_json()
    mutate(data)
    with pytest.raises(ValidationError):
        CompositionSnapshot.model_validate(data)


def test_extra_field_rejected_on_request_and_llm_models():
    with pytest.raises(ValidationError):
        AiRecommendRequest.model_validate({"snapshot": snapshot_json(), "userId": "x"})
    with pytest.raises(ValidationError):
        LlmOutput.model_validate({"schemaVersion": 1, "targetLayer": "bass", "suggestions": [], "extra": 1})


@pytest.mark.parametrize("instruction,ok", [("", False), ("a", True), ("x" * 200, True), ("x" * 201, False)])
def test_refine_instruction_length(instruction, ok):
    body = {"snapshot": snapshot_json(), "baseSuggestion": suggestion_json(), "instruction": instruction}
    if ok:
        AiRefineRequest.model_validate(body)
    else:
        with pytest.raises(ValidationError):
            AiRefineRequest.model_validate(body)


def test_long_text_does_not_fail_suggestion_or_response():
    s = suggestion_json()
    s["title"] = "word " * 30
    s["rationale"] = ""
    Suggestion.model_validate(s)
    resp = AiRecommendResponse.model_validate({
        "requestId": str(uuid.uuid4()), "provider": "rule_based", "targetLayer": "bass",
        "suggestions": [s],
        "notices": [{"code": "fallback", "cause": "timeout", "message": "Used built-in ideas."}],
    })
    assert resp.notices[0].cause is FallbackCause.timeout
    assert resp.model_dump(by_alias=True, mode="json")["promptVersion"] is None


def llm_output_json() -> dict:
    return {
        "schemaVersion": 1,
        "targetLayer": "drums",
        "suggestions": [{
            "layer": "drums", "title": "Steady beat", "plainDescription": "A simple kick and snare.",
            "rationale": "At 120 BPM a steady beat fits.",
            "citedDecisionIds": [],
            "notes": None,
            "drumSteps": {"kick": [0, 8], "snare": [4, 12], "closed_hat": [], "open_hat": []},
        }],
    }


def test_llm_output_accepts_valid_and_rejects_wrong_type():
    out = LlmOutput.model_validate(llm_output_json())
    assert out.suggestions[0].drum_steps.kick == [0, 8]
    bad = llm_output_json()
    bad["suggestions"][0]["notes"] = [{"pitch": "high", "startStep": 0, "lengthSteps": 1, "velocity": 90}]
    with pytest.raises(ValidationError):
        LlmOutput.model_validate(bad)


def test_llm_input_task_refine_needs_refinement():
    data = {
        "schemaVersion": 1, "task": "refine", "snapshot": snapshot_json(),
        "memory": {"countsByLayer": {}, "featureStats": {}, "recent": []},
        "constraints": {"loopSteps": 32, "candidateLayers": ["bass"], "blockedFeatures": {},
                        "allowedCitationIds": []},
    }
    with pytest.raises(ValidationError):
        LlmInput.model_validate(data)
    data["task"] = "recommend"
    assert LlmInput.model_validate(data).constraints.max_title_words == 8


def test_openapi_contains_ai_components():
    schemas = create_app(Settings()).openapi()["components"]["schemas"]
    for name in ("CompositionSnapshot", "LlmInput", "LlmOutput", "LlmSuggestion", "LlmNote", "LlmDrumSteps",
                 "Constraints", "MemoryForLlm", "Suggestion", "AiRecommendRequest", "AiRefineRequest",
                 "AiFeedbackRequest", "AiRecommendResponse", "FallbackCause", "DecisionMemorySummary",
                 "PatternFeatures", "NotesPattern", "DrumsPattern"):
        assert name in schemas, name
    assert "description" in schemas["LlmNote"]["properties"]["startStep"]
