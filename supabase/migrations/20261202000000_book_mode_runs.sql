-- Book Mode run snapshots for Wish Production Studio.
-- This migration must be reviewed and explicitly applied by the owner.
-- Run data is server-only; no anon/authenticated policies are created.

CREATE TABLE public.book_mode_runs (
  id text PRIMARY KEY,
  state jsonb NOT NULL,
  active_page integer,
  active_at timestamptz,
  active_token uuid,
  stop_requested boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT book_mode_runs_active_page_positive
    CHECK (active_page IS NULL OR active_page > 0)
);

ALTER TABLE public.book_mode_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.book_mode_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.book_mode_runs TO service_role;
