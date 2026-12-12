-- Makeup Map run snapshots for Wish Production Studio.
-- Applied as Supabase migration 20261212171855 on 2026-12-12.
-- Plans, approval timestamps, reference object paths, progress, and generated asset URLs are server-only.

CREATE TABLE public.makeup_map_runs (
  id text PRIMARY KEY,
  state jsonb NOT NULL,
  active_task integer,
  active_at timestamptz,
  active_token uuid,
  stop_requested boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT makeup_map_runs_active_task_positive
    CHECK (active_task IS NULL OR active_task > 0)
);

ALTER TABLE public.makeup_map_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.makeup_map_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.makeup_map_runs TO service_role;
