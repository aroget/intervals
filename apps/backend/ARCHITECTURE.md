# Backend architecture map

A rough, opportunistically-maintained map of what calls what. Not exhaustive
or guaranteed current — when you touch a file, update its section here if
it's drifted. See individual file headers (daily.ts, coach/agent.ts,
recovery/agent.ts, chat/agent.ts, blockSummary.ts, dailyCycle.ts) for the
same information scoped to that file.

## The daily pipeline, end to end

```
Intervals.icu API
      │
      ▼
runSync()  (data/sync/pipeline.ts)
  - syncWellness, syncActivities (+ syncActivityIntervals per activity),
    syncAthleteThresholds
  - pure fetch/map/upsert — NO analysis happens here
      │
      ▼
runDailyAnalysis()  (agents/daily.ts)
  - runRecoveryAgent  → daily_analyses (insert)
  - runCoachAgent     → prescribed_workouts (insert/update)
  - goal_milestones.status transitions (achieved/missed)
  - agent_memories (prescription summary)
      │
      ▼
prescribed_workouts row the athlete sees on the dashboard
```

`runSync()` and `runDailyAnalysis()` are chained by exactly one function —
`runFullDailyCycle()` (agents/dailyCycle.ts) — used by every entry point
below. Nothing else should re-implement that chain.

Separately, on Sundays: `blockSummary.ts` closes out the 4-week block
(`block_summaries` insert, `goal_milestones.checkpoints`), and
`getBlockAnalysis` (data/processors/blockAnalysis.ts) serves ad hoc
block/compliance views to the API on request.

The **Chat Agent** (agents/chat/agent.ts) is a separate, parallel path —
it doesn't run on a cron, it responds to `POST /chat`. It reads most of the
same tables as the daily pipeline (see matrix below) but through its own
context builders and ~17 bound tools, and it's the only agent that reads
`agent_memories` — memories written during the daily cycle are invisible to
the Coach Agent's own prescriptions unless a human asks chat about them.

## Entry points

| Entry point | Calls | Notes |
|---|---|---|
| `pnpm daily-cycle` / `pnpm morningsync` | `runFullDailyCycle()` | canonical CLI entry |
| `pnpm daily-cycle:full` | `runFullDailyCycle({full:true})` | 90-day resync + analysis |
| `pnpm sync` / `pnpm sync:full` | `runSync()` only | no analysis — for manual data-only refresh |
| `pnpm analyze` | `runDailyAnalysis()` only | assumes sync already ran |
| `pnpm block-summary` | `runBlockSummary()` | no-ops unless today is a block boundary |
| `POST /sync` (api/routes/sync.ts) | `runFullDailyCycle()` | |
| `.github/workflows/daily-cycle.yml` | `pnpm daily-cycle` | 05:00 UTC daily — replaces the old separate daily-sync/daily-analysis workflows (see git history if you need the old fixed-30-min-buffer version) |
| `.github/workflows/weekly-full-sync.yml` | `pnpm sync:full` | Sundays — data backfill only, no analysis step |
| `.github/workflows/block-summary.yml` | `pnpm block-summary` | Sundays 22:00 UTC |

## HTTP routes (`api/routes/*.ts`, mounted in `api/index.ts`)

| Mount | File | Talks to |
|---|---|---|
| `/chat` | chat.ts | agents/chat/agent.ts |
| `/analysis` | analysis.ts | daily.ts, blockAnalysis.ts, chartData.ts, complianceFriction.ts, most tables directly |
| `/athlete` | athlete.ts | loadProfile/loadActivities (loaders.ts) |
| `/activities` | activities.ts | activities, activity_intervals |
| `/sync` | sync.ts | dailyCycle.ts |
| `/workout` | workout.ts | coach/agent.ts (ad hoc generation), Intervals.icu push |
| `/goals` | goals.ts | loaders.ts (loadGoalMilestones), goalHealth.ts |
| `/test` | test.ts | — |

## Table ownership — who reads/writes what

Legend: **W** = writes this table/column, **R** = reads it. A table with
more than one **W** entry means the columns are split — see the note.

