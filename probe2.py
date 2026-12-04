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


import copy
import app.ai.providers.gemini as g
g.MAX_SERVER_DEADLINE_S = 5000.0
def variant(name):
    sc = copy.deepcopy(tight)
    sp = sc["properties"]["suggestions"]["items"]["properties"]
    if name == "nonotecap":
        next(x for x in sp["notes"]["anyOf"] if x.get("type") == "array").pop("maxItems")
    if name == "nodrumcap":
        d = next(x for x in sp["drumSteps"]["anyOf"] if x.get("type") == "object")
        for l in d["properties"].values(): l.pop("maxItems")
    if name == "nonumbounds":
        n = next(x for x in sp["notes"]["anyOf"] if x.get("type") == "array")["items"]["properties"]
        for v in n.values(): v.pop("minimum", None); v.pop("maximum", None)
    return sc
for spec in sys.argv[1:]:
    kind, to = spec.split(",")
    sc = base if kind == "base" else variant(kind)
    run(spec, int(to), sc, True)
