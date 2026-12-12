-- Private reusable model/character identity anchors for all future Map modes.
-- Applied as Supabase migration 20261212171900 on 2026-12-12.
-- Portrait images are stored in the private Supabase Storage bucket, not in this table.

CREATE TABLE public.character_locks (
  id text PRIMARY KEY,
  state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.character_locks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.character_locks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.character_locks TO service_role;