| Table | Writers | Readers | Notes |
|---|---|---|---|
| `activities` | data/sync/pipeline.ts (upsert from Intervals.icu); analysis.ts (`post_workout_analysis` cache) | daily.ts, chat/agent.ts, coach/agent.ts (via recentActivities), complianceFriction.ts, blockAnalysis.ts, chartData.ts | Accessed via `loadActivities` (db/loaders.ts) almost everywhere. `activities.session_type` is a dead column — never written. |
| `wellness_logs` | data/sync/pipeline.ts | daily.ts, blockSummary.ts, chartData.ts (via `loadWellness`) | |
| `activity_intervals` | data/sync/pipeline.ts | analysis.ts (`post_workout_analysis`), getActivityIntervals tool | Never read by daily.ts/coach — interval-level execution data doesn't feed prescriptions today. |
| `prescribed_workouts` | daily.ts (today's prescription); regenerateWorkout.ts (on-demand replan) | chat/agent.ts, coach/agent.ts (existingPlan/upcomingWorkouts), complianceFriction.ts, blockAnalysis.ts, blockSummary.ts, getPrescribedWorkouts tool | Centralized behind `loadPrescribedWorkouts` (db/loaders.ts) + shared `PrescribedWorkout` type. `analysis.ts`'s `/today`/`/upcoming` routes intentionally stay on raw snake_case selects — that's the public API contract the frontend already consumes. |
| `daily_analyses` | daily.ts (insert only, never updates) | chat/agent.ts, blockSummary.ts, chartData.ts, getDailyAnalyses tool, workout.ts | Centralized behind `loadDailyAnalyses`/`loadDailyAnalysis`. `analysis.ts`'s per-endpoint narrow reads (`/today`, `/history`, `/training-quality*`) are intentionally NOT migrated — each is a self-contained, single-purpose client-facing read, lower drift risk than the internal agent-facing call sites were. |
| `goal_milestones` | daily.ts (**sole writer of `.status`**); blockSummary.ts (**sole writer of `.checkpoints`**); proposeMilestones.ts (insert on confirm) | chat/agent.ts, getGoalProgress tool, goals.ts route | Centralized behind `loadGoalMilestones`. The status/checkpoints split is intentional and load-bearing — see the comment in blockSummary.ts before changing either writer. |
| `athlete_profiles` | setup.ts, athlete.ts (PUT), data/sync/pipeline.ts (thresholds only) | almost everywhere, via `loadProfile` | `GET /athlete/:id` and `getCyclePosition` tool now route through `loadProfile` too (previously bypassed it with raw snake_case selects). |
| `chat_messages` / `chat_threads` | agents/chat/agent.ts | agents/chat/agent.ts, chat.ts route | No shared loader yet — shapes are consistent today but there's no typed contract enforcing that. Lower priority per the last sweep (single consumer family). |
| `block_summaries` | agents/blockSummary.ts | getBlockHistory tool | Single reader today — no loader yet, same reasoning as chat_messages. |
| `agent_memories` | daily.ts, chat/agent.ts (saveMemory tool + thread-summary), memory/embedder.ts | chat/agent.ts only (direct recency query + `match_memories` semantic search) | **Not read by daily.ts/coach/agent.ts** — this is the biggest gap if you want the Coach Agent itself to "remember" things across days; today only chat surfaces it. |

## Known gaps / deliberately deferred (not fixed in this pass)

- `agent_memories` isn't read by the daily prescription pipeline — see note above.
- `activity_intervals` (pace/power/HR per rep) is synced for every run/ride but never compared against what was prescribed.
- `post_workout_analysis` (analysis.ts) is generated on-demand from the UI and cached, but nothing else in the backend reads it back.
- `chat_messages`/`chat_threads`/`block_summaries` don't have dedicated loaders yet (low risk today — revisit if a second consumer shows up).
- `analysis.ts`'s many narrow, single-purpose `daily_analyses`/`prescribed_workouts` reads that serve exactly one client-facing endpoint were left as raw selects rather than migrated to loaders, to avoid touching public API response shapes.
