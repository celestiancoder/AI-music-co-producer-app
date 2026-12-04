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
4. Contract test: the backend OpenAPI schema is exported and turned into types in a temp
   folder. It fails if that differs from `frontend/src/api/generated/schema.d.ts`.
   Fix by running `npm run gen:api` in `frontend/` with the API running.

At the end it prints PASS or FAIL per step and exits non-zero if any step failed. Failing
test names are listed in each step's output above the summary.
