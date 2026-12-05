-- Supabase only (SQLite has no such feature): lock every table.
-- Run right after db/schema.sql, in the same migration.
--
-- 1. Row level security ON, with NO policies: the public web API
--    (the "anon" and "authenticated" keys) sees nothing and can change nothing.
-- 2. Remove table rights from those two roles as well (belt and braces).
-- Only our own programs get in, through a secret connection kept in .env (never in git).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'machines', 'signals', 'signal_readings', 'alarm_events', 'program_runs', 'gas_incidents',
    'suppliers', 'parts', 'stock', 'settings', 'orders', 'stops', 'investigations'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', t);
  END LOOP;
END $$;
