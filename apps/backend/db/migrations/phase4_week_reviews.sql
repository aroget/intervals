-- Phase 4: weekly reviews (read-only). Run in the Supabase SQL editor. No existing rows are rewritten.
-- DOWN: DROP TABLE IF EXISTS week_reviews;
BEGIN;

CREATE TABLE IF NOT EXISTS week_reviews (
  athlete_id        TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  week_start        DATE NOT NULL,
  week_end          DATE NOT NULL,
  week_number       SMALLINT NOT NULL CHECK (week_number BETWEEN 1 AND 4),
  cycle_start_date  DATE NOT NULL,
  metrics           JSONB NOT NULL DEFAULT '{}',
  flags             JSONB NOT NULL DEFAULT '{}',
  coverage          JSONB NOT NULL DEFAULT '{}',
  stressors         JSONB NOT NULL DEFAULT '[]',
  tier              TEXT NOT NULL CHECK (tier IN ('ok','strained','debt','insufficient')),
  cause             TEXT NOT NULL CHECK (cause IN ('external','training','unexplained','adherence','none')),
  computed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  finalized_at      TIMESTAMPTZ,
  superseded_at     TIMESTAMPTZ,
  PRIMARY KEY (athlete_id, week_start)
);

COMMIT;
