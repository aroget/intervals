# Next steps — coaching loop (as of 2026-12-01)

Branch `feat/coaching-loop` (about 45 commits, not merged, not pushed). Phase 0 and Phase 1 are built, reviewed and live (migrations applied). Design: `specs/2026-11-30-athlete-notebook-and-proactive-coaching.md`. Plans: `plans/2026-11-30-phase-0-…`, `plans/2026-12-01-phase-1-…`.

## Decisions waiting on you
1. Merge `feat/coaching-loop` now, or keep building on it? (Recommended: merge. Safe either way.)
2. ~~Phase 0-SEC (backend auth)~~ Decided 2026-12-01: leave auth as it is for now (single user). Revisit before any second user or public deployment; `/notebook` and the push route's `{workout}` write are unauthenticated.

## Small things to close first
- Push today's workout from the dashboard twice: expect one Intervals event, `created: true` then `false` (the one Phase 0 live check not done; creates a real event, so you trigger it).
- Your uncommitted change in `apps/frontend/.../dashboard/page.tsx` is still sitting in the working tree.
- Done 2026-12-01: duplicate `chat_summary` rows deleted (194), 2025 history imported (309 activities, 439 wellness days; activity intervals/streams not fetched).

## Phase 2 built — what is left to verify live
Built on branch `feat/phase-2-capture` (plan: `plans/2026-12-01-phase-2-capture-and-visibility.md`); the migration is applied (2026-12-01). The "must be done before any LLM can write the notebook" safety items from Phase 1 are done: evidence tied to the item (verbatim quote plus a shared content word), default severity for LLM-added health items, `isMissingTableError` narrowed, concurrent-add race closed by a unique index, per-op failure collection. Backend auth stays deferred by owner decision (see above).

Still to check live:
1. `pnpm check:extraction-lease` (backend): already passed once on 2026-12-01; re-run after any change to the runner.
2. `pnpm eval:extractor` (backend): pass rate should be >= 85%. Uses the real model and costs tokens, so you run it.
3. Set the calendar ignore list so your old coach-notes events are not proposed:
   `INSERT INTO athlete_settings (athlete_id, calendar_ignore_names) VALUES ('<athlete id>', ARRAY['<name of your old coach-notes events>']) ON CONFLICT (athlete_id) DO UPDATE SET calendar_ignore_names = EXCLUDED.calendar_ignore_names;`
4. Seed from the 77 legacy notes: `pnpm seed:notebook-from-notes --out notes.json` (real model, reads your data), edit the file, then `--apply notes.json`.
5. Chat check: tell the coach "my left knee has been sore since Sunday" and confirm an item appears on `/en/notebook`.
6. Manual check of the notebook page: edit, resolve, add an item, accept/decline a calendar proposal.
7. Trigger `POST /notebook/:athleteId/sync-calendar` once and confirm RACE/SICK/INJURED/HOLIDAY events are ingested and NOTE events show up as proposals.

## Phase 3a–3c — make the notebook drive the daily workout
- 3a: BUILT on branch `feat/phase-3-prescriptions` (plan `plans/2026-12-01-phase-3a-prescription-infrastructure.md`, reviewed; nothing run live). To verify: the owner applies `db/migrations/phase3a_prescription_lock.sql` FIRST (the daily cycle, regenerate and push fail without the new columns), then push a workout and run the cron: `select workout_date, source, committed_at, athlete_confirmed_at from prescribed_workouts order by workout_date desc limit 5;` must show the pushed workout unchanged. Known follow-ups: the `daily_analyses` insert happens before the prescription step, so a failure there leaves an analysis without a workout until a forced run; the replan route still calls the coach for unlocked days only (locked ones are skipped before the LLM).
- 3b: BUILT on branch `feat/phase-3b-planner` (plan `plans/2026-12-02-phase-3b-notebook-drives-planner.md`; nothing run live).
  **FIRST: apply `apps/backend/db/migrations/phase3b_decision_trace.sql`. Until it is applied the daily cycle, replan and regenerate FAIL, because their writes include the `decision_trace` column.**
  Then verify:
  1. After the next daily run, open the dashboard and check the "Why this workout" expander shows sensible sentences.
  2. Chat: "no hard efforts until Friday because of my knee", then regenerate today's workout: it must not be hard.
  3. Chat: "chest pain when I run": expect the fixed safety notice (no LLM reply), an "intensity paused" item on `/notebook`; clear it there.
  4. Red-flag numbers (`redflag.*`) and the symptom keyword list are generic defaults awaiting the clinician review.
  Known limitations for the clinician review: (a) the pain rule has no hysteresis: pain that drops from >=4 to 3 stops restricting immediately (spec wants it to stay stopped until <=2 for 2 days), and with default thresholds the "clear" rule is effectively unreachable; (b) red-flag numbers and symptom keywords are generic defaults; (c) the Recovery Agent still does not see the notebook; (d) the chat symptom stop skips the LLM entirely.
  Phase 3c remains.
- 3c: progression slice (key-session ladder, goal gap check, FTP checkpoint, commit-rate reason tap, `commitProfile`). FTP lives in `sportSettings[].ftp` (bike); `icu_rolling_ftp` is the trend signal; never write FTP back automatically (check whether the API allows it before building `commitProfile`).
- Use these completion semantics: done_paired / done_unpaired (Intervals only pairs on-target runs) / inferred commit from a name match / not_done. Today: commit rate ~0.35, completion given commit 1.0 over 90 days.
- GATE after 3c: use it for 2–3 weeks, then decide on Phases 4–6.

## Later
- Phase 4 weekly review, 5a weekly plan (shadow), 5b daily ladder + dashboard week view, 6 close the loop, 7 docs.
- Completion polish: match moved workouts by `paired_event_id` across all activities; treat today's unpushed prescription as pending; excuse only items that actually restrict (not mild soreness).
- Small: migration has no down-migration; `SPORTS` vs `SPORT_TYPES` can drift; `DEFAULT_SETTINGS` shared object.
- Open verification items: clinician review of safety numbers before any second user; Gate P (multi-user) is documented but unscheduled.

## Phase 3b review outcome (2026-12-02) — what to know before relying on it
- The chat symptom stop is deliberately cautious: an unambiguous current symptom ("chest pain", "I fainted this morning", "Herzrasen in Ruhe") skips the coach, shows a fixed notice and creates an open-ended `red_flag` health item that only YOU can clear on `/notebook`. A false positive therefore pauses intensity until you clear it. Ambiguous phrases (dizzy, short of breath, heart racing without "at rest", Kreislaufprobleme) only make the coach ask a check-in question.
- Red-flag items cannot be updated or resolved by the chat LLM (`system_protected`); only you (UI) or the system can.
- The planner fails closed: if the notebook cannot be read, the daily step keeps the existing prescription and skips generation (and replan skips that date). Because the analysis row is already stored, a skipped day is only regenerated by a forced run (`POST /analysis/:id/run`) — known follow-up.
- A hard red flag you clear is re-added by the next cron run if the markers are still off baseline.
