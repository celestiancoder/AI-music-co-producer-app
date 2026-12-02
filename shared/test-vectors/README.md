# Shared test vectors

JSON files read by BOTH the TypeScript (Vitest) and Python (pytest) test suites, so the two music theory libraries must agree (Requirement 9.11, Property 28).

## File format

Each `*.json` file is an object with a `vectors` array. Each vector has:

| Field      | Meaning                                              |
| ---------- | ---------------------------------------------------- |
| `name`     | Unique, readable label shown in test failures        |
| `input`    | Arguments for the function under test (any JSON)     |
| `expected` | The exact result both languages must produce         |

```json
{
  "description": "What this file covers",
  "vectors": [
    { "name": "C is in C major", "input": { "pitch": 60, "key": 0, "scale": "major" }, "expected": true }
  ]
}
```

Use camelCase keys. Time values are in ticks (480 per quarter note).

A vector may add `"required": false` to mark it informational (another language need not match it).

## Files

| File               | Content                                                                 | Required |
| ------------------ | ----------------------------------------------------------------------- | -------- |
| `prng.json`        | First 20 `next()` floats of `createRng(seed)` for seeds 0, 1, 42, 12345, 4294967295 | yes |
| `in_scale.json`    | Per (key, scale) the in-scale pitch classes (check pitches 0..127 via `pitch % 12`), plus single `{pitch, key, scale}` checks | yes |
| `chords.json`      | Diatonic triad (`root`, `quality`, `tones`, `name`) for degrees 0..6, 12 keys x 2 scales | yes |
| `detect.json`      | `detectChordsPerBar` for `{key, scale, bars, notes[{pitch,startTick,durationTick}]}`, expected chord names per bar | yes |
| `progression.json` | `generateProgression` output for explicit params (informational)        | no       |
| `bass.json`        | `generateBassline` output for explicit params, no chords (informational) | no      |
| `sample.json`      | Tiny file used by the loader tests                                       | yes      |

## Regenerating

The numbers come from the TypeScript implementation. Never hand-edit them. From `frontend/`:

```
npm run gen:vectors
```

This runs `frontend/scripts/gen-vectors.mjs`, which rewrites the six generated files. The TypeScript parity test is `frontend/src/theory/vectors.parity.test.ts` (Property 28).

## Loaders

- Frontend: `loadVectors('file-name')` in `frontend/src/test/vectors.ts`.
- Backend: the `load_vectors` fixture in `backend/tests/conftest.py`.

Both take the file name without `.json` and return the list of vectors.
