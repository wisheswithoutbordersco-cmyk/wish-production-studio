# Book Mode persistence

The migration in `migrations/20261202000000_book_mode_runs.sql` targets the Wish Production Studio's existing Supabase PostgreSQL project. It is local and unapplied; do not create another project or database for this feature.

## Privacy and access

`public.book_mode_runs` is created with row-level security enabled. No RLS policies are created for `anon` or `authenticated`, and table privileges are explicitly revoked from `PUBLIC`, `anon`, and `authenticated`. Only the Supabase `service_role` receives table privileges; its server-side credential bypasses RLS. The table stores approved plans, page progress, generated asset URLs, and PDF URLs, so it must remain private.

`server/bookModeStore.ts` uses the existing `SUPABASE_URL` and `SUPABASE_KEY` from server environment configuration. It rejects publishable/anon credentials and accepts only a legacy JWT whose role claim is `service_role` or a Supabase `sb_secret_` key. Keep that value in the server environment only; never expose it through a `VITE_` variable, client bundle, logs, or user-facing output. The Book Mode store is imported only by server code, and its HTTP requests remain behind the Studio owner gate.

## Prerequisites after owner review

1. Verify that the existing Railway `SUPABASE_KEY` is a server-only service-role JWT or Supabase secret key. The key's role has not been verified during local work; do not paste or publish its value.
2. After reviewing this change, approve applying the migration to the existing Supabase project. No DDL has been run by this local change.

If the existing key is anon/publishable, replace/configure it on the Studio server with a service-role/secret key before deployment. Do not grant access to public roles as a workaround.
