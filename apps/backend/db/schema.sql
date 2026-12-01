-- Run in Supabase SQL editor to initialise the schema.
-- Enable pgvector extension first (Supabase dashboard → Database → Extensions → vector).

-- ────────────────────────────────────────────────────────────────
-- Athlete profile
-- ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS athlete_profiles (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id    TEXT UNIQUE NOT NULL,            -- e.g. Intervals.icu athlete id
  name          TEXT NOT NULL,
  goals         TEXT,
  training_philosophy TEXT,
  disciplines   TEXT[] DEFAULT '{}',             -- swim, bike, run, strength
  weekly_max_hours JSONB DEFAULT '{}',           -- { "monday": 1, "tuesday": 2, ... }
  preferred_metrics TEXT[] DEFAULT '{}',
  cycle_start_date DATE,
  coaching_notes TEXT,                           -- Custom instructions for AI coach
  preferred_theme TEXT DEFAULT 'system',         -- Theme preference: 'light', 'dark', or 'system'
  ftp           INTEGER,                         -- Cycling FTP in watts
  running_threshold_pace INTEGER,               -- Running threshold pace in seconds per km
  lthr          INTEGER,                         -- Lactate Threshold Heart Rate in bpm
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

-- Migration (run if table already exists):
-- ALTER TABLE athlete_profiles ADD COLUMN IF NOT EXISTS coaching_notes TEXT;
-- ALTER TABLE athlete_profiles ADD COLUMN IF NOT EXISTS preferred_theme TEXT DEFAULT 'system';
-- ALTER TABLE athlete_profiles ADD COLUMN IF NOT EXISTS ftp INTEGER;
-- ALTER TABLE athlete_profiles ADD COLUMN IF NOT EXISTS running_threshold_pace INTEGER;
-- ALTER TABLE athlete_profiles ADD COLUMN IF NOT EXISTS lthr INTEGER;

-- ────────────────────────────────────────────────────────────────
-- Wellness logs (synced from Intervals.icu)
-- ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS wellness_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id    TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  log_date      DATE NOT NULL,
  hrv           NUMERIC,          -- RMSSD in ms
  hrv_score     NUMERIC,          -- 0–10 readiness score from HRV4Training / Garmin
  rhr           NUMERIC,          -- Resting heart rate (bpm)
  sleep_score   NUMERIC,          -- Normalised 0–100
  sleep_hours   NUMERIC,
  sleep_quality TEXT,             -- poor / fair / good / excellent
  raw_source    TEXT,             -- garmin / hrv4training / oura / manual
  raw_data      JSONB,            -- full raw payload for reprocessing
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(athlete_id, log_date)
);

