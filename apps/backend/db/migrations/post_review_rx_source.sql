-- Post-merge review fixes: the chat symptom stop writes today's prescription with source 'safety_stop'.
-- phase3a_prescription_lock.sql added the column with an inline (unnamed) CHECK; Postgres names it prescribed_workouts_source_check.
-- Verify first: SELECT conname FROM pg_constraint WHERE conrelid = 'prescribed_workouts'::regclass AND contype = 'c';
-- DOWN: ALTER TABLE prescribed_workouts DROP CONSTRAINT IF EXISTS prescribed_workouts_source_check; ALTER TABLE prescribed_workouts ADD CONSTRAINT prescribed_workouts_source_check CHECK (source IS NULL OR source IN ('daily','force','run','replan','regenerate','push'));
BEGIN;
ALTER TABLE prescribed_workouts DROP CONSTRAINT IF EXISTS prescribed_workouts_source_check;
ALTER TABLE prescribed_workouts ADD CONSTRAINT prescribed_workouts_source_check
  CHECK (source IS NULL OR source IN ('daily','force','run','replan','regenerate','push','safety_stop'));
COMMIT;
