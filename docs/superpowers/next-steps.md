# Next steps — coaching loop (as of 2026-12-01)

Branch `feat/coaching-loop` (about 45 commits, not merged, not pushed). Phase 0 and Phase 1 are built, reviewed and live (migrations applied). Design: `specs/2026-11-30-athlete-notebook-and-proactive-coaching.md`. Plans: `plans/2026-11-30-phase-0-…`, `plans/2026-12-01-phase-1-…`.

## Decisions waiting on you
1. Merge `feat/coaching-loop` now, or keep building on it? (Recommended: merge. Safe either way.)
2. ~~Phase 0-SEC (backend auth)~~ Decided 2026-12-01: leave auth as it is for now (single user). Revisit before any second user or public deployment; `/notebook` and the push route's `{workout}` write are unauthenticated.

## Small things to close first
- Push today's workout from the dashboard twice: expect one Intervals event, `created: true` then `false` (the one Phase 0 live check not done; creates a real event, so you trigger it).
- Your uncommitted change in `apps/frontend/.../dashboard/page.tsx` is still sitting in the working tree.
- Done 2026-12-01: duplicate `chat_summary` rows deleted (194), 2025 history imported (309 activities, 439 wellness days; activity intervals/streams not fetched).

## Phase 2 — capture and visibility
Plan written (2026-12-01): `plans/2026-12-01-phase-2-capture-and-visibility.md` (11 tasks, branch `feat/phase-2-capture`). Next: execute it with subagent-driven development; the owner applies the Task 1 migration first. Original scope notes below.
Chat tool `recordAthleteFact` replacing `saveMemory`, post-turn extractor (CAS watermark on `extracted_seq`, catch-up in the cron), summary changes, notebook-in-chat context, "What your coach knows" panel, Intervals calendar ingest (RACE/SICK/INJURED/HOLIDAY auto, NOTE as proposals; ignore the "Coach Notes"/"AI Coach Analysis" events, those are your v1), fixture evals.

**Must be done before any LLM can write the notebook (carried from Phase 1 reviews):**
- Backend auth: deferred by owner decision (see above). Not a Phase 2 blocker.
- Evidence rule for resolving health items is too loose: any 12+ char quote from any athlete message passes. Tie it to the item (shared content word, stopwords) or add a second-pass check.
- Gate LLM-added health items that have no severity (currently never gated); extractor must default severity.
- `isMissingTableError` (settings/) should match only codes `42P01`/`PGRST205` plus exact fallback messages, so a permission error can't silently reset tightened safety thresholds.
- Concurrent-add race: partial unique index on active items, or per-athlete lock.
- Per-op failure collection in `applyNotebookOps` (currently a mid-batch DB error returns 500 and loses `applied`).
- Minor: `normText` strips punctuation without a space; add-dedupe ignores the batch working copy; `sourceMessageAt` is unvalidated.

## Phase 3a–3c — make the notebook drive the daily workout
- 3a: `savePrescription` single write path, single lock rule (committed or confirmed workouts only change by a safety trigger or explicit action), `structured()` validator hook + safe fallback, `provider_sync_pending` writers and `reconcileCommitted()`. Fixes daily runs / regenerate / replans overwriting workouts you already pushed.
- 3b: `buildAthleteContext` into daily/regenerate/replan, effects → caps, `planned_session`, illness return ramp, red-flag layer, remove `loadConversationContext`. Also: bound tightening threshold values; pain-clear rule is an `updatedAt` proxy and lifts "worse" items; `planned_session` must not override health restrictions; map `EffectThresholds` to `getThreshold` keys.
- 3c: progression slice (key-session ladder, goal gap check, FTP checkpoint, commit-rate reason tap, `commitProfile`). FTP lives in `sportSettings[].ftp` (bike); `icu_rolling_ftp` is the trend signal; never write FTP back automatically (check whether the API allows it before building `commitProfile`).
- Use these completion semantics: done_paired / done_unpaired (Intervals only pairs on-target runs) / inferred commit from a name match / not_done. Today: commit rate ~0.35, completion given commit 1.0 over 90 days.
- GATE after 3c: use it for 2–3 weeks, then decide on Phases 4–6.

## Later
- Phase 4 weekly review, 5a weekly plan (shadow), 5b daily ladder + dashboard week view, 6 close the loop, 7 docs.
- Completion polish: match moved workouts by `paired_event_id` across all activities; treat today's unpushed prescription as pending; excuse only items that actually restrict (not mild soreness).
- Small: migration has no down-migration; `SPORTS` vs `SPORT_TYPES` can drift; `DEFAULT_SETTINGS` shared object.
- Open verification items: clinician review of safety numbers before any second user; Gate P (multi-user) is documented but unscheduled.
