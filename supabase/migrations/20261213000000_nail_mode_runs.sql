-- Nail Mode run snapshots for Wish Production Studio.
-- Plans, approvals, usage, task progress, and private asset paths are server-only.
CREATE TABLE public.nail_mode_runs (
  id text PRIMARY KEY,
  state jsonb NOT NULL,
  active_task integer,
  active_at timestamptz,
  active_token uuid,
  stop_requested boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT nail_mode_runs_active_task_positive
    CHECK (active_task IS NULL OR active_task > 0)
);
ALTER TABLE public.nail_mode_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.nail_mode_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.nail_mode_runs TO service_role;
