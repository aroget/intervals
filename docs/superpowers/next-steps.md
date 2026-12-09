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
- 3c: BUILT on branch `feat/phase-3c-progression` (plan `plans/2026-12-02-phase-3c-progression-adherence.md`; nothing run live; architecture in `apps/backend/ARCHITECTURE.md`, "Phase 3c").
  **FIRST: apply `apps/backend/db/migrations/phase3c_adherence.sql`.** Until it is applied the "Missed sessions" tap endpoints answer 503, reasons and the FTP test settings read as empty (progress context still works with defaults), and the automatic test-date reset is skipped. Nothing else breaks.
  Your FTP test is planned for the recovery week of the current block. Schedule it by telling the coach in chat: "I'll do my FTP test on <date>". That records an `ftp_test` intent item (check it on `/en/notebook`); on that date the coach is allowed one hard session despite the recovery week (hard limits and readiness still win), the day before is easy, the day after is recovery. After the test, update your FTP in Intervals: the next sync sees the change (>= 2 W) and resets `athlete_settings.last_ftp_test_on` itself. To set it by hand: `insert into athlete_settings (athlete_id, last_ftp_test_on) values ('<id>', '<date>') on conflict (athlete_id) do update set last_ftp_test_on = excluded.last_ftp_test_on;` (optionally also `ftp_test_every_blocks`, default 3).
  Then verify:
  1. Dashboard: a "Missed sessions" prompt appears for past prescribed days without a matching activity; tap a reason and confirm it disappears (and `sick` adds an illness item).
  2. Ask the coach "is my FTP goal realistic?": it must answer with the numbers from the context (required % per block, scenario FTPs).
  3. After the next daily run, check the "Why this workout" text and the FTP CHECK wording (is it plain and correct for your numbers?).
  4. `pnpm report:completion` (read-only) to see adherence and the weekday profile.
  Known limits: estimator thresholds (match 0.75 / probable 0.55, IF bands) and the ladder/ramp percentages (+12%, x0.85, 70%, +-3 band, FTP-trust 3%/8%, gap 1/2/4% per block) are generic defaults pending the coach review; for bike the estimator only compares `agent_output.phases` structure (run/swim structure is not compared, only sport, duration and IF); auto-push of the daily suggestion is not built; FTP is never written automatically (to Intervals or the profile); the 3c review notes (see the plan and the task reports) are still open.
- Use these completion semantics: done_paired / done_unpaired (Intervals only pairs on-target runs) / inferred commit from a name match / not_done. Today: commit rate ~0.35, completion given commit 1.0 over 90 days.
- GATE after 3c: use it for 2–3 weeks, then decide on Phases 4–6.

## Phase 4 — weekly review (read-only)
Plan: `plans/2026-12-02-phase-4-weekly-review.md`. Migration `phase4_week_reviews.sql` is applied; first live write done (4 rows). Nothing about workouts changes.
- What it does: after the daily analysis (cron/CLI only, never the Vercel `POST /sync`), `runWeekBoundary` recomputes every finished, unfinalized cycle week in a 4-week lookback into `week_reviews` (flags, tier `ok|strained|debt|insufficient`, cause `external|training|unexplained|adherence|none`, funnel, metrics). A week is finalized once `today > week_end + 14` (the reason-tap window). Weeks with any failed data load are skipped, never stored half-computed. The dashboard "Last week" card reads `GET /review/:athleteId/latest`.
- CLI (from `apps/backend`): `pnpm week-review --week <date>` (dry run), `--backtest [--weeks N]` (dry run, flags over history), `--write` (runs the boundary step). `pnpm daily-cycle --no-boundary` skips it.
- Verify live: open the dashboard card; run `pnpm week-review --backtest` and read the flags against how those weeks felt (3 of 12 weeks had `hrv_suppressed`); after the next cron run check that `week_reviews` has the newest finished week.
- Known limits: `subjective_strain` has no data (no RPE logged), `easier_than_prescribed` is mostly null (needs key sessions that were pushed, done and have interval data); review thresholds are defaults (`review.*` in `settings/thresholds.ts`) pending coach review; the review sentences are English-only; items with subtype `other` count as stressors (a long-running `other` constraint will make a strained week read as `external`); one prescription per (date, sport) (`rxByKey`); lookback weeks before `cycle_start_date` wrap modulo 4; a rare overlapping-run race can un-finalize a week and it heals on the next run; the coach does NOT see the review yet (deferred: it would change prescriptions before the review is verified); no `m` multiplier or counterfactual (Phase 5/6).
- Relation to `block_summaries`: that table is one row per finished 4-week block (totals); `week_reviews` is a weekly diagnosis. Rolling weekly tiers up into the block summary is an idea, not built.

