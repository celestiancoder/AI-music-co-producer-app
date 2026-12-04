# Running the stack with Docker Compose

## Start everything (one command)

```
docker compose up --build
```

This starts `postgres` (localhost:5432) and `api` (http://localhost:8000, health at `/api/v1/health`).
The api reads `backend/.env`. Compose waits for the Postgres healthcheck before starting the api.

## Which database does the api use?

- **Supabase (default):** `DATABASE_URL` in `backend/.env` is used as is.
- **Compose Postgres:** add the override file:

  ```
  docker compose -f docker-compose.yml -f docker-compose.local-db.yml up --build
  ```

  This sets `DATABASE_URL=postgresql+psycopg://coproducer:coproducer_dev@postgres:5432/coproducer`.
  Change the defaults with `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT` in your shell.

## Database migrations

The api image contains `alembic.ini` and `alembic/`. To apply migrations to the database in `DATABASE_URL`:

```
docker compose run --rm --no-deps api alembic upgrade head
```

Check the migration files without connecting to a database: `docker compose run --rm --no-deps api alembic heads`.

## Backend tests

The pytest suite needs only Postgres: `docker compose up -d postgres`, then `cd backend; pytest`.
From the host, the URL is `postgresql+psycopg://coproducer:coproducer_dev@127.0.0.1:5432/coproducer`.
Use `127.0.0.1`, not `localhost`: on Windows `localhost` tries IPv6 (`::1`) first, which the Compose port
does not listen on, and every new connection then waits for the full connect timeout.

## Optional frontend dev server

```
docker compose --profile frontend up
```

Serves Vite on http://localhost:5173. You can also run `npm run dev` in `frontend/` directly.

## Notes

- Ports are bound to 127.0.0.1 only.
- The compose file never contains real secrets. The Postgres password above is a local development default.
- Data persists in the `pgdata` volume. Reset with `docker compose down -v`.
