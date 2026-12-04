import sys, time
from google.genai import errors, types
from app.config import Settings
from app.ai.providers.gemini import create_provider
from app.ai.providers.gemini_schema import base_schema, build_response_schema
from app.schemas.ai import CompositionSnapshot, Constraints, LlmInput, MemoryForLlm

s = Settings()
print("timeout", s.ai_timeout_seconds, "thinking", s.gemini_thinking, "model", s.gemini_model)
p = create_provider(s)
bars = 4
snap = CompositionSnapshot.model_validate({
    "snapshotVersion": 1, "bpm": 120, "key": 0, "scale": "major", "loopBars": bars,
    "tracks": [{"type": t, "noteCount": 8, "lowestPitch": 40, "highestPitch": 70, "avgVelocity": 90, "notesPerBar": 2.0} for t in ("drums", "chords")],
    "chordsPerBar": [["C"], ["F"], ["G"], ["C"]],
    "drumSteps": {"kick": [0, 8], "snare": [4, 12], "closed_hat": [], "open_hat": []},
    "missingLayers": ["bass", "melody"],
})
inp = LlmInput(schema_version=1, task="recommend", snapshot=snap,
               memory=MemoryForLlm(counts_by_layer={}, feature_stats={}, recent=[]),
               constraints=Constraints(loop_steps=64, candidate_layers=["bass", "melody"], forced_layer=None,
                                       blocked_features={}, allowed_citation_ids=[]))
prompt = p._render(inp)
client = p._get_client()
tight = build_response_schema(inp.constraints)
base = base_schema()


def run(label, timeout, schema, thinking):
    cfg = p.build_config(prompt, timeout, with_thinking=thinking, schema=schema)
    t = time.monotonic()
    try:
        r = client.models.generate_content(model=p.model, contents=prompt.user, config=cfg)
        u = r.usage_metadata
        print(label, "OK", int((time.monotonic() - t) * 1000), "ms", u.prompt_token_count, u.candidates_token_count)
    except errors.APIError as e:
        msg = str(getattr(e, "message", e)).replace(s.gemini_api_key, "***")[:300]
        print(label, "FAIL", e.code, e.status, msg)


for spec in sys.argv[1:]:
    to, sch, th = spec.split(",")
    run(spec, int(to), tight if sch == "tight" else base, th == "think")
