-- Block Summaries Table
-- One permanent row per completed 4-week training cycle ("block"), written by the
-- weekly block-summary cron (apps/backend/agents/blockSummary.ts) only on the
-- Sunday that lands on a block's cycle_end_date. Feeds a future yearly
-- analysis/progression tool — the week-by-week breakdown exists specifically so
-- progressive overload *within* a block (week-over-week TSS/TQS ramp vs the
-- week_1..4_type labels) can be inspected and compared block-over-block later.
CREATE TABLE IF NOT EXISTS block_summaries (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id        TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  cycle_start_date  DATE NOT NULL,
  cycle_end_date    DATE NOT NULL,              -- cycle_start_date + 27 days

  -- Block totals
  total_activities      INTEGER NOT NULL DEFAULT 0,
  total_duration_hours  NUMERIC NOT NULL DEFAULT 0,
  total_distance_km     NUMERIC NOT NULL DEFAULT 0,
  sport_breakdown       JSONB NOT NULL DEFAULT '{}',  -- { "ride": { "count": 12, "durationHours": 14.5 }, ... }
  avg_tss               NUMERIC,                       -- mean TSS per activity across the block

  -- Training Quality Score across the block (from daily_analyses.training_quality)
  avg_tqs           NUMERIC,                     -- mean daily TQS (0-100) across the block
  tqs_trend         TEXT,                         -- improving | stable | declining (first half vs second half)

  -- Week-by-week breakdown (always 4 entries) — the key input for progressive-overload
  -- inspection: [{ weekNumber, weekType, startDate, endDate, totalTss, totalHours,
  --                avgTqs, activityCount }, ...]
  weekly_breakdown  JSONB NOT NULL,

  -- Recovery-adaptation patterns (HRV response to key sessions, recovery days
  -- needed, etc), detected over a trailing 90-day window as of cycle_end_date —
  -- a snapshot in time, not scoped to just this block. Comparing this same
  -- array block-over-block is how "is the athlete adapting better or worse"
  -- gets tracked longitudinally. Shape: [{ type, description, confidence, data }, ...]
  recovery_patterns JSONB NOT NULL DEFAULT '[]',

  -- One LLM-generated narrative describing how the block went
  narrative_summary TEXT,
  model_used        TEXT,

  created_at        TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(athlete_id, cycle_start_date)
);

CREATE INDEX IF NOT EXISTS idx_block_summaries_athlete_id ON block_summaries(athlete_id);
CREATE INDEX IF NOT EXISTS idx_block_summaries_cycle_start_date ON block_summaries(athlete_id, cycle_start_date DESC);
