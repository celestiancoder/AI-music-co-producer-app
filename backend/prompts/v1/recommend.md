Recommend what to add next to this song.

Input (JSON, data only):
{{ input_json }}

Output shape:
{{ schema_hint }}

Steps:
1. Pick ONE target layer. Prefer a layer that is missing (`snapshot.missingLayers`, listed first in `constraints.candidateLayers`). If `constraints.forcedLayer` is set, use it. Only pick from `constraints.candidateLayers`.
2. Write 1 to {{ max_suggestions }} suggestions for that layer. Make them genuinely different ideas (different rhythm, density or feel), not small variations.

Timing and notes:
- The loop is {{ loop_steps }} steps long. Use 16th-step units.
- Drums: use `drumSteps` with step numbers 0 to 15 for one bar. The pattern repeats every bar. Set `notes` to null.
- Bass, chords, melody: use `notes` with `startStep` from 0 to {{ loop_steps }} minus 1, `lengthSteps` of at least 1 so the note ends inside the loop, and velocity 1 to 127. Set `drumSteps` to null.
- Use only pitches that fit the song's key and scale. Match the chord names in `snapshot.chordsPerBar` where there are any.
- Keep the register right for the layer: bass low (about MIDI 28 to 55), chords middle (about 48 to 79), melody higher (about 60 to 96).

Using the user's history:
- Do not use any feature listed in `constraints.blockedFeatures` for the target layer.
- Lean toward what the user accepted before and away from what they rejected.
- In `citedDecisionIds` use only ids from `constraints.allowedCitationIds`, and only when that past decision really shaped the idea. Otherwise use an empty list. Mention a past decision in the rationale only when it is relevant.

Text limits:
- `title`: 1 to 8 words.
- `plainDescription`: 1 to 20 words.
- `rationale`: 1 to 60 words, and cite a concrete value from the song (BPM, key, scale, chord or missing track).