-- ────────────────────────────────────────────────────────────────
-- Activities (synced from Intervals.icu)
-- ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS activities (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id      TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  intervals_id    TEXT UNIQUE,               -- Intervals.icu activity id
  activity_date   DATE NOT NULL,
  sport           TEXT,                      -- ride, run, swim, strength
  name            TEXT,
  duration_secs   INTEGER,
  distance_m      NUMERIC,
  tss             NUMERIC,                   -- Training Stress Score (icu_training_load)
  intensity_factor NUMERIC,                   -- Intensity Factor (icu_intensity)
  atl             NUMERIC,                   -- Acute Training Load from Intervals.icu
  ctl             NUMERIC,                   -- Chronic Training Load from Intervals.icu
  joules          NUMERIC,                   -- total energy (kJ)
  avg_hr          NUMERIC,
  max_hr          NUMERIC,
  avg_power       NUMERIC,
  normalized_power NUMERIC,
  gap             NUMERIC,                   -- Grade Adjusted Pace (m/s)
  decoupling      NUMERIC,                   -- aerobic decoupling (%)
  elevation_m     NUMERIC,
  notes           TEXT,
  rpe             NUMERIC,                   -- Athlete RPE 1–10 (feel field)
  athlete_comments TEXT,                     -- Post-session notes
  session_type    TEXT,                      -- key | endurance | recovery | rest (inferred from prescription or TSS)
  post_workout_analysis TEXT,                -- AI-generated post-workout analysis (cached)
  execution_tag   TEXT,                      -- as_prescribed | harder_than_prescribed | easier_than_prescribed | unplanned | missed_prescription — deterministic, set daily.ts from workoutCompliance.ts's comparison (data/processors/workoutCompliance.ts)
  reflection_note TEXT,                      -- athlete's own qualitative words on how the session went — captured via chat's saveWorkoutReflection tool, not synced from Intervals.icu
  raw_data        JSONB,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Migration (run if table already exists):
-- ALTER TABLE activities ADD COLUMN IF NOT EXISTS session_type TEXT;
-- ALTER TABLE activities ADD COLUMN IF NOT EXISTS execution_tag TEXT;
-- ALTER TABLE activities ADD COLUMN IF NOT EXISTS reflection_note TEXT;


-- ────────────────────────────────────────────────────────────────
-- Training cycles (4-week blocks)
-- ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS training_cycles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id  TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  start_date  DATE NOT NULL,
  end_date    DATE NOT NULL,              -- start_date + 27 days
  week_1_type TEXT DEFAULT 'build',      -- build | peak | recovery | base
  week_2_type TEXT DEFAULT 'build',
  week_3_type TEXT DEFAULT 'peak',
  week_4_type TEXT DEFAULT 'recovery',
  notes       TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ────────────────────────────────────────────────────────────────
-- Daily analyses (Recovery Agent output)
-- ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS daily_analyses (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id      TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  analysis_date   DATE NOT NULL,
  readiness_score NUMERIC NOT NULL,      -- computed 0–100 (deterministic)
  hrv_trend       TEXT,                  -- rising | stable | declining
  training_quality JSONB,                -- TrainingQualityResult: score + 4 components
  agent_output    JSONB NOT NULL,        -- full Recovery Agent structured output
  model_used      TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(athlete_id, analysis_date)
);

-- Migration (run if table already exists):
-- ALTER TABLE daily_analyses ADD COLUMN IF NOT EXISTS training_quality JSONB;
-- ALTER TABLE daily_analyses DROP COLUMN IF EXISTS block_effectiveness;
-- ALTER TABLE daily_analyses DROP COLUMN IF EXISTS block_effectiveness_detail;

-- ────────────────────────────────────────────────────────────────
-- Prescribed workouts (Coach Agent output)
-- ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS prescribed_workouts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id    TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  workout_date  DATE NOT NULL,
  sport         TEXT,
  duration_min  INTEGER,
  intensity     TEXT,                    -- easy | moderate | hard | rest
  session_type  TEXT,                    -- key | endurance | recovery | rest
  energy_system TEXT,                    -- recovery | base | tempo | threshold | vo2max | anaerobic — promoted from agent_output for filterability (see data/processors/executionHistory.ts), same reasoning as session_type/intensity above
  had_deviation_flag BOOLEAN DEFAULT FALSE,  -- Was there a ⚠️ readiness warning?
  deviation_severity TEXT,               -- moderate | major (severity of the flag)
  structure     JSONB,                   -- detailed intervals / phases
  rationale     TEXT,
  agent_output  JSONB NOT NULL,          -- full Coach Agent structured output
  model_used    TEXT,
  completed     BOOLEAN DEFAULT FALSE,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(athlete_id, workout_date)
);

-- Migration (run if table already exists):
-- ALTER TABLE prescribed_workouts ADD COLUMN IF NOT EXISTS session_type TEXT;
-- ALTER TABLE prescribed_workouts ADD COLUMN IF NOT EXISTS energy_system TEXT;
-- ALTER TABLE prescribed_workouts ADD COLUMN IF NOT EXISTS had_deviation_flag BOOLEAN DEFAULT FALSE;
-- ALTER TABLE prescribed_workouts ADD COLUMN IF NOT EXISTS deviation_severity TEXT;

-- ────────────────────────────────────────────────────────────────
-- Agent memory (semantic / episodic)
-- ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS agent_memories (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id  TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  memory_type TEXT NOT NULL,             -- workout | analysis | chat_summary | note
  content     TEXT NOT NULL,            -- human-readable text that was embedded
  embedding   vector(1024),             -- dimension must match LLM_EMBED_MODEL output
  metadata    JSONB DEFAULT '{}',       -- date, source, tags etc.
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agent_memories_embedding_idx
  ON agent_memories USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 100);