## Later
- Phase 5a weekly plan (shadow), 5b daily ladder + dashboard week view, 6 close the loop, 7 docs.
- Completion polish: match moved workouts by `paired_event_id` across all activities; treat today's unpushed prescription as pending; excuse only items that actually restrict (not mild soreness).
- Small: migration has no down-migration; `SPORTS` vs `SPORT_TYPES` can drift; `DEFAULT_SETTINGS` shared object.
- Open verification items: clinician review of safety numbers before any second user; Gate P (multi-user) is documented but unscheduled.

## Phase 3b review outcome (2026-12-02) — what to know before relying on it
- The chat symptom stop is deliberately cautious: an unambiguous current symptom ("chest pain", "I fainted this morning", "Herzrasen in Ruhe") skips the coach, shows a fixed notice and creates an open-ended `red_flag` health item that only YOU can clear on `/notebook`. A false positive therefore pauses intensity until you clear it. Ambiguous phrases (dizzy, short of breath, heart racing without "at rest", Kreislaufprobleme) only make the coach ask a check-in question.
- Red-flag items cannot be updated or resolved by the chat LLM (`system_protected`); only you (UI) or the system can.
- The planner fails closed: if the notebook cannot be read, the daily step keeps the existing prescription and skips generation (and replan skips that date). Because the analysis row is already stored, a skipped day is only regenerated by a forced run (`POST /analysis/:id/run`) — known follow-up.
- A hard red flag you clear is re-added by the next cron run if the markers are still off baseline.

## Post-merge review fixes (2026-12-02)
Branch `fix/post-merge-review`; plan `plans/2026-12-02-post-merge-review-fixes.md` (A1-A7 safety, B1-B5 behaviour, C batch). Not pushed. Merging to `main` deploys, and the cron runs `main` code the next morning.

