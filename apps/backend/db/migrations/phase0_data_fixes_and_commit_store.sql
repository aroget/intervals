-- Phase 0: data fixes + commit store + timezone + pending_actions DDL.
-- Run ONCE in the Supabase SQL editor. Safe to re-run (IF NOT EXISTS everywhere).

-- Activities: fields Intervals.icu already sends but we never stored.
ALTER TABLE activities
  ADD COLUMN IF NOT EXISTS feel INTEGER,            -- 1–5 "feel"
  ADD COLUMN IF NOT EXISTS session_rpe NUMERIC,
  ADD COLUMN IF NOT EXISTS icu_chat_id TEXT,        -- set when the activity has a chat thread in Intervals.icu
  ADD COLUMN IF NOT EXISTS paired_event_id TEXT;    -- calendar event this activity was paired to

-- Prescribed workouts: commit record (pushed to the calendar provider).
ALTER TABLE prescribed_workouts
  ADD COLUMN IF NOT EXISTS provider TEXT,                       -- 'intervals'
  ADD COLUMN IF NOT EXISTS provider_event_id TEXT,
  ADD COLUMN IF NOT EXISTS committed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS provider_sync_pending BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS prescribed_workouts_provider_event_idx
  ON prescribed_workouts (athlete_id, provider_event_id);

-- Athlete timezone (used by todayFor()).
ALTER TABLE athlete_profiles
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'UTC';

-- pending_actions: the table exists in production but had no DDL in this repo.
-- CREATE IF NOT EXISTS keeps an existing table untouched; the ADD COLUMN below
-- makes sure expires_at exists either way.
CREATE TABLE IF NOT EXISTS pending_actions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id  TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  action_type TEXT NOT NULL,
  payload     JSONB NOT NULL DEFAULT '{}',
  description TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending | confirmed | expired (| declined, added later)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 minutes')
);
ALTER TABLE pending_actions
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 minutes');
