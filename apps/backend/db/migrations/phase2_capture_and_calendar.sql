-- Phase 2: extractor lease, calendar links, exact-duplicate guard, calendar ignore list.
-- Run in the Supabase SQL editor (whole script, one transaction).
--
-- BEFORE RUNNING: take a backup of athlete_notebook (it is small) and run this pre-check — it must return ZERO rows,
-- otherwise the unique index below fails and the whole script rolls back:
--   SELECT athlete_id, kind, lower(btrim(summary)) AS s,
--          COALESCE(starts_on, DATE '0001-01-01') AS a, COALESCE(ends_on, DATE '9999-12-31') AS b, count(*)
--   FROM athlete_notebook WHERE status = 'active' GROUP BY 1, 2, 3, 4, 5 HAVING count(*) > 1;
--
-- DOWN (manual, in this order):
--   DROP INDEX IF EXISTS athlete_notebook_active_exact_idx;
--   DROP TABLE IF EXISTS calendar_event_links;
--   ALTER TABLE athlete_settings DROP COLUMN IF EXISTS calendar_ignore_names;
--   ALTER TABLE chat_threads DROP COLUMN IF EXISTS extraction_lease_until;

BEGIN;

ALTER TABLE chat_threads
  ADD COLUMN IF NOT EXISTS extraction_lease_until TIMESTAMPTZ;

ALTER TABLE athlete_settings
  ADD COLUMN IF NOT EXISTS calendar_ignore_names TEXT[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS calendar_event_links (
  athlete_id        TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  provider          TEXT NOT NULL DEFAULT 'intervals',
  provider_event_id TEXT NOT NULL,
  category          TEXT NOT NULL,
  state             TEXT NOT NULL CHECK (state IN ('ingested', 'proposed', 'declined')),
  notebook_id       UUID REFERENCES athlete_notebook(id) ON DELETE SET NULL,
  fingerprint       TEXT NOT NULL,
  meta              JSONB NOT NULL DEFAULT '{}',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (athlete_id, provider, provider_event_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS athlete_notebook_active_exact_idx
  ON athlete_notebook (athlete_id, kind, lower(btrim(summary)), COALESCE(starts_on, DATE '0001-01-01'), COALESCE(ends_on, DATE '9999-12-31'))
  WHERE status = 'active';

COMMIT;
