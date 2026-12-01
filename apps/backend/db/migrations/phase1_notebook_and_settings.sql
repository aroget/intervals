-- Phase 1: athlete notebook, per-athlete settings, chat sequencing columns.
-- Run ONCE in the Supabase SQL editor. Safe to re-run (IF NOT EXISTS everywhere).
-- Take a pg_dump of chat_messages first (the seq backfill rewrites a column).
-- The whole script runs in ONE transaction: the seq safety (default set before backfill, setval after it, NOT NULL last)
-- depends on it, so a failure rolls everything back rather than leaving a half-migrated chat_messages.

BEGIN;

CREATE TABLE IF NOT EXISTS athlete_notebook (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id         TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  kind               TEXT NOT NULL CHECK (kind IN ('constraint','health','event','intent','preference')),
  summary            TEXT NOT NULL,
  starts_on          DATE,
  ends_on            DATE,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','resolved','expired')),
  resolved_at        TIMESTAMPTZ,
  priority           INTEGER NOT NULL DEFAULT 0,
  effects            JSONB NOT NULL DEFAULT '[]',
  tags               TEXT[] NOT NULL DEFAULT '{}',
  subtype            TEXT CHECK (subtype IN ('pain','illness','travel','work_family','equipment_weather','cycle','other')),
  severity           INTEGER CHECK (severity BETWEEN 0 AND 10),
  sport              TEXT,
  trend              TEXT CHECK (trend IN ('better','same','worse')),
  evidence           TEXT,
  source             TEXT NOT NULL DEFAULT 'chat' CHECK (source IN ('chat','ui','extractor','intervals_calendar','system')),
  source_thread_id   UUID,
  source_message_at  TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS athlete_notebook_athlete_status_idx
  ON athlete_notebook (athlete_id, status, ends_on);

-- Per-athlete settings: level + threshold overrides + learned calibration.
CREATE TABLE IF NOT EXISTS athlete_settings (
  athlete_id  TEXT PRIMARY KEY REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  level       TEXT NOT NULL DEFAULT 'intermediate' CHECK (level IN ('beginner','intermediate','advanced')),
  overrides   JSONB NOT NULL DEFAULT '{}',   -- { "<threshold key>": number }
  calibration JSONB NOT NULL DEFAULT '{}',   -- { "<threshold key>": { "value": number, "n": number } }
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Chat sequencing (used by the Phase 2 extractor watermark).
CREATE SEQUENCE IF NOT EXISTS chat_messages_seq;
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS seq  BIGINT,
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'chat' CHECK (kind IN ('chat','proactive')),
  ADD COLUMN IF NOT EXISTS meta JSONB NOT NULL DEFAULT '{}';
-- Default set right away so live inserts during the backfill never get a NULL seq (SET NOT NULL below would fail).
ALTER TABLE chat_messages ALTER COLUMN seq SET DEFAULT nextval('chat_messages_seq');
-- The sequence is dropped with the column/table (also re-runnable).
ALTER SEQUENCE chat_messages_seq OWNED BY chat_messages.seq;

-- Deterministic backfill: order existing rows by (created_at, role, id), continuing after any existing seq.
WITH base AS (SELECT COALESCE(MAX(seq), 0) AS n FROM chat_messages),
ordered AS (
  SELECT id,
         ROW_NUMBER() OVER (
           ORDER BY created_at, CASE role WHEN 'user' THEN 0 WHEN 'assistant' THEN 1 ELSE 2 END, id
         ) AS rn
  FROM chat_messages
  WHERE seq IS NULL
)
UPDATE chat_messages m
SET seq = (SELECT n FROM base) + o.rn
FROM ordered o
WHERE m.id = o.id;

SELECT setval('chat_messages_seq', GREATEST(COALESCE((SELECT MAX(seq) FROM chat_messages), 0) + 1, (SELECT last_value + CASE WHEN is_called THEN 1 ELSE 0 END FROM chat_messages_seq)), false);
ALTER TABLE chat_messages ALTER COLUMN seq SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_seq_idx ON chat_messages (seq);

ALTER TABLE chat_threads
  ADD COLUMN IF NOT EXISTS extracted_seq BIGINT NOT NULL DEFAULT 0;

COMMIT;