### Migration
- `apps/backend/db/migrations/post_review_rx_source.sql` adds `safety_stop` to the `prescribed_workouts.source` CHECK. It must be applied **before merging** (A7 writes that source). Applied by the owner 2026-12-09; verify the first chat stop reports success (the notice says today's workout is now rest, not "could not change it"). Without it the write fails and the notice says so truthfully.

### Live behaviour that changes after merge (watch these)
- **A1:** after an illness is resolved (chat, /notebook or a deleted Intervals SICK marker), the next `illnessReturnDays` days have no moderate/hard intensity and a duration cap (0.6 x day max). This is the intended spec behaviour, which never worked live.
- **A2, tighter:** more chat messages trigger the deterministic stop: "never had X like this", past-tense or heavy chest tightness, "couldn't breathe", "could barely breathe" at rest, "left arm hurts", German singular forms, "konnte nicht atmen", "kaum Luft", "zusammengebrochen", "Herz hat gerast". Sofa collapse and "didn't faint" no longer stop.
- **A2, looser (OWNER DECISION, bounded):** the exertion downgrade is an allow-list. A message becomes a check-in instead of a stop only if it is a single short sentence of at most 12 words, has no comma, is framed as an in-effort report (a named interval/sprint/climb), and has no after/persistence cue (after, since, still, anymore, since then, nachher, immer noch ...) anywhere in the message. Anything else stays a stop.
- **A3:** red flags run before the recovery agent, so they work during an LLM outage. In the daily run, a recovery-agent failure continues with a conservative stand-in (readiness `low`, no hard intensity) that is not stored in `daily_analyses`; a coach error on a safety/limit day falls back to the deterministic easy/rest prescription (trace "fallback used"). Consequences: a recovery-LLM outage now replaces a locked hard session (readiness low means a safety intent). "Next run retries" is only true for a manual run: the cron is once a day, and replan/regenerate then use yesterday's analysis or the readiness score. A manual `/analysis/:id/run` also falls back on any error on limit days. The trace does not say that recovery failed. An `existingAnalysis` branch in the daily step is dead code.
- **A4:** more coach outputs fail validation (hard structure under an easy label, structure over the cap, "Run" vs "run"), so more retries and fallbacks. Pushed or confirmed rows that break a new limit are replaced for safety by the morning cron.
- **A5:** the coach can no longer resolve or downgrade a health item from a quote that only shares a generic word. Marking an item worse still works. Items with no specific word ("Sick") and German quotes about English summaries must be cleared on /notebook.
- **A6 (loosening, bounded, OWNER DECISION):** a physiological hard flag the athlete clears is not re-added for `redflag.ack_days` = 3 days (from the local clear day, per clear) while resting HR is not more than 2 bpm higher and HRV not more than 10% lower. A today row without rhr/hrv no longer disables detection (tightening). `ack_days` = 0 restores re-adding every morning.
- **A7:** a chat stop replaces today's workout with rest (source `safety_stop`) and removes the pushed Intervals event (waits at most 5 s for Intervals; otherwise `provider_sync_pending` and the next cron syncs it). `done_already`: the replacement is skipped only when same-sport activity minutes today are >= 60% of the prescribed duration (20 min if the prescription has no duration). A later cron run the same day may turn that rest into an easy session, never harder; the notice says "any plan will be easy at most".
- **B2 ladder:** the target is anchored on the best achieved work in the 28-day window, each session capped at its own prescribed work. Rate limit: the target is at most one step (x1.12) above the highest prescribed work among sessions >= 14 days old, else above the smallest prescribed. Any unexcused miss holds the ladder; regress only on RPE >= 9, a `tired` miss, >= 2 unexcused misses or an interruption. Pain counts as an interruption only at stop severity, when worse, or with a restrictive effect.
- **B3:** a powered ride with no WORK efforts counts as 0 work minutes (not unmeasured). Unmeasurable key sessions (no power or no FTP) are no evidence: excluded from the ratio, never a failure. The ladder loads WORK efforts >= 20 s; adherence matching, FTP check and the Phase 4 shortfall keep >= 120 s through `forAdherence`.
- **B4 / C5 (adherence, not safety):** an unpowered moderate/hard session matched only by duration shows as `unverified` (neither done nor missed) in the tap list; tapping "I did something else" makes it `done_manual`. Week reviews show fewer "done" sessions for such days until tapped. On a two-session day a did-differently tap completes only the matching session.
- **B5:** after any extractor failure the watermark holds; it advances only past rows >= 48 h old (the skipped count is logged). Retry re-adds are de-duplicated within the same window and the same subject (identity words), so "Achilles pain" is not a duplicate of "knee pain".
- **C3 expiry (OWNER DECISION):** health items created by `system`, `intervals_calendar` or `ui` expire `illnessReturnDays` days after their `endsOn`. Chat/extractor items and open-ended items (every hard red flag) never expire.

### Verification that needs the owner
1. Done: migration applied. Check the first chat stop reports success.
2. Resolve a test illness item on /notebook. Tomorrow's plan (or a forced run) must show "no moderate/hard" and the duration cap in the trace.
3. In chat, try the stop phrases (expect the stop notice), "the last interval was hard to breathe" (check-in reply) and "I collapsed on the sofa after the long ride" (normal reply). Then clear the created red-flag items on /notebook.
4. Push a hard workout for today, then type "I have chest pain". The notice must say today is now rest and any plan will be easy at most; the dashboard must show rest and the Intervals event must be gone (or "calendar will update" if Intervals was down).
5. Ask the coach to "make today easy" while limits exist and check the stored structure against the placeholder step bands.
6. When a physiological hard flag next appears: clear it, then check that no red-flag item is re-added for up to 3 mornings unless resting HR rises by more than 2 bpm or HRV drops by more than 10%.
7. Tap a missed-session reason on the dashboard: the day must disappear immediately and not return on reload.
8. In chat, say "no pain in my shoulder today" while a knee pain item is active: the knee item must stay active.
9. After a week: old soft red flags and past SICK/INJURED calendar items show as expired on /notebook; chat-entered pain/illness items stay active until cleared.
10. Ladder lines in the next key-session trace: targets stay at or above 0.85 x your best recent work after a single missed session.
11. With the LLM key temporarily invalid in a preview deploy (never on `main`), run the daily step for a test date: it must finish with a fallback prescription, write a red-flag item if markers warrant, and leave no `daily_analyses` row for that date.
12. Do an unpowered run on a day with a hard run prescribed: the next day it must be in the tap list as unverified, with the run as candidate.

### Deferred (not fixed)
- **R1-m4:** push writes to the DB before Intervals and an ad-hoc push has no constraint check (`api/routes/workout.ts`); reordering needs a row for `saveCommit`, and a push is athlete intent.
- **R1-m6:** no compare-and-set on lock writes (`prescriptionDeps.updateRow` has no `committed_at` guard; `saveCommit` always clears `provider_sync_pending`).
- **R2-m6:** `loadEfforts` pages without a total order (`.order("activity_id")` only); it needs more than 1000 WORK rows per 10 activities to bite.
- **PLACEHOLDERS pending coach review:** the A4 step bands (moderate/hard at FTP-% >= 76/91, Pace-% >= 88/95, LTHR-% >= 90/95, HR-% >= 82/90, or Z3/Z4+; absolute watts/pace are ignored), and the A6, A2 and C3 defaults above.
- **A7 concurrent writer:** A7 adds a concurrent writer to `prescribed_workouts`. A chat stop that lands during a cron reconcile can be marked synced by `saveCommit`, which always clears `provider_sync_pending`. The deferred lock-CAS item (R1-m6) is now slightly more relevant.

### Accepted limits
- Run-only or no-FTP athletes are "unmeasured" and hold on the ladder forever (B2/B3).
- A German quote cannot tie to an English summary and the reverse (A5); clear such items on /notebook.
- The A6 bound applies per clear: re-clearing every 4th morning keeps the flag away while markers stay flat.
- C5 and B4 change how two-session days and unpowered hard sessions count in week reviews.

### Parked minor findings (from the task reviews)
- B1: the memo invalidation is per-process; no UI for `incomplete`.
- A1: the trace lists resolved illness effects as applied (cosmetic); the guard test is weak.
- A2: German "Herz hat ... gerast" with inner words (dauernd/staendig/unregelmaessig) skips the word check (checkin); emoji ignored; reversed German word order "hat mein Herz gerast" is missed (as before).
- A4: strides are rejected when hard is banned; absolute watts and free-text targets are unclassified; `canonicalSport` uses substring matching; `conflicts.ts` is label-only; `validatePrescription` structure/phases are optional.
- A5: plurals, compounds and DE/EN mismatch fail closed; 2-letter words are dropped.
- A6: M2 stale `now` vs `then` compare; an extra settings read.
- A3: M1 manual `/analysis/:id/run` falls back on any error on limit days; M2 trace does not say recovery failed; M4 dead `existingAnalysis` branch.
- B2: measured-low sessions cut the target under a hold; one measured session out-votes unmeasured ones.
- B3: M2 short surges count as work for `asPrescribed`; M3 run power is compared with the bike FTP; assumes an IF implies power.
- B4: easy key sessions can be unverified (broader than the ruling); a notebook-excused day beats unverified; the best candidate is chosen by score only; the unverified count is not shown in progressContext or the review card.
- B5: left/right knee not de-duplicated; the subset rule lets rewordings through; `watermarkAfter` is dead code; stale runner header comment; a held batch is re-sent to the LLM on each trigger; a partial give-up returns `failed`.
- C5: per-date `day_reasons` leaves the unmatched session `missed` after a did_differently tap. The body of commit `df720eb` is wrong about unverified/recovery; this note replaces it.
- C1: remaining `Date#setDate` sites outside scope: `agents/chat/agent.ts`, `agents/tools/getDailyAnalyses.ts`, `agents/tools/getActivitiesInRange.ts`, `db/loaders.ts`, `blockAnalysis`, `weeklyCompliance`, `fitnessTrajectory`, `decouplingTrend`, `complianceFriction`, `chartData`, `utils/dates.ts`, frontend `plan/page.tsx`.
- C3: an extended calendar SICK marker is silently lost after expiry.
- The stale comment "Health items are never auto-expired" in `agents/safety/redFlags.ts` was corrected in the docs commit.