-- ────────────────────────────────────────────────────────────────
-- Semantic memory search RPC
-- Used by searchMemory tool in src/agents/tools/searchMemory.ts
-- ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION match_memories(
  p_athlete_id TEXT,
  p_embedding  vector(1024),
  p_limit      INT DEFAULT 5
)
RETURNS TABLE (
  id          UUID,
  memory_type TEXT,
  content     TEXT,
  metadata    JSONB,
  similarity  FLOAT,
  created_at  TIMESTAMPTZ
)
LANGUAGE sql STABLE
AS $$
  SELECT
    id,
    memory_type,
    content,
    metadata,
    1 - (embedding <=> p_embedding) AS similarity,
    created_at
  FROM agent_memories
  WHERE athlete_id = p_athlete_id
    AND embedding IS NOT NULL
  ORDER BY embedding <=> p_embedding
  LIMIT p_limit;
$$;

-- ────────────────────────────────────────────────────────────────
-- Helper: auto-update updated_at on athlete_profiles
-- ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER athlete_profiles_updated_at
  BEFORE UPDATE ON athlete_profiles
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ────────────────────────────────────────────────────────────────
-- Chat
-- ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chat_threads (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id  TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  title       TEXT,
  -- Rolling context-window compaction (agents/chat/contextWindow.ts): keeps
  -- per-turn LLM context bounded regardless of how long the thread grows.
  -- Append-only, not sliding — the raw (unsummarized) window only grows
  -- turn to turn, folded back down to ~8 messages in one batch once it
  -- passes ~20, rather than continuously dropping+adding a message every
  -- turn — so the prompt prefix stays stable between folds and is eligible
  -- for provider-side prompt caching. Distinct from the one-time
  -- chat_summary written to agent_memories (agents/chat/agent.ts) for OTHER
  -- future threads to find via semantic search — that's cross-session
  -- recall, this is same-thread cost control, and they're refreshed on
  -- different schedules for different reasons.
  rolling_summary TEXT,
  summarized_message_count INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- Migration (run if table already exists):
-- ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS rolling_summary TEXT;
-- ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS summarized_message_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS chat_messages (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id   UUID NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content     TEXT NOT NULL,
  tool_calls  JSONB,                    -- stored if assistant used tools
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- athlete_profiles.active_chat_thread_id: the athlete's current chat
-- thread — resolved server-side (agents/chat/threads.ts) instead of the
-- frontend tracking "which thread am I on" itself, so continuing a
-- conversation works from any device/session. ON DELETE SET NULL means a
-- deleted thread naturally clears this pointer instead of leaving it
-- dangling; the next resolve just creates a fresh thread.
-- Added here (not inline in the athlete_profiles block above) purely for
-- file ordering — chat_threads has to exist first for the FK.
ALTER TABLE athlete_profiles
  ADD COLUMN IF NOT EXISTS active_chat_thread_id UUID REFERENCES chat_threads(id) ON DELETE SET NULL;

-- ────────────────────────────────────────────────────────────────
-- Phase 0 additions (see db/migrations/phase0_data_fixes_and_commit_store.sql)
-- ────────────────────────────────────────────────────────────────
-- activities: feel, session_rpe, icu_chat_id, paired_event_id
-- prescribed_workouts: provider, provider_event_id, committed_at, provider_sync_pending
-- athlete_profiles: timezone
-- pending_actions: full table incl. expires_at (previously undocumented)

-- ────────────────────────────────────────────────────────────────
-- Phase 1 additions (see db/migrations/phase1_notebook_and_settings.sql)
-- ────────────────────────────────────────────────────────────────
-- athlete_notebook: full table
-- athlete_settings: full table (level, overrides, calibration)
-- chat_messages: seq (own sequence chat_messages_seq, OWNED BY the column), kind, meta
-- chat_threads: extracted_seq
