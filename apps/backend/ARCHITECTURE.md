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
  - runPhysioRedFlags first (needs only the logs and today, so it works during
    an LLM outage), then runRecoveryAgent → daily_analyses (insert). If the
    recovery agent fails, the run continues with a deterministic stand-in
    (agents/recovery/fallback.ts: readiness `low`, no hard intensity) that is
    NOT stored, so a later run retries the analysis
  - deriveExecutionTag (workoutCompliance.ts) → activities.execution_tag
    for YESTERDAY's activity — deterministic, no LLM
  - runCoachAgent     → prescribed_workouts (insert/update); on any coach
    error on a safety/limit day the daily run falls back to the deterministic
    safe prescription (athlete-initiated routes and replan still surface errors)
    - fed getRecentKeySessions (data/processors/executionHistory.ts):
      last 2 key sessions per sport, pairing prescribed_workouts +
      activities (execution_tag + chat-captured reflection_note)
  - goal_milestones.status transitions (achieved/missed)
  - agent_memories (prescription summary)
      │
      ▼
prescribed_workouts row the athlete sees on the dashboard
```

Separately, the athlete's own qualitative account of a session ("legs were
dead by interval 3") is captured via chat, not Intervals.icu — the
`saveWorkoutReflection` tool writes `activities.reflection_note`, nudged by
a system-prompt block (`buildUnreflectedSessionContext` in chat/agent.ts)
that flags the single most recent key session missing one. This is a
deliberate choice: `activities.athlete_comments` (from Intervals.icu's own
comment field) is a secondary source at best, since the athlete may never
use it.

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

**Chat's message array is ordered deliberately, most-stable-first:**
`buildChatStaticPrompt` (persona/rules/tools — changes only if the athlete
edits their profile) → `buildChatDailyContext` (schedule/goals/unreflected
sessions — changes ~once a day) → rolling summary if any (changes only at
a fold, see `contextWindow.ts`) → the append-only recent-messages window →
`buildCrossSessionSystemMessage` (semantic search on THIS message — the
only thing guaranteed to change every single turn) → the new user message.
This exists because this app routes through OpenRouter → DeepSeek, which
caches automatically on a repeated prefix — but a cache only helps if
everything up to some point is byte-identical to the previous call, so the
one part that's always different is deliberately placed last, not
sandwiched in the middle where it would invalidate everything after it too.
(This is an expected-benefit design, not something measured — nothing in
this codebase currently tracks actual cache hit rate.)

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
| `POST /workout/:id/push` (api/routes/workout.ts) | `commitPrescription` via `intervalsCommitDeps` | now by-date and idempotent |

`runFullDailyCycle()` also runs a best-effort `expireNotebook` after sync (failures are logged, never fatal).

## Completion

`data/processors/completion.ts` classifies committed prescriptions as done_paired / done_unpaired / not_done (trust Intervals pairing; fall back to the pushed workout's name, since Intervals does not pair a workout executed off-target) and `pnpm report:completion` prints the rates (read-only). It also infers commits from a name match: a name match on a prescription that was never linked counts as an inferred commit (`inferredCommit`, counted in `inferredCommits`).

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
| `/notebook` | notebook.ts | agents/notebook/store.ts (GET list, POST ops; athlete-UI actor). **Unauthenticated like every route — part of Phase 0-SEC.** |

## Table ownership — who reads/writes what

Legend: **W** = writes this table/column, **R** = reads it. A table with
more than one **W** entry means the columns are split — see the note.

| Table | Writers | Readers | Notes |
|---|---|---|---|
| `activities` | data/sync/pipeline.ts (upsert from Intervals.icu); analysis.ts (`post_workout_analysis` cache); daily.ts (**sole writer** of `execution_tag`, deterministic); chat's `saveWorkoutReflection` tool (**sole writer** of `reflection_note`) | daily.ts, chat/agent.ts, coach/agent.ts (via recentActivities + executionHistory.ts), complianceFriction.ts, blockAnalysis.ts, chartData.ts | Accessed via `loadActivities` (db/loaders.ts) almost everywhere. `activities.session_type` is still a dead column — never written (not to be confused with the new `execution_tag`, which is). Sync now also stores `feel`, `session_rpe`, `icu_chat_id`, `paired_event_id` (`athlete_comment` never existed in Intervals.icu — removed). |
| `wellness_logs` | data/sync/pipeline.ts | daily.ts, blockSummary.ts, chartData.ts (via `loadWellness`) | |
| `activity_intervals` | data/sync/pipeline.ts | analysis.ts (`post_workout_analysis`), getActivityIntervals tool | Never read by daily.ts/coach — interval-level execution data doesn't feed prescriptions today. |
| `prescribed_workouts` | `agents/prescriptions/prescriptionDeps.ts` ONLY for content (via `savePrescription`, called from daily.ts, `replanWeekWorkouts`, regenerateWorkout.ts, workout.ts push, and `agents/safety/stopRxRunner.ts` for the chat stop); `source` values: `daily`, `force`, `run`, `replan`, `regenerate`, `push`, `safety_stop` (the last needs migration `post_review_rx_source.sql`); `data/intervals/commitDeps.ts` (`saveCommit`, commit columns); `reconcile` (`provider_sync_pending`, `clearCommit`) | chat/agent.ts, coach/agent.ts (existingPlan/upcomingWorkouts + executionHistory.ts), complianceFriction.ts, blockAnalysis.ts, blockSummary.ts, getPrescribedWorkouts tool | Centralized behind `loadPrescribedWorkouts` (db/loaders.ts) + shared `PrescribedWorkout` type, which now also carries `energySystem` (promoted from `agent_output` for the same filterability reason `session_type`/`intensity` were). `analysis.ts`'s `/today`/`/upcoming` routes intentionally stay on raw snake_case selects — that's the public API contract the frontend already consumes. `provider_event_id`/`committed_at`/`provider_sync_pending`: written only by `data/intervals/commitDeps.ts` (via `commitPrescription`) and `scripts/linkPushedEvents.ts`. |
| `daily_analyses` | daily.ts (insert only, never updates) | chat/agent.ts, blockSummary.ts, chartData.ts, getDailyAnalyses tool, workout.ts | Centralized behind `loadDailyAnalyses`/`loadDailyAnalysis`. `analysis.ts`'s per-endpoint narrow reads (`/today`, `/history`, `/training-quality*`) are intentionally NOT migrated — each is a self-contained, single-purpose client-facing read, lower drift risk than the internal agent-facing call sites were. |
| `goal_milestones` | daily.ts (**sole writer of `.status`**); blockSummary.ts (**sole writer of `.checkpoints`**); proposeMilestones.ts (insert on confirm) | chat/agent.ts, getGoalProgress tool, goals.ts route | Centralized behind `loadGoalMilestones`. The status/checkpoints split is intentional and load-bearing — see the comment in blockSummary.ts before changing either writer. |
| `athlete_profiles` | setup.ts, athlete.ts (PUT), data/sync/pipeline.ts (thresholds only) | almost everywhere, via `loadProfile` | `GET /athlete/:id` and `getCyclePosition` tool now route through `loadProfile` too (previously bypassed it with raw snake_case selects). |
| `chat_messages` / `chat_threads` | agents/chat/agent.ts (messages); agents/chat/threads.ts (thread creation); agents/chat/contextWindow.ts (**sole writer** of `chat_threads.rolling_summary`/`.summarized_message_count`) | agents/chat/agent.ts, chat.ts route, agents/chat/threads.ts, agents/chat/contextWindow.ts | No shared loader yet — shapes are consistent today but there's no typed contract enforcing that. Lower priority per the last sweep (single consumer family). `contextWindow.ts` bounds per-turn LLM context: an append-only raw window (grows turn to turn, folded back to ~8 messages in one batch once it passes ~20 — not a continuously-sliding window, which would invalidate provider prompt caching every turn) plus a rolling summary of everything already folded. Otherwise a persisted thread (see `threads.ts` above) would resend its ENTIRE history every turn forever, unbounded cost growth. Distinct from the one-time `chat_summary` `agent_memories` write in agent.ts, which is for OTHER future threads to find via semantic search, not this one's own context. |
| `athlete_profiles.active_chat_thread_id` | agents/chat/threads.ts (**sole writer**) | agents/chat/threads.ts | Server-side "which thread is the athlete currently on" — resolved via `GET /chat/threads/active`, reset via `POST /chat/threads` ("clear context" in the UI). Not part of the general `AthleteProfile` shared type — it's chat-feature-internal state, deliberately kept out of `loadProfile`. `ON DELETE SET NULL` on the FK means a deleted thread naturally clears this rather than dangling. |
| `athlete_notebook` | `agents/notebook/store.ts` ONLY (via `applyNotebookOps` -> pure `planNotebookOps`) | `buildAthleteContext` (agents/planning/athleteContext.ts, for daily/replan/regenerate), the red-flag runner and chat; the `/notebook` route (GET list) and `scripts/completionReport.ts` (`pnpm report:completion`, for the excused-day join) | Read by the planner and chat. The Recovery Agent still does not see it. |
| `athlete_settings` | none yet (rows created by hand / later settings UI) | `settings/loadSettings.ts` (`getThreshold`) | All tunable numbers live in `settings/thresholds.ts`. |
| `chat_messages` / `chat_threads` (Phase 1 columns) | — | — | `seq`, `kind`, `meta`, `extracted_seq` added for the Phase 2 extractor; unused today. |
| `block_summaries` | agents/blockSummary.ts | getBlockHistory tool | Single reader today — no loader yet, same reasoning as chat_messages. |
| `pending_actions` | `agents/tools/pendingActions.ts` | `confirmAction.ts` | `expires_at` set explicitly (default 30 min, configurable per proposal). |
| `agent_memories` | daily.ts, chat/agent.ts (saveMemory tool + thread-summary), memory/embedder.ts | chat/agent.ts only (direct recency query + `match_memories` semantic search) | **Not read by daily.ts/coach/agent.ts directly (the Coach Agent gets the notebook and the recent chat tail via `buildAthleteContext`, agents/planning)** — this is the biggest gap if you want the Coach Agent itself to "remember" things across days; today only chat surfaces it. |

## Phase 2 — capture and visibility

Three ways facts reach `athlete_notebook`, all through one write path:

```
chat tool recordAthleteFact ─┐   (agents/tools/recordAthleteFact.ts → toolOps.ts: toNotebookOps)
post-turn extractor ─────────┼─► applyNotebookOps (store.ts) → pure planNotebookOps (ops.ts) → DB
calendar ingest / UI edits ──┘   (actor: llm | athlete_ui; the evidence rules below apply to the llm actor)
```

`applyNotebookOps` returns `{ applied, rejected, failed }`: `rejected` are pure-check refusals (`invalid`, `unknown_id`, `not_active`, `duplicate`, `bad_dates`, `evidence_required`), `failed` are per-op DB errors (collected, so one failure no longer loses the rest of the batch). A partial unique index on active items turns an exact concurrent duplicate add into a `duplicate`.

**Evidence rules (LLM actor only, `ops.ts`).** Resolving or relaxing an injury/illness item that is safety-protected (health-like AND severity >= `evidenceMinSeverity`, or worsening, or carrying a restrictive effect) needs `evidence`: a verbatim quote (>= 12 chars, >= 2 words, case/punctuation-insensitive, whole words) of an athlete message from this turn/batch AND it must share a content word with the item. An LLM-added health item with no severity gets `evidenceMinSeverity` as its default, so it is gated like any serious one. `recordAthleteFact` also returns `conflicts` (upcoming prescribed workouts that clash with what was just saved, `notebook/conflicts.ts`).

**Extractor.** `agents/notebook/extractor.ts` is pure (`extractOps`, `NOTEBOOK_VOCABULARY`; LLM injected). `extractionRunner.ts` is the glue: `runExtractionForThread` reads `chat_messages` with `kind = 'chat'` and `seq > chat_threads.extracted_seq` (max 60), claims a 5-minute lease (`extraction_lease_until`, conditional on the watermark being unchanged, so concurrent runs yield one winner), extracts, applies with actor `llm`, and only then advances `extracted_seq` (compare-and-set). Any failure (LLM error, a partial or total failed write, watermark write) releases the lease and holds the watermark, so the next run retries. The give-up is bounded: a failed batch advances only past rows at least 48 h old (`advanceSeqAfter` in `extractionPolicy.ts`); newer rows stay unextracted. Retry re-adds are de-duplicated by `planNotebookOps` as same-window duplicates (extractor item of the same thread written at or after the first unextracted athlete message, same kind/subtype/sport, same subject by identity words); updates/resolves are idempotent. Logs carry counts and error class only, never message text. Triggers: after `done` in `api/routes/chat.ts` (awaited post-stream, errors swallowed), `startNewThread` (agents/chat/threads.ts, fire-and-forget for the previous thread), and `runFullDailyCycle` via `runExtractionCatchUp` (threads touched in the last 7 days, up to 5 batches each). Model: `LLM_EXTRACT_MODEL` (falls back to the default model). The rolling/thread summaries are conversation-only; facts live in the notebook.

**Chat stop replaces today.** After a deterministic stop, `api/routes/chat.ts` calls `stopRxRunner` (`agents/safety/stopRxRunner.ts`, pure planner `stopRx.ts`): today's non-rest prescription is replaced with rest through `savePrescription` (intent `safety`, source `safety_stop`), skipped only if same-sport activity minutes today are >= 60% of the prescribed duration (20 min when none is prescribed; a lookup error counts as not done). Then `reconcileCommitted` runs raced against 5 s; on timeout the row stays `provider_sync_pending` for the cron. `stopNotice.ts` words the notice from the outcome (replaced / calendar pending / could not change it).

**Notebook in context.** Chat gets `renderNotebookBlock` (agents/chat/notebookContext.ts) in the volatile slot (`buildCrossSessionSystemMessage`) and in `getThreadContext` for the summary fold prompt; each item carries a `[#xxxxxxxx]` ref the tool can target. The old `saveMemory` tool is gone; legacy `agent_memories` rows of type `note` are no longer retrieved by chat (`pnpm seed:notebook-from-notes` proposes notebook items from them; `--out` writes a file for review, `--apply` adds the edited file; never run unattended). The planner (daily, replan, regenerate, generate) gets the notebook, hard limits from its effects and the chat tail via `buildAthleteContext` (agents/planning/athleteContext.ts; chat tail in chatTail.ts).

**Calendar ingest.** `data/intervals/calendarIngest.ts` is pure (`planCalendarSync`): RACE_A/B/C, SICK, INJURED, HOLIDAY events become notebook items automatically (`autoItem`); NOTE events become proposals the athlete accepts (as event or constraint) or declines. `calendarSync.ts` is the glue and persists `calendar_event_links` (`provider_event_id`, state `ingested | proposed | declined`, fingerprint + meta) so a later edit updates the item, a deletion resolves it (the link is kept if resolving failed, so the next sync retries) and a declined note is not re-proposed. NOTE events whose name is in `athlete_settings.calendar_ignore_names` are skipped (the owner's v1 "Coach Notes"/"AI Coach Analysis" events). `syncCalendar` is called by `runFullDailyCycle` (best-effort) and by `POST /notebook/:athleteId/sync-calendar`.

**Routes** (`api/routes/notebook.ts`, unauthenticated like the rest): `GET /notebook/:athleteId`, `POST /notebook/:athleteId` (ops, actor `athlete_ui`), `POST /notebook/:athleteId/sync-calendar`, `GET /notebook/:athleteId/proposals`, `POST .../proposals/:eventId/accept`, `POST .../proposals/:eventId/decline`. The frontend page `/[locale]/notebook` ("What your coach knows") lists items with edit, resolve, add and the calendar proposals.

**Verification scripts.** `pnpm check:extraction-lease` (real DB; proves concurrent runs yield one set and a killed run is recovered). `pnpm eval:extractor` (real model; scores the 18 transcript fixtures in `agents/notebook/evalFixtures.ts`, costs tokens; target pass rate >= 85%).

## Phase 3a — the prescription write path

Every change to a prescription goes through `savePrescription` (`agents/prescriptions/save.ts`, rules in the pure `decide.ts`). Nothing deletes a prescription row any more, and nothing deletes then inserts.

- **One lock rule:** a row is *locked* when it was pushed to Intervals (`committed_at`) or confirmed in chat (`athlete_confirmed_at`).
- **Three intents:** `system` (daily cron without force, `replanWeekWorkouts`) never changes a locked row; `athlete` (`force`, `POST /analysis/:id/run`, regenerate after confirm, push) may; `safety` (today's readiness is `rest`/`low` and the locked workout violates it) may and records `adapted_reason`.
- **`planDailyWrite`:** if today's row is locked, still satisfies the readiness constraints and the run is not forced, the daily step skips the coach LLM call and the write entirely.
- **Intervals sync is DB-first:** a change to a committed row sets `provider_sync_pending`, then `reconcileCommitted` (`reconcile.ts`) re-pushes it (or deletes the Intervals event for a rest day). It runs right after the change and again at the start of every cron run.
- **`structured()`** takes an optional `check`; violations are fed back inside the same retry loop and exhaustion throws `StructuredValidationError`. `runCoachAgent({ constraints })` validates the output (`validate.ts`) and falls back to a deterministic safe prescription (`fallback.ts`, logged) on exhaustion. A plain LLM error still throws outside the daily run (see the daily pipeline for the fallback there), and the old row stays because nothing was deleted first. The validator also checks structure steps and `phases` against the day's limits (bands in `validate.ts`, placeholders pending coach review) and compares sports by canonical name (`utils/sport.ts`).
- **Columns:** `athlete_confirmed_at`, `adapted_reason`, `source` (migration `phase3a_prescription_lock.sql`; apply it before running the daily cycle, regenerate or push — those writes fail without it).
- **Not yet:** weekly slots (`slot_no`, Phase 5). Notebook effects as constraints were built in Phase 3b (next section).

## Phase 3b — the notebook drives the day

What the athlete says (and what the body data shows) becomes a hard limit on the day's workout, and every prescription records why it is what it is. Migration `db/migrations/phase3b_decision_trace.sql` adds `prescribed_workouts.decision_trace`; apply it before the daily cycle, replan or regenerate run, because their writes include that column and fail without it.

- **`composeDayContext`** (`agents/prescriptions/dayContext.ts`, pure) merges readiness constraints with the active notebook effects resolved by `resolveDayEffects`. Strictest wins: `restOnly` is readiness or an `unavailable` effect; `noIntensity`, `avoidSports` and per-sport restrictions are unions; `maxDurationMin` is the minimum of explicit `max_duration` effects (minutes) and the illness return ramp, which is `floor(todayMaxHours x 60 x durationFractionCap)`. Effects can only tighten.
- **Planned sessions:** `plannedSessionFor` returns an athlete-planned session for the date only if it violates none of the day's constraints; otherwise it is skipped (and listed in `skippedPlanned`). It reaches the coach as `userRequest` (sport and exact duration, "do not exceed" intensity) only when no explicit request exists.
- **Return ramp inputs:** `loadPlanningNotebook` also loads recently inactive items (updated within `illnessReturnDays` + 1 days) so a resolved illness still drives the ramp; only effects and conflict computations see them, the coach notebook text, FTP-test detection and the red-flag tier use active items only.
- **`buildAthleteContext`** (`agents/planning/athleteContext.ts`, glue) loads notebook, effect thresholds and the chat tail (`chatTail.ts`), calls `composeDayContext`, and renders the coach's context: a "HARD LIMITS TODAY" block (so the model plans within limits from the start; the Phase 3a validator and fallback remain the enforcement), the planned session, the notebook block and the chat tail. It replaces `loadConversationContext`, which is removed; legacy `note` memories are no longer given to the planner. Call sites: `agents/daily.ts` (daily step and `replanWeekWorkouts`) and `api/routes/workout.ts` (regenerate).
- **Red flags are deterministic code, never an LLM decision.** (1) Symptoms: `detectSymptoms` (`agents/safety/symptoms.ts`, EN/DE keywords with negation and past-tense handling) runs in `api/routes/chat.ts` before the model. `stop` writes a `stopItem` through `applyNotebookOps` (actor `system`), streams a fixed notice, persists both messages and skips the LLM entirely; `checkin` passes a `safetyNote` to the chat agent. The only downgrade of a stop to a check-in is the exertion rule: a single short sentence (at most 12 words, no comma) that reports breathlessness or a racing heart in-effort after a named interval/sprint/climb, with no rest, recency, "even/easy/worse/never/like this" or after/persistence cue anywhere in the message. (2) Physiology: `runPhysioRedFlags` (`agents/safety/redFlagRunner.ts`) runs in the daily step and evaluates `evaluatePhysio` (baseline = days today-42..today-8, consecutive calendar days of resting-HR delta / low HRV). Soft tier writes a health item tagged `red_flag_soft` with `no_intensity` for two days; hard tier writes one tagged `red_flag`, `no_intensity`, no `endsOn`, never auto-resolved: only the athlete clears it (notebook panel, or chat with a verbatim quote). **Acknowledgement:** after the athlete clears a physiological hard flag, `acknowledgedFlag` suppresses re-adding for `redflag.ack_days` (3) days from the local clear day while resting HR is not more than `ack_rhr_margin_bpm` (2) higher and HRV not more than `ack_hrv_margin_pct` (10) lower than on the clear day; missing markers or a lookup error mean not acknowledged. Symptom flags are never acknowledged; the settings are `lower_is_safer`. A today row without rhr/hrv no longer disables detection. Soft signals never produce a "see a doctor" message. Thresholds are `redflag.*` keys in `settings/thresholds.ts`.
- **`system` actor:** deterministic writers use `actor: "system"` (item `source` `"system"`): it bypasses the LLM-only evidence gates like the athlete UI, but is distinct for provenance.
- **Decision trace** (`agents/prescriptions/trace.ts`, pure): `buildTrace` stores facts, not model reasoning (lock state, readiness, limits, applied notebook items truncated to 80 chars, planned session, fallback, red-flag tier, model id). It is saved with the row through `savePrescription`. `explainTrace` turns it into plain sentences server-side; `GET /analysis/:id/today` returns them as `explanation: string[]` (empty on no or malformed trace) and the dashboard shows them in a "Why this workout" expander.
- **Kept decisions** are recorded too: when a locked workout is left alone (daily or replan), the optional `recordTrace` dep (`prescriptionDeps.ts`) updates only `decision_trace` ("Kept your workout as it was...").
- **Known limits (pending clinician review):** see `docs/superpowers/next-steps.md` (pain rule without hysteresis, generic red-flag numbers and keywords, Recovery Agent does not read the notebook, chat stop skips the LLM).

## Phase 3c — progression and adherence

Migration `db/migrations/phase3c_adherence.sql` adds the `day_reasons` table and `athlete_settings.last_ftp_test_on` / `ftp_test_every_blocks`. Every consumer degrades without it (see "Failure behaviour" below). Nothing here writes FTP anywhere and nothing overrides a hard limit: progression is soft context for the coach.

- **Day state** (`data/processors/adherence.ts`, pure, `classifyDay`). "Adherence" means a matching activity happened, independent of whether the workout was pushed. Order of trust: (1) the athlete's manual pick (`day_reasons.reason = did_differently` with an activity) -> `done_manual`; (2) Intervals pairing (`paired_event_id` equals the prescription's `provider_event_id`, only when committed) -> `done_paired`; (3) the activity name contains `eventNameFor(...)` -> `done_named`; (4) the estimator -> `done_estimated` (`high` confidence on a "match", `probable` otherwise), except that a moderate/hard prescription matched only by duration (no IF, no structure score) gives `unverified`; (5) excused (an active notebook excusing effect, or a reason in `busy | planned_rest | sick`); (6) `pending` if the date is today or later; (7) `missed`. `adherenceRates` = done / (done + missed); excused, pending and `unverified` are left out. `unverified` is neither done nor missed: it is tappable (candidate = the activity; "I did something else" makes it `done_manual`), is no evidence for the ladder, is excluded from the week funnel denominator and the weekday profile and is reported as its own count. A `did_differently` tap on a two-session day completes only the matching session; the other stays `missed` (per-date `day_reasons`). `classifyCompletion` (the older commit-rate) is untouched and stays a secondary number.
- **Estimator** (`data/processors/sessionMatch.ts`, pure, `matchSession`). Only used where the first three signals cannot identify the activity (e.g. a workout loaded on a trainer app but recorded without the file name). Requires the same sport family. Weighted score: duration 0.4 (tolerance 10%, linear to 0 at 40% off), intensity factor 0.3 (per-intensity band: easy 0.40-0.75, moderate 0.70-0.88, hard 0.78-1.15; unknown IF is neutral 0.5), and for bike only a structure score 0.3 when there are hard phases (>= 90% FTP) and an FTP: minutes of Intervals `WORK` efforts at or above 0.92 x the lowest hard-phase power vs the prescribed hard minutes. Weights are renormalised when structure is not available. Verdict: `match` >= 0.75, `probable` >= 0.55, else `unlikely`. Inputs are `agent_output.phases` (minutes and % FTP), `activity_intervals` WORK efforts (>= 2 min for adherence matching, the FTP check and the Phase 4 shortfall; the key-session ladder loads WORK efforts >= 20 s, and a ride with power but no work efforts counts as 0 work minutes; minutes and average watts), duration, sport and intensity factor (stored as a percentage; the glue converts to a fraction). Run, swim and other sports are matched on sport, duration and IF only.
- **Key-session ladder** (`agents/progression/progression.ts`, pure, `computeLadder`). Per energy system over the last 28 days of prescriptions with `session_type = "key"` (excused and pending ignored). Anchor = the best work minutes achieved, each session capped at its own prescribed work (fallback: median prescribed), so a lower target never feeds back. The target is rate-limited to at most one step (x1.12) above the highest prescribed work among sessions >= 14 days old (else the smallest prescribed). Sessions without measurable power or FTP are "no evidence" (excluded, never a failure); a powered ride with no WORK efforts counts as 0. A key session "went as prescribed" if it was done, work minutes achieved >= 90% of prescribed (when known) and RPE <= 8. `regress` (x0.85) on RPE >= 9, a `tired` miss, >= 2 unexcused misses or an interruption (pain only at stop severity, when worse, or with a restrictive effect; illness unchanged); a single unexcused miss holds; `advance` (x1.12) when >= 70% went as prescribed; otherwise `hold`. The intensity band is the system centre +-3 points of FTP (tempo 85, threshold 97, vo2max 112, anaerobic 130). When the FTP state is `diverged` the target minutes are still given but intensity is held (`intensityHold`). All constants are generic defaults pending review.
- **FTP trust** (`ftpTrust.ts`, pure). The profile FTP (the athlete's tested number) is the working number. Intervals' rolling eFTP (median of `icu_rolling_ftp` over 21 days, at least 3 points) is an early-warning signal. Own recent efforts (56 days) can support the profile FTP: a 3.5-6.5 min effort at >= 107% of FTP, or an effort >= 18 min at >= 97% (that one also verifies threshold). State: `diverged` when the gap exceeds 8% and no effort supports the number, `drifting` above 3%, else `consistent`. A test is due when `blocksSinceTest >= ftp_test_every_blocks` (default 3), when diverged, or when threshold is unverified and the gap exceeds 8%. The system only recommends; the athlete decides and updates Intervals.
- **Goal gap check** (`gapCheck.ts`, pure, `evaluateGap`). Arithmetic and honesty, not a decision: required compounded % per 4-week block vs a conservative 1%, typical 2% and ceiling 4% ramp; verdicts `achieved | past_due | on_track | stretch (> 2%) | unlikely (> 4%)` plus scenario FTPs and a plain message. The coach is told to discuss it and to record any goal change through the existing `proposeMilestones` confirm flow.
- **`day_reasons` and the tap** (`api/routes/adherence.ts`, mounted at `/adherence`). `GET /:athleteId/unresolved?days=14` reads fresh (the 60 s progress memo is bypassed and invalidated on every reason write) and honours `bundle.incomplete`; it returns up to 3 newest `missed` days with no reason, plus same-date activities as candidates. `POST /:athleteId/reason` upserts one row per (athlete, day) with a reason in `tired | busy | sick | planned_rest | did_differently | other` (`did_differently` needs an activity of that date). `busy`, `planned_rest`, `sick` excuse the day; `tired` and `other` count as a miss with a reason; `did_differently` counts as done. `sick` also adds an illness notebook item (actor `athlete_ui`) so the return ramp and limits apply. A missing table answers 503 with a plain message. The dashboard shows a "Missed sessions" prompt.
- **Commit profile** (`commitProfile`, pure) is soft context (per weekday: done-rate, median and P80 actual minutes) rendered as a "WEEKDAY PATTERN" line: size sessions near the usual duration on weak days, place key sessions on reliable days. Not enforced.
- **Where it is injected.** `progressData.ts` (glue) loads inputs once (`loadProgressInputs`: 90 days of prescriptions, activities, WORK efforts, notebook, reasons, FTP settings, the active FTP milestone) and `buildProgressContext` renders the sections (`progressContext.ts`, pure). `buildAthleteContext` appends them after the notebook block (planner, regenerate, replan): KEY-SESSION PROGRESSION, FTP CHECK, GOAL REALISM, ADHERENCE, WEEKDAY PATTERN. The chat goal context (`buildGoalContext` in `agents/chat/agent.ts`) takes only FTP CHECK and GOAL REALISM. `agents/chat/prompt.ts` holds the static guidance for the gap conversation. `scripts/completionReport.ts` prints adherence and the weekday profile.
- **Decision trace.** `buildProgressContext` also returns up to 3 short `traceLines` (ladder targets, FTP check state, goal-gap verdict when stretch/unlikely/past due); `buildAthleteContext` exposes them as `progressTrace`, `buildTrace` stores them as `progress` (each cut to 120 chars) and `explainTrace` renders them as "Progression: ..." sentences for the "Why this workout" expander.
- **FTP test day** (`ftpTestSection` in `progressContext.ts`, wired in `buildAthleteContext`). The coach's rules forbid hard sessions in recovery weeks, so a test needs an explicit exception that the athlete schedules: a notebook item `kind: "intent"`, tag `ftp_test`, `startsOn = endsOn = <date>`, effect `planned_session` (bike, hard), created in chat (`recordAthleteFact` and the extractor rule 6 describe it; eval fixture "schedules an FTP test") or on the notebook page. On the day the context says the recovery-week rule is suspended for this one session while the HARD LIMITS and readiness still win (the planner constraint check is unchanged, so a rest or low-readiness day still refuses the test). The day before: easy or rest; the day after: easy recovery. The athlete picks the protocol and updates FTP in Intervals themselves. `syncAthleteThresholds` (`data/sync/pipeline.ts`) then resets `athlete_settings.last_ftp_test_on` to today (athlete timezone) when the Intervals FTP differs from the stored profile FTP by >= 2 W (best effort, errors swallowed, class name only).
- **Failure behaviour.** Progress context is advisory and fails open: every step in `loadProgressInputs` is wrapped, a failure returns what was computed so far (or empty sections) and logs only the error class, and `buildAthleteContext` also `.catch`es the whole call. This is the opposite of the notebook and limits, which fail closed (a notebook read error stops planning). Without the migration, `day_reasons` reads are treated as empty, `loadFtpTestSettings` falls back to defaults, the tap endpoints answer 503 and the test-date reset is skipped.
- **"Today" in routes and tools** is now the athlete's timezone (`todayFor(profile.timezone ?? "UTC", ...)`, or `loadAthleteToday` in `db/loaders.ts` where no profile is loaded): analysis routes, goals route and tools, regenerate and push routes, chat schedule/goal context, `replanWeekWorkouts` and `runBlockSummary` defaults. Rolling-window arithmetic (`since` N days ago in loaders and tools) is still UTC.

## Known gaps / deliberately deferred (not fixed in this pass)

- Notebook effects drive the planner's hard constraints through `buildAthleteContext`; legacy `agent_memories` notes are no longer given to the planner.
- The daily Coach Agent now receives this cycle week's sessions (`agents/weekContext.ts`).
- "Today" uses the athlete timezone in `daily.ts`, routes and tools (Phase 3c). Rolling `since N days ago` windows in loaders and a few tools, and pure-processor `today` defaults, are still UTC.
- `activity_intervals` (pace/power/HR per rep) is synced for every run/ride but never compared against what was prescribed — `execution_tag` is derived from duration/TSS/RPE only (workoutCompliance.ts), not interval-level execution.
- The reflection capture (`saveWorkoutReflection`) only fires through chat — an athlete who never opens chat will only ever have the deterministic `execution_tag`, never a `reflection_note`. No backfill was built for either column; both are forward-only from whenever this shipped.
- `post_workout_analysis` (analysis.ts) is generated on-demand from the UI and cached, but nothing else in the backend reads it back.
- `chat_messages`/`chat_threads`/`block_summaries` don't have dedicated loaders yet (low risk today — revisit if a second consumer shows up).
- The rolling-summary fold in `contextWindow.ts` only fires once 10+ messages have overflowed the recent window — a burst right at that boundary could theoretically fire on back-to-back turns before settling, but never more than that (it always folds the full overflow, not a fixed chunk, so it can't fall behind).
- `analysis.ts`'s many narrow, single-purpose `daily_analyses`/`prescribed_workouts` reads that serve exactly one client-facing endpoint were left as raw selects rather than migrated to loaders, to avoid touching public API response shapes.
