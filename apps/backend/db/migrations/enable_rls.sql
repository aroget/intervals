-- Enable Row-Level Security on every table in the public schema (Supabase advisor: rls_disabled_in_public).
-- No policies are added on purpose: the backend connects with the service/secret key, which bypasses RLS,
-- and the frontend has no Supabase client. With RLS on and no policy, the public anon/publishable key can read nothing.
-- Applied by the owner on 2026-12-09. Verify: SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity;  (expect no rows)
-- DOWN: run the same loop with DISABLE ROW LEVEL SECURITY instead of ENABLE.
BEGIN;
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
COMMIT;
