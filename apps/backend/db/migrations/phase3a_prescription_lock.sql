-- Phase 3a: single lock rule columns on prescribed_workouts.
-- Run in the Supabase SQL editor. No existing rows are rewritten.
-- DOWN: ALTER TABLE prescribed_workouts DROP COLUMN IF EXISTS source, DROP COLUMN IF EXISTS adapted_reason, DROP COLUMN IF EXISTS athlete_confirmed_at;
BEGIN;
ALTER TABLE prescribed_workouts
  ADD COLUMN IF NOT EXISTS athlete_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS adapted_reason       TEXT,
  ADD COLUMN IF NOT EXISTS source               TEXT CHECK (source IS NULL OR source IN ('daily','force','run','replan','regenerate','push'));
COMMIT;
