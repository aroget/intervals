-- Phase 3c: per-day reasons for missed sessions ("the tap") and FTP test cadence.
-- Run in the Supabase SQL editor. No existing rows are rewritten.
-- DOWN: DROP TABLE IF EXISTS day_reasons; ALTER TABLE athlete_settings DROP COLUMN IF EXISTS ftp_test_every_blocks, DROP COLUMN IF EXISTS last_ftp_test_on;
BEGIN;

CREATE TABLE IF NOT EXISTS day_reasons (
  athlete_id  TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('tired','busy','sick','planned_rest','did_differently','other')),
  activity_id UUID REFERENCES activities(id) ON DELETE SET NULL,
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (athlete_id, day)
);

ALTER TABLE athlete_settings
  ADD COLUMN IF NOT EXISTS last_ftp_test_on      DATE,
  ADD COLUMN IF NOT EXISTS ftp_test_every_blocks INTEGER NOT NULL DEFAULT 3 CHECK (ftp_test_every_blocks BETWEEN 1 AND 12);

COMMIT;
