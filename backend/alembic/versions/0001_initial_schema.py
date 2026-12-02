"""initial schema: projects, decision_records, ai_request_logs, ai_response_cache

Revision ID: 0001
Revises:
"""
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

TABLES = ["projects", "decision_records", "ai_request_logs", "ai_response_cache"]


def upgrade() -> None:
    # owner_id is a plain uuid with no FK into auth.* (portable, Req 20.11).
    op.execute(
        """
        CREATE TABLE public.projects (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          owner_id uuid NOT NULL,
          name text NOT NULL,
          document jsonb NOT NULL,
          schema_version integer NOT NULL,
          revision integer NOT NULL DEFAULT 1,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT projects_name_length_ck CHECK (char_length(name) BETWEEN 1 AND 100)
        )
        """
    )
    op.execute("CREATE UNIQUE INDEX projects_owner_name_uq ON public.projects (owner_id, lower(name))")
    op.execute("CREATE INDEX projects_owner_updated_idx ON public.projects (owner_id, updated_at DESC)")

    op.execute(
        """
        CREATE TABLE public.decision_records (
          id uuid PRIMARY KEY,
          project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
          owner_id uuid NOT NULL,
          suggestion_id text NOT NULL,
          layer text NOT NULL,
          outcome text NOT NULL,
          provider text NOT NULL,
          features jsonb NOT NULL,
          cited_decision_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
          edit_summary jsonb,
          created_at timestamptz NOT NULL
        )
        """
    )
    op.execute(
        "CREATE INDEX decisions_project_idx ON public.decision_records "
        "(owner_id, project_id, created_at DESC)"
    )

    op.execute(
        """
        CREATE TABLE public.ai_request_logs (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          owner_id uuid NOT NULL,
          project_id uuid,
          kind text NOT NULL,
          prompt_version text,
          provider text,
          model text,
          latency_ms integer,
          input_tokens integer,
          output_tokens integer,
          outcome text NOT NULL,
          fallback_cause text,
          rejection_reasons jsonb,
          cache_hit boolean NOT NULL DEFAULT false,
          counts_toward_quota boolean NOT NULL DEFAULT false,
          user_feedback text,
          created_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        "CREATE INDEX ai_logs_owner_time_idx ON public.ai_request_logs (owner_id, created_at DESC)"
    )

    op.execute(
        """
        CREATE TABLE public.ai_response_cache (
          cache_key text PRIMARY KEY,
          response jsonb NOT NULL,
          expires_at timestamptz NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    op.execute("CREATE INDEX ai_cache_expiry_idx ON public.ai_response_cache (expires_at)")

    # Row Level Security on, with NO policies (Req 20.10).
    for table in TABLES:
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")

    # Supabase-only roles. Guarded so the migration also runs on plain Postgres.
    op.execute(
        """
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            REVOKE ALL ON public.projects, public.decision_records,
              public.ai_request_logs, public.ai_response_cache FROM anon;
          END IF;
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
            REVOKE ALL ON public.projects, public.decision_records,
              public.ai_request_logs, public.ai_response_cache FROM authenticated;
          END IF;
        END $$
        """
    )


def downgrade() -> None:
    for table in ["ai_response_cache", "ai_request_logs", "decision_records", "projects"]:
        op.execute(f"DROP TABLE IF EXISTS public.{table}")
