-- Post-merge review fixes: the chat symptom stop writes today's prescription with source 'safety_stop'.
-- phase3a_prescription_lock.sql added the column with an inline (unnamed) CHECK; Postgres names it prescribed_workouts_source_check.
-- Verify first: SELECT conname FROM pg_constraint WHERE conrelid = 'prescribed_workouts'::regclass AND contype = 'c';
-- DOWN: UPDATE prescribed_workouts SET source = NULL WHERE source = 'safety_stop'; ALTER TABLE prescribed_workouts DROP CONSTRAINT IF EXISTS prescribed_workouts_source_check; ALTER TABLE prescribed_workouts ADD CONSTRAINT prescribed_workouts_source_check CHECK (source IS NULL OR source IN ('daily','force','run','replan','regenerate','push'));
BEGIN;
ALTER TABLE prescribed_workouts DROP CONSTRAINT IF EXISTS prescribed_workouts_source_check;
ALTER TABLE prescribed_workouts ADD CONSTRAINT prescribed_workouts_source_check
  CHECK (source IS NULL OR source IN ('daily','force','run','replan','regenerate','push','safety_stop'));
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_constraint
      WHERE conrelid = 'prescribed_workouts'::regclass AND contype = 'c'
        AND pg_get_constraintdef(oid) ~ '\msource\M') > 1 THEN
    RAISE EXCEPTION 'more than one CHECK constraint on prescribed_workouts.source; aborting';
  END IF;
END $$;
COMMIT;
