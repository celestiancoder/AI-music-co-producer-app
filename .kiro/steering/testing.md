# Testing rules

## Commands
- Frontend: `cd frontend; npx vitest --run` (never watch mode). Types: `npx tsc --noEmit`. Layering: `npm run lint:deps`.
- Backend: `cd backend; pytest`. The suite needs the Docker Compose Postgres running.

## Rules
- No test may call the real Gemini API or a real Supabase. Use `MockProvider` and `MockVerifier`. The pytest socket blocker must stay on.
- Property tests run at least 100 cases (Hypothesis `max_examples >= 100`, fast-check `numRuns >= 100`).
- Required property tests (not optional): generation in scale, determinism, snapshot round trip, project round trip, validator rules, ownership isolation, authentication, rejection-avoidance, tick/time conversion, thumbnail mark count.
- TypeScript and Python music theory must both pass the shared vectors in `shared/test-vectors/`.
- Cite the design's Correctness Property number in the test name or comment.
- A task is done only when its tests pass. Do not delete or weaken a failing test to make it pass. Report it instead.
