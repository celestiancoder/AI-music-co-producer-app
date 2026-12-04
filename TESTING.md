# Running all tests

From the repo root:

```
npm test
```

(Needs Docker running, `backend\.venv` created, and `npm install` done in `frontend/`.)

It runs four steps and keeps going after a failure:

1. Backend `pytest` against the Docker Compose Postgres. The script starts it with
   `docker compose up -d postgres` and waits until it is healthy. The port comes from
   `POSTGRES_PORT` in the root `.env` (default 5433). Skipped database tests count as a failure.
2. Frontend Vitest (`vitest --run`).
3. Frontend `lint:deps` (layering rules).
4. Contract test (see below).

At the end it prints PASS or FAIL per step and exits non-zero if any step failed. Failing
test names are listed in each step's output above the summary.

## Contract test (OpenAPI to TypeScript types)

The frontend's wire types in `frontend/src/api/generated/schema.d.ts` are generated from the
backend OpenAPI schema. This test checks that the committed file is still up to date
(Req 18.12). Run it on its own from `frontend/`:

```
npm run test:contract
```

(Needs `backend\.venv` and `npm install` in `frontend/`. No server, database or network.)

It runs `frontend/scripts/check-api.mjs`, which the root `npm test` also uses:

1. Exports the OpenAPI schema with `backend/scripts/export_openapi.py` into a temp folder,
   without starting the server.
2. Generates types from it with `openapi-typescript` into the same temp folder.
3. Compares them with the committed `schema.d.ts` (line endings ignored) and prints the
   first differing line if they differ. The committed file is never written.

Exit code 0 means the types match, 1 means `schema.d.ts` is out of date, and 2 means the export
or generation step failed. To fix a mismatch, start the API and run `npm run gen:api` in
`frontend/`, then commit the new `schema.d.ts`.

To compare against another file instead of the committed one, pass its path:
`npm run test:contract -- path\to\other.d.ts`.
