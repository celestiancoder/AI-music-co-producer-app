# Tech rules: AI Music Co-Producer

## Stack
- Frontend: React, TypeScript (strict), Vite, Zustand + Immer, Tone.js, Supabase JS (auth only), openapi-fetch. Tests: Vitest, fast-check.
- Backend: Python, FastAPI (synchronous routes), Pydantic v2, SQLAlchemy 2, psycopg 3, Alembic. Tests: pytest, Hypothesis.
- LLM: Google Gemini through the `google-genai` SDK, server-side only.

## Rules that are easy to break
- Time is stored in ticks (480 per quarter note), never seconds. Convert only at the audio boundary.
- `theory/` (Music_Theory_Library) imports no UI, audio, network, Supabase or store code.
- The Audio_Engine reads the Project_Store through selectors and never owns a copy of notes. It never calls store actions.
- Every Project change goes through a named store action. Never export or call raw `set`.
- Sounds are scheduled on the Tone.js Transport. Never trigger sounds from setTimeout, setInterval or React effects.
- The playhead is drawn with requestAnimationFrame and imperative drawing, not React state.
- Never render AI text as HTML. No `dangerouslySetInnerHTML`.
- Backend: the user id comes only from the verified token `sub`. Never read a user id from a body, query or header.
- Backend: every repository function takes `owner_id` and filters by it. Another user's project returns 404.
- The Gemini API key, database password and Supabase service-role key are server-side env vars only. Never log them or put them in `VITE_` variables.
- The LLM never touches the database or executes anything. Its output is accepted only as schema-valid structured output and then checked by the Suggestion_Validator.
- Rejection-avoidance (>= 2 rejections of a feature for a layer) is enforced in code after generation, not only in the prompt.
- The LLM works in 16th-step units. The server converts to ticks.
- Wire types come from the backend OpenAPI schema (`npm run gen:api`). Do not hand-write them.
- Do not edit files in `backend/prompts/`. The user owns them.

## Conventions
- Follow the folder layout in design.md. Respect the dependency rules (`npm run lint:deps`).
- JSON uses camelCase on the wire and snake_case in Python (Pydantic aliases).
- Errors use the single error envelope with a machine-readable code.
