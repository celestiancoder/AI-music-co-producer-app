# AI Music Co-Producer

A small browser studio where you write a short piece of music (drums, bass, chords, melody) and an AI co-producer suggests what to add next.

## What it is, and what it isn't

**It is:**
- A focused composition studio in the browser, with a piano roll, a drum grid and playback.
- A co-producer that reads your song (tempo, key, scale and every track) and your past choices, then proposes up to 3 explained ideas. Each idea has a plain title, a plain description and a small picture of the pattern.
- A memory: it records what you accepted, rejected, refined or changed, and uses that in later suggestions.

**It isn't a DAW.** There is no mixing, recording, plugins, mastering, sample upload, waveform editing, vocals or collaboration.

## 3-minute demo

1. Sign in with email, or press **Try as guest**. Open the demo project (see [Seed the demo project](#seed-the-demo-project)), or start with the starter project.
2. Press play (or Space) to hear the song.
3. Open the co-producer panel and press **Ask the co-producer**.
4. Press **Play** on a suggestion card to preview it. It plays over your song without changing it.
5. Press **Accept**, and the notes join your project. Or press **Refine**, type how the idea should change (for example "make it simpler"), and press **Send** to get a changed version.
6. Ask again. Suggestions now take your accepted and rejected choices into account.

Word list: [docs/glossary.md](docs/glossary.md).

**Supported browsers:** the latest stable desktop versions of Chrome, Edge and Firefox, on a screen of at least 1280 by 720. Safari and mobile layouts are not supported yet.

## Architecture summary

```
Browser (React + Tone.js) ──HTTPS + JWT──> Backend_API (FastAPI) ──SQL──> Database (Supabase Postgres)
        │                                        │  └─ AI_Orchestrator ──> Gemini (or rule-based fallback)
        └──── sign-in ────> Supabase_Auth <──────┘  (backend verifies the token only)
```

- **Frontend:** React, TypeScript, Vite. The song lives in a Zustand store, playback uses Tone.js. The browser talks to Supabase only for sign-in. Everything else goes through the Backend_API.
- **Backend_API:** one FastAPI service. It verifies the Supabase token, takes the user id only from the token's `sub` claim, and filters every query by owner. Another user's project looks like a 404.
- **Database:** Supabase Postgres, reached by SQLAlchemy through a normal connection string. Alembic creates the tables. Row Level Security is on for every table with no public policies, because only the backend connects.
- **Supabase_Auth:** email/password and anonymous guest sign-in. The backend checks tokens with the project's public keys (JWKS).
- **AI_Orchestrator:** builds the request from the song and the user's decision history, calls the model through a provider, then checks the result. Gemini output is accepted only if it matches the schema and passes the Suggestion_Validator. The model never touches the database. Repeated rejections of a feature are enforced in code after generation. Prompts live in [backend/prompts/v1/](backend/prompts/v1/README.md) and are owned by the user.
- **Fallback behavior:** if `GEMINI_API_KEY` or `GEMINI_MODEL` is missing, or Gemini times out, is rate limited, is blocked or returns invalid output, the orchestrator uses a built-in rule-based provider that needs no network. The response says which provider answered and why a fallback happened. Fallback answers are not cached and do not count toward the AI quota.

## Setup

You need: Docker Desktop, Node.js 20+, Python 3.12, and a free [Supabase](https://supabase.com) account. A [Gemini API key](https://aistudio.google.com/apikey) is optional (without it the app uses the rule-based provider).

Every environment variable is listed with a description in the example files. Copy them and fill in your own values. Never commit the real files.

| Copy this | To this | Holds |
| --- | --- | --- |
| [.env.example](.env.example) | `.env` (repo root) | Docker Compose Postgres port and local credentials |
| [backend/.env.example](backend/.env.example) | `backend/.env` | Database URL, Supabase keys, Gemini key, limits (secrets) |
| [frontend/.env.example](frontend/.env.example) | `frontend/.env.local` | Public Supabase URL and publishable key, API URL |

```powershell
Copy-Item .env.example .env
Copy-Item backend\.env.example backend\.env
Copy-Item frontend\.env.example frontend\.env.local
```

macOS/Linux: use `cp` instead of `Copy-Item`, and `/` instead of `\`.

### 1. Create and configure the Supabase project

1. In Supabase, create a new project. Save the database password somewhere safe.
2. **Authentication > Sign In / Providers:** keep Email enabled and turn on **Allow anonymous sign-ins**. Without this, the guest button fails.
3. **Project Settings > API:** copy the project URL and the publishable (anon) key.
   - `frontend/.env.local`: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.
   - `backend/.env`: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_JWKS_URL` (the project URL plus `/auth/v1/.well-known/jwks.json`). Keep `JWT_VERIFY_MODE=jwks`. Only an older project that uses a shared secret needs `JWT_VERIFY_MODE=hs256` and `SUPABASE_JWT_SECRET`.
4. Leave `SUPABASE_SERVICE_ROLE_KEY` empty. The app does not need it.
5. **Database connection** (see the next section) goes into `DATABASE_URL` in `backend/.env`.

Secret rules: the Gemini key, database password and JWT secret are backend-only. Never put them in a `VITE_` variable, because everything with that prefix is shipped to the browser. The frontend refuses to start if it finds one.

**Abuse note for guests:** anonymous sign-in has no CAPTCHA yet. CAPTCHA or other abuse protection is a P1 item (built only after all P0 work). Until then, the per-user AI limits protect your Gemini quota. Guests get lower limits (`AI_ANON_QUOTA_PER_MINUTE=3`, `AI_ANON_QUOTA_PER_DAY=20`) than registered users (10 per minute, 100 per day). Guests with no activity are removed by the cleanup command after `ANON_CLEANUP_AGE_DAYS`.

### 2. Pooler or direct connection

Use the **session pooler** string for `DATABASE_URL`. On the free tier the direct connection (`db.<ref>.supabase.co:5432`) is IPv6 only, and many home networks and hosts cannot reach it.

1. In Supabase, press **Connect** and copy the **Session pooler** string (port 5432, host `...pooler.supabase.com`).
2. Change the start to `postgresql+psycopg://` (the driver name is required) and keep SSL on:

```
DATABASE_URL=postgresql+psycopg://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require
DB_CONNECTION_MODE=session
```

| Mode | Port | Use it for |
| --- | --- | --- |
| `session` (recommended) | 5432 on the pooler | Running the API and Alembic migrations. Works over IPv4. |
| `direct` | 5432 on `db.<ref>` | Hosts with IPv6 or the paid IPv4 add-on. |
| `transaction` | 6543 on the pooler | Serverless or many short-lived containers. Turns off prepared statements. **Never run migrations through it.** |

Pool sizes (`DB_POOL_SIZE`, `DB_MAX_OVERFLOW`, `DB_POOL_TIMEOUT_SECONDS`) are in `backend/.env.example`. Keep them small on the free tier.

### 3. Add your Gemini key (optional)

In `backend/.env` set `AI_PROVIDER=gemini`, `GEMINI_API_KEY` and `GEMINI_MODEL`. Pick a current Flash model and check its free-tier limits. To run with no key at all, set `AI_PROVIDER=rule_based`.

### 4. Run the stack with Docker Compose

```powershell
docker compose up --build
```

This starts Postgres and the API at http://localhost:8000 (health check: `/api/v1/health`). The API reads `backend/.env` and uses your Supabase `DATABASE_URL`. To use the Compose Postgres instead:

```powershell
docker compose -f docker-compose.yml -f docker-compose.local-db.yml up --build
```

If port 5432 is already taken on your computer, set `POSTGRES_PORT` in the root `.env` (this repo's setup uses `POSTGRES_PORT=5433`). More Compose details: [README-docker.md](README-docker.md).

Create the tables (run once, and again after each new migration):

```powershell
docker compose run --rm --no-deps api alembic upgrade head
```

Or from a backend virtual environment:

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1          # macOS/Linux: source .venv/bin/activate
pip install -r requirements-dev.txt
alembic upgrade head
```

The migrations also turn on Row Level Security for each table. After migrating to Supabase you can confirm it in **Table Editor**: every table shows RLS enabled and no policies.

### 5. Run the frontend

```powershell
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. (`docker compose --profile frontend up` also works.) If the backend API changed, regenerate the typed client with `npm run gen:api` while the API is running. Do not edit `frontend/src/api/generated/` by hand.

### Seed the demo project

The seed command creates a ready-made demo project for one user. Run it from the repo checkout with the backend venv (the Docker image does not contain the `shared/` folder). It needs the user's id: sign in once, then copy the user UUID from Supabase **Authentication > Users**.

```powershell
cd backend
.\.venv\Scripts\Activate.ps1          # macOS/Linux: source .venv/bin/activate
python -m app.seed --owner <user-uuid>
```

## Tests

From the repo root, run everything:

```powershell
npm install --prefix frontend
npm test
```

It needs Docker running and `backend\.venv` created. It starts the Compose Postgres on `POSTGRES_PORT` (default 5433), then runs backend `pytest`, frontend Vitest, the layering check and the API contract check. Details: [TESTING.md](TESTING.md).

Single parts:

```powershell
docker compose up -d postgres
cd backend;  pytest                      # set $env:POSTGRES_PORT first if not 5432
cd frontend; npx vitest --run
cd frontend; npx tsc --noEmit
cd frontend; npm run lint:deps
```

Tests never call the real Gemini API or a real Supabase project. They use a mock AI provider and a mock token verifier, and the backend test run blocks network sockets.

## Good to know

- **Free-tier pause.** A free Supabase project pauses after about a week without activity. While paused, sign-in and saving fail (the studio shows a message and your open project stays editable and playable). Open the Supabase dashboard and press **Restore project**, then wait a few minutes.
- **Cold start.** If you deploy the API on a free host, the first request after idle can take 30 to 60 seconds while the container wakes up. Open the health URL a minute before a demo.
- **Deploying.** The deployed API reads all settings and secrets from the host's environment variables. Set `ALLOWED_ORIGINS` to your frontend's exact address (`*` is rejected), and run `alembic upgrade head` once against the Supabase session pooler string.
- **Time units.** Time is stored in ticks (480 per quarter note). Seconds appear only at the audio boundary.

## Links

- [docs/glossary.md](docs/glossary.md): terms used in the code and docs
- [TESTING.md](TESTING.md): how to run all tests
- [backend/prompts/v1/README.md](backend/prompts/v1/README.md): the AI prompts and their parameters
- [README-docker.md](README-docker.md): Docker Compose details
- Spec: `.kiro/specs/ai-music-co-producer/`
