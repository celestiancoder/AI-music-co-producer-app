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

## Loaders

- Frontend: `loadVectors('file-name')` in `frontend/src/test/vectors.ts`.
- Backend: the `load_vectors` fixture in `backend/tests/conftest.py`.

Both take the file name without `.json` and return the list of vectors.
