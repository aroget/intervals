-- Phase 3b: decision trace per prescription. Run in the Supabase SQL editor. No existing rows are rewritten.
-- DOWN: ALTER TABLE prescribed_workouts DROP COLUMN IF EXISTS decision_trace;
BEGIN;
ALTER TABLE prescribed_workouts ADD COLUMN IF NOT EXISTS decision_trace JSONB;
COMMIT;
