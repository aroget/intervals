# Phase 4 — Weekly Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only, deterministic weekly review of each finished cycle week (funnel, flags, tier, cause) stored in `week_reviews`, shown on the dashboard, with no change to any prescription.

**Architecture:** Pure modules compute the week's wellness status, adherence funnel, flags, tier and cause from data passed in. A thin glue layer (`reviewDeps`, `weekBoundary`) loads data and upserts rows. The step runs from the cron/CLI only, recomputes every unfinalized finished week in a lookback window, and finalizes a week once it can no longer change. A dry-run `--backtest` CLI lets the owner inspect flags over history before any table exists.

**Tech Stack:** TypeScript ESM (`.js` import suffixes), vitest, Hono, Supabase, Next.js 16 (copy patterns from an existing page).

**Spec:** `docs/superpowers/specs/2026-11-30-athlete-notebook-and-proactive-coaching.md` §3.8 and the Phase 4 entry. Where this plan differs from the spec it is deliberate (see "Rulings"); the plan wins for Phase 4.

## Global Constraints
- Run from `apps/backend`: `pnpm test`, `npx tsc --noEmit`, `pnpm test:tz`. vitest does not typecheck: always run both.
- Pure modules must not import `db/client.ts`. DB access only in `reviewDeps.ts`, `weekBoundary.ts`, the route, the script.
- No owner-specific literals; add every new pure file and the route to `TARGETS` in `agents/notebook/noOwnerLiterals.test.ts`.
- "Today" is `todayFor(profile.timezone ?? "UTC", now)`. Week bounds via `cycleWeekBounds` (pure date arithmetic). Skip the review (log it) when `cycleStartDate` is null.
- Never log or store notebook text: stressors are stored as `{id (8 chars in logs), kind, subtype}` only.
- Read-only phase: nothing here writes prescriptions, notebook items, settings or Intervals. Fail open: a review failure never blocks the daily cycle.
- Review thresholds are not safety keys (they never loosen a safety limit): no `safety` field in the registry entries.
- macOS: never `sed -i`. Migrations are run manually by the owner; agents never run them.

## Rulings (deviations from spec, with reasons)
- No claim/resume columns (`pending`, `claimed_at`): no LLM call this phase; the row is a deterministic upsert, so racing runs write the same row.
- Recompute every finished, unfinalized week in a 4-week lookback; finalize once `today > week_end + 14` (matches the 14-day reason-tap window). Upserts skip finalized rows.
- Store `cycle_start_date` per row; a row from another alignment is marked `superseded_at` and never shown.
- No `m`, counterfactual, `mode`, `adjustment` columns, no sentences column (rendered from flags/metrics), no coach-context line (deferred, behaviour change).
- `easier_than_prescribed` = key-session work-minute shortfall on sessions that are both done and committed (the daily `execution_tag` compares against suggestions the athlete never accepted).
- Tri-state flags (`true | false | null`). Tier `insufficient` when fewer than `review.min_usable_flags` flags are non-null and none is true. Never "ok" on missing data.
- Weekly load comes from `activities.tss` per day (no dependence on wellness raw ctl/atl). `load_stress` is ONE relative test (week vs the mean of up to 3 previous non-recovery weeks); ACWR is not used (its 28-day window contains the recovery week and would re-introduce the false positive). Planned load is shown as "suggested" via `estimateTss` and never flagged.
- Monotony/strain are not computed (they would be display-only with a single relative load test).
- The spec's 6.5 h sleep floor is not implemented: `sleep_debt` rests on the athlete's own baseline only (the spec says the floor must never be the sole trigger).
- Weeks that fall out of the 4-week lookback after a long outage stay unfinalized forever; harmless, no later run touches them.

## File Structure
- Modify `settings/thresholds.ts` — `review.*` keys.
- Create `data/processors/wellnessWeek.ts` (+test) — pure: HRV and sleep status of a week vs the athlete's own baseline.
- Create `data/processors/weekFunnel.ts` (+test) — pure: per-day records → funnel counts.
- Create `agents/review/weekReview.ts` (+test) — pure: flags, tier, cause, `explainReview`.
- Create `agents/review/weeksToReview.ts` (+test) — pure: which weeks to compute/finalize/supersede.
- Modify `agents/progression/progressData.ts` — export `loadAdherenceBundle(athleteId, {asOf, from})`.
- Create `agents/review/reviewDeps.ts` — glue: load one week's `WeekReviewInput`.
- Create `scripts/weekReview.ts` — CLI: `--week <date>` (dry-run), `--backtest [--weeks N]`, `--write`.
- Create `db/migrations/phase4_week_reviews.sql`.
- Create `agents/review/weekBoundary.ts`; modify `agents/dailyCycle.ts` (`opts.boundary`), `api/routes/sync.ts` unchanged (Vercel never passes `boundary`).
- Create `api/routes/review.ts`; modify `api/index.ts`; frontend card in `app/[locale]/(protected)/dashboard/` (copy the MissedSessions pattern in `page.tsx`).
- Modify `package.json` (`week-review` script, `test:tz`), `docs/superpowers/next-steps.md`.

---

### Task 1: Threshold keys

**Files:** Modify `settings/thresholds.ts`, `settings/thresholds.test.ts`.

**Interfaces:** Produces `ThresholdKey` additions below, resolved with `thresholdValue(key, settings)`.

- [ ] **Step 1: Failing test** — in `thresholds.test.ts` add:
```ts
it("resolves review keys to their defaults", () => {
  expect(thresholdValue("review.hrv_baseline_days")).toBe(60);
  expect(thresholdValue("review.finalize_after_days")).toBe(14);
  expect(thresholdValue("review.min_usable_flags")).toBe(3);
});
```
- [ ] **Step 2:** Run `pnpm test settings/thresholds.test.ts` → FAIL (unknown key / tsc error).
- [ ] **Step 3: Add to `THRESHOLDS`** (no `safety` field):
```ts
  // Weekly review (Phase 4). Defaults pending coach review; none of these can loosen a safety limit.
  "review.hrv_baseline_days": { default: 60 },
  "review.hrv_min_baseline": { default: 14 },
  "review.hrv_min_week_days": { default: 4 },
  "review.hrv_swc_sd": { default: 0.5 },
  "review.hrv_days_below": { default: 3 },
  "review.sleep_sd": { default: 1 },
  "review.sleep_min_nights": { default: 4 },
  "review.load_week_ratio": { default: 1.25 },
  "review.load_min_prior_weeks": { default: 2 },
  "review.rpe_high": { default: 7 },
  "review.adherence_missed_committed": { default: 2 },
  "review.adherence_min_committed": { default: 3 },
  "review.adherence_done_given_commit": { default: 0.6 },
  "review.rpe_easy_sessions": { default: 3 },
  "review.shortfall_ratio": { default: 0.8 },
  "review.shortfall_count": { default: 2 },
  "review.shortfall_min_rep_sec": { default: 120 },
  "review.min_usable_flags": { default: 3 },
  "review.lookback_weeks": { default: 4 },
  "review.finalize_after_days": { default: 14 },
```
- [ ] **Step 4:** tests + `npx tsc --noEmit` pass. **Step 5:** commit `feat(review): threshold keys`.

---

### Task 2: Wellness week status (HRV and sleep)

**Files:** Create `data/processors/wellnessWeek.ts`, `data/processors/wellnessWeek.test.ts`.

**Interfaces:** Produces
```ts
export interface DayValue { date: string; value: number | null }
export interface WeekStatus { flag: boolean | null; weekN: number; baselineN: number }
export function hrvStatus(points: DayValue[], weekStart: string, weekEnd: string, th: { baselineDays: number; minBaseline: number; minWeekDays: number; swcSd: number; daysBelow: number }): WeekStatus
export function sleepStatus(points: DayValue[], weekStart: string, weekEnd: string, th: { baselineDays: number; minBaseline: number; minWeekDays: number; sd: number }): WeekStatus
```
`points` for HRV are raw rMSSD ms (the function takes ln itself and ignores values `<= 0`); for sleep, hours. A week's value is the wellness row dated within `weekStart..weekEnd` (the mornings of those days). Baseline = rows dated `[weekStart - baselineDays, weekStart - 1]` (the week is excluded). `flag` is `null` when baseline count < `minBaseline` or week count < `minWeekDays`.

- [ ] **Step 1: Failing tests** (table): (a) 60 flat baseline days at 60 ms + week of 7 days at 40 ms → `hrvStatus.flag === true`; (b) same with week at 60 ms → `false`; (c) baseline of 10 days → `null`; (d) week with 3 valid days → `null`; (e) value `0`/`null` rows are ignored; (f) week values equal to baseline mean → false; (g) `sleepStatus`: baseline mean 7.5 h sd 0.4, week mean 6.8 → true; week mean 7.4 → false; (h) the week itself is excluded from the baseline (a collapse inside the week must not hide).
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement**
```ts
import { addDays } from "../../utils/dates.js";
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v: number[]) => { const m = mean(v); return Math.sqrt(mean(v.map((x) => (x - m) ** 2))); };
const vals = (pts: DayValue[], from: string, to: string, f: (x: number) => number | null) =>
  pts.filter((p) => p.date >= from && p.date <= to && p.value !== null).map((p) => f(p.value as number)).filter((x): x is number => x !== null && Number.isFinite(x));
const lnOk = (x: number) => (x > 0 ? Math.log(x) : null);
const id = (x: number) => x;

export function hrvStatus(points, weekStart, weekEnd, th): WeekStatus {
  const base = vals(points, addDays(weekStart, -th.baselineDays), addDays(weekStart, -1), lnOk);
  const week = vals(points, weekStart, weekEnd, lnOk);
  if (base.length < th.minBaseline || week.length < th.minWeekDays) return { flag: null, weekN: week.length, baselineN: base.length };
  const lower = mean(base) - th.swcSd * sd(base);
  return { flag: week.filter((x) => x < lower).length >= th.daysBelow, weekN: week.length, baselineN: base.length };
}
export function sleepStatus(points, weekStart, weekEnd, th): WeekStatus {
  const base = vals(points, addDays(weekStart, -th.baselineDays), addDays(weekStart, -1), id);
  const week = vals(points, weekStart, weekEnd, id);
  if (base.length < th.minBaseline || week.length < th.minWeekDays) return { flag: null, weekN: week.length, baselineN: base.length };
  return { flag: mean(week) < mean(base) - th.sd * sd(base), weekN: week.length, baselineN: base.length };
}
```
(Type the parameters as in Interfaces.) A zero-variance baseline makes `lower == mean`; tests (a)/(b) cover it.
- [ ] **Step 4:** tests + tsc pass. **Step 5:** commit `feat(review): wellness week status`.

---

### Task 3: Week funnel

**Files:** Create `data/processors/weekFunnel.ts`, `weekFunnel.test.ts`.

**Interfaces:** Consumes `DayState` from `data/processors/adherence.ts`. Produces
```ts
export interface FunnelDay { date: string; state: DayState; committed: boolean; key: boolean }
export interface WeekFunnel { prescribed: number; excused: number; pending: number; committed: number; commitRate: number | null; doneCommitted: number; missedCommitted: number; doneGivenCommit: number | null; doneUncommitted: number; keyPrescribed: number; keyDone: number }
export function weekFunnel(days: FunnelDay[]): WeekFunnel
```
Semantics: `prescribed` counts non-rest prescriptions (caller excludes rest). `excused` and `pending` days leave all rates. `committed` = non-excused, non-pending days with `committed`. `commitRate = committed / (prescribed - excused - pending)` or null. `doneCommitted` = committed and state starts with `done_`. `missedCommitted` = committed and state `missed`. `doneGivenCommit = doneCommitted / (doneCommitted + missedCommitted)` or null. `doneUncommitted` = not committed and done. `keyDone` = key and done.

- [ ] **Step 1: Failing tests** — owner-like week: 7 prescribed, 2 committed both done, 3 uncommitted done, 2 uncommitted missed → commitRate 2/7, doneGivenCommit 1, doneUncommitted 3; an excused committed day leaves the denominators; a pending day leaves the denominators; empty → all null rates; key counts.
- [ ] **Step 2:** FAIL. **Step 3:** implement per the semantics above (pure counting; `const isDone = (s: DayState) => s.startsWith("done_")`). **Step 4:** pass. **Step 5:** commit `feat(review): week funnel`.

---

### Task 4: Week review (flags, tier, cause, explanation)

**Files:** Create `agents/review/weekReview.ts`, `weekReview.test.ts`.

**Interfaces:** Consumes `WeekFunnel`, `WeekStatus`. Produces
```ts
export type FlagName = "hrv_suppressed" | "sleep_debt" | "load_stress" | "subjective_strain" | "easier_than_prescribed";
export type Tier = "ok" | "strained" | "debt" | "insufficient";
export type Cause = "external" | "training" | "unexplained" | "adherence" | "none";
export interface Stressor { id: string; kind: string; subtype: string | null }
export interface ReviewThresholds { loadWeekRatio: number; loadMinPriorWeeks: number; rpeHigh: number; rpeEasySessions: number; shortfallCount: number; minUsableFlags: number; adherenceMissedCommitted: number; adherenceMinCommitted: number; adherenceDoneGivenCommit: number }
export interface WeekReviewInput {
  funnel: WeekFunnel;
  hrv: WeekStatus; sleep: WeekStatus;
  load: { weekTss: number | null; priorTss: number[]; suggestedTss: number | null };
  rpe: { easyHighCount: number; easyRatedSessions: number };
  shortfalls: { evaluated: number; count: number };
  stressors: Stressor[];
}
export interface WeekReview { flags: Record<FlagName, boolean | null>; tier: Tier; cause: Cause; usable: number; metrics: { funnel: WeekFunnel; weekTss: number | null; suggestedTss: number | null; loadRatio: number | null; shortfallsEvaluated: number; hrv: WeekStatus; sleep: WeekStatus }; stressors: Stressor[] }
export function buildWeekReview(i: WeekReviewInput, th: ReviewThresholds): WeekReview
export function explainReview(r: WeekReview): string[]
```
Rules (`priorTss` = TSS of up to the previous 3 non-recovery weeks, caller supplied):
- `hrv_suppressed = hrv.flag`; `sleep_debt = sleep.flag`.
- `load_stress`: `ratio = weekTss / mean(priorTss)` when `priorTss.length >= loadMinPriorWeeks` and weekTss non-null; true when `ratio > loadWeekRatio`; false otherwise; null when the ratio is unavailable. The caller builds `priorTss` from up to the 3 previous non-recovery weeks and EXCLUDES any prior week with null/zero TSS or with an illness stressor (an empty illness week would lower the mean and make the next normal week fire).
- `subjective_strain`: `easyRatedSessions` counts only done easy sessions (`rx.intensity === "easy"`) whose activity has a non-null RPE. Null when `easyRatedSessions < rpeEasySessions` (too few rated sessions to say anything); else true when `easyHighCount >= rpeEasySessions`, else false.
- `easier_than_prescribed`: null when `shortfalls.evaluated === 0`; true when `count >= shortfallCount`; else false.
- `usable` = count of non-null flags; `trues` = count of true.
- Tier: `usable < minUsableFlags` → `trues >= 2 ? "strained" : "insufficient"` (less data must never produce a better tier than more data: one true flag with thin data is `insufficient`, not `ok`); else `trues <= 1` ok, `=== 2` strained, `>= 3` debt.
- Cause: tier `ok`/`insufficient` → `adherence` if `funnel.missedCommitted >= adherenceMissedCommitted`, or (`funnel.committed >= adherenceMinCommitted` and `doneGivenCommit !== null && doneGivenCommit < adherenceDoneGivenCommit`); else `none`. Tier `strained`/`debt`: `external` if stressors non-empty; else `training` if `load_stress === true`; else `unexplained`.
- `explainReview` returns plain sentences built only from flags, counts and stressor kind/subtype (never summary text). Examples: `"Recovery was down (HRV below your baseline) and I can't see why — anything stressful, poor sleep, illness?"` for `unexplained`; `"Of 3 sessions you pushed, 3 were done; 3 more were done without being pushed."` from the funnel; always include `"Not enough data for: hrv, sleep"` listing null flags; for tier `insufficient` say so explicitly.

- [ ] **Step 1: Failing tests (table)**: all-null flags → tier insufficient, cause none; 3 null + 1 true (2 usable) → insufficient; 3 null + 2 true is impossible (2 usable) so test 2 usable both true → strained; 3 usable, 0 true → ok; 3 usable, 1 true → ok (never better than the thin-data case: thin-data 1 true is insufficient, not ok); 3 usable, 2 true, no stressor → strained/unexplained; with a stressor → external; `load_stress` true + 2 flags, no stressor → training (precedence over unexplained); `missedCommitted` 2 with ok recovery → adherence; owner-like funnel (commit rate 0.29, doneGivenCommit 1) with ok recovery → cause `none` (not adherence); load: `priorTss` of 1 week → ratio unavailable, null unless acwr present; week right after a recovery week judged against the prior non-recovery mean does not fire; `explainReview` never contains stressor text (stressor objects carry only kind/subtype) and lists null flags.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** pass + tsc. **Step 5:** commit `feat(review): week review flags, tier, cause`.

---

### Task 5: Which weeks to compute

**Files:** Create `agents/review/weeksToReview.ts`, `weeksToReview.test.ts`.

**Interfaces:** Consumes `cycleWeekBounds`. Produces
```ts
export interface ExistingReview { weekStart: string; cycleStartDate: string; finalizedAt: string | null; supersededAt: string | null }
export interface WeekPlan { weekStart: string; weekEnd: string; weekNumber: 1 | 2 | 3 | 4; finalize: boolean }
export function weeksToReview(cycleStart: string, today: string, existing: ExistingReview[], th: { lookbackWeeks: number; finalizeAfterDays: number }): { compute: WeekPlan[]; supersede: string[] }
```
Rules: `current = cycleWeekBounds(cycleStart, today)`; for `i = 0..lookbackWeeks-1` the finished week ends `addDays(current.weekStart, -1 - 7*i)`, starts 6 days earlier (`weekNumber` from `cycleWeekBounds(cycleStart, weekStart)`). Skip a week only when its existing row is finalized AND has the current `cycleStartDate` (a finalized row from another alignment may be overwritten by the current one). `finalize = today > addDays(weekEnd, finalizeAfterDays)`. `supersede` = `weekStart`s of existing unfinalized, non-superseded rows whose `cycleStartDate !== cycleStart` and whose `weekStart` is NOT in `compute` (a shifted-by-28-days start reuses the same primary key; that row is simply recomputed). The upsert writes `cycle_start_date`, sets `superseded_at = null` and `finalized_at` per `finalize`, so a recomputed row is always current.

- [ ] **Step 1: Failing tests (fake dates, no clock)**: first run with no rows → 4 weeks; same call after rows exist unfinalized → same 4 weeks again (recompute); finalized row skipped; finalize exactly at `weekEnd + 14` is false, at `+15` true; outage of 3+ weeks with no rows → missing weeks all returned; cycle start changed → old unfinalized rows listed in `supersede`, new alignment weeks computed; cycle start shifted by a multiple of 7 days so a `weekStart` collides: the colliding week is in `compute` and NOT in `supersede`, and a finalized old-alignment row at that `weekStart` is NOT skipped; today inside week 1 of a block → last finished week is week 4 of the previous block (`weekNumber 4`).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** pass + tsc + add a `weeksToReview.test.ts` to `package.json` `test:tz` (alongside `cycleTracker.test.ts`) and run `pnpm test:tz`. **Step 5:** commit `feat(review): week selection`.

---

### Task 6: Loaders and the dry-run backtest (no table needed)

**Files:** Modify `agents/progression/progressData.ts`; create `agents/review/reviewDeps.ts`, `scripts/weekReview.ts`; modify `package.json`.

**Interfaces:**
- `progressData.ts`: refactor `computeAdherence(athleteId, asOf)` to accept `{ asOf, from? }` (default `from = asOf - WINDOW_DAYS`) and export `loadAdherenceBundle(athleteId, opts: { asOf: string; from?: string }): Promise<AdherenceBundle>` (export the type). Existing callers unchanged (same defaults, same memo key plus `from`).
- `reviewDeps.ts` exports `loadWeekInput(athleteId, week: { weekStart: string; weekEnd: string; weekNumber: 1|2|3|4 }, today: string): Promise<{ input: WeekReviewInput; thresholds: ReviewThresholds; snapshot: Record<string, number> } | null>`; returns `null` (log, no throw) if the profile or cycle start is missing.

Build `WeekReviewInput` as follows:
- Adherence: `loadAdherenceBundle(athleteId, { asOf: min(today, weekEnd + 1), from: weekStart })`; keep `results` with `date` in the week; exclude rest prescriptions (already excluded in the loader). `committed = (rx.committed && !!rx.providerEventId) || result.state === "done_named"` (rx from `bundle.rxByKey`); `key = rx.sessionType === "key"`; excused comes only from `result.state === "excused"` (adherence classifier).
- Wellness: `loadWellness`-style query for `[weekStart - 60, weekEnd]` (select `log_date, hrv, sleep_hours`) → `DayValue[]`; call `hrvStatus` / `sleepStatus` with resolved thresholds.
- Load: activities TSS per day for `[weekStart - 42, weekEnd]` (pull back 6 weeks so up to 3 previous non-recovery weeks are available); `weekTss` = sum in week (null if no activities with tss); `priorTss` = weekly sums of up to the 3 most recent previous weeks with `cycleWeekBounds(...).weekNumber !== 4`, dropping weeks with null/zero TSS or an illness stressor (use the notebook items loaded for stressors); `suggestedTss` = sum of `estimateTss` (see `data/processors/workoutAdapter.ts`) over the week's prescriptions, null if unavailable. Pull `tss` with `.select("activity_date, tss")`, page past 1000 rows with `.range()` if needed.
- RPE: `easyRatedSessions` = done sessions with `rx.intensity === "easy"` (stored values are easy/moderate/hard/rest) whose activity `rpe` (fall back to `session_rpe`) is non-null; `easyHighCount` = those with that RPE `>= th.rpeHigh`. Sessions without an RPE count for nothing.
- Shortfall: only for days that are done AND committed, `key`, sport bike with power, and not an FTP-test day. FTP-test day = a notebook item with `tags.includes("ftp_test")` whose `startsOn` equals the date (same rule as `agents/planning/athleteContext.ts`). Work reps = `rx.phases` entries with `intensityPct >= 90` (Main Set / Recovery pairs are a flat list, see `agents/coach/schema.ts`); if any work rep has `durationMin * 60 < shortfall_min_rep_sec`, the session is not evaluated (`computeAdherence` only loads efforts of reps >= 120 s, so shorter reps would read as 0 achieved). `achievedMin = workMinutesAchieved(phases, efforts, ftp)` (`sessionMatch.ts:52`) with `ftp` from the activity's OWN `raw_data->icu_ftp` (`ActRow` does not select `raw_data`: add a separate `.select("id, raw_data->icu_ftp")` query for the week's activities; null FTP → not evaluated). `evaluated++`; `count++` when `achievedMin / prescribedWorkMin < shortfall_ratio`. Run sessions and history without intervals are simply not evaluated.
- Stressors: notebook items overlapping the week with kind `constraint` or `health` (illness is kind `health`) and `subtype` in `INTERRUPTION_SUBTYPES` (`agents/notebook/types.ts`) via `loadNotebook` → `{ id, kind, subtype }` only. `event` items (races) are not stressors.
- Memo key for `loadAdherenceBundle` must include `from`.
- `snapshot` = the resolved threshold numbers used (stored in `metrics.thresholds` later).

`scripts/weekReview.ts` (`tsx`): `--week <YYYY-MM-DD>` prints one week; `--backtest [--weeks N=12]` loops `cycleWeekBounds` backwards from the last finished week and prints one line per week: `weekStart tier cause flags(T/F/-) funnel(commit%, doneGivenCommit)`, and a final count of how many weeks each flag was true/false/null. Dry-run only: **there is no write path in this task**. Add `"week-review": "tsx scripts/weekReview.ts"` to `package.json`. Add `reviewDeps.ts` is glue (not in `TARGETS`); the pure files are.

- [ ] **Step 1:** refactor `computeAdherence` + export bundle; run existing tests + tsc (behaviour unchanged).
- [ ] **Step 2:** write `reviewDeps.ts` and the script; `npx tsc --noEmit`.
- [ ] **Step 3:** run `pnpm week-review --backtest --weeks 12` (read-only queries; owner approval is implied by their request for the backtest, but state it before running) and attach the output to the task report.
- [ ] **Step 4:** commit `feat(review): week input loaders and dry-run backtest`.
- [ ] **Gate:** the owner reads the backtest output. Absurd flags (e.g. `load_stress` true on most weeks, `adherence` on every ok week, `sleep_debt` flipping with no data) are fixed in the pure modules (new test per fix) before Task 7.

---

### Task 7: Migration

**Files:** Create `db/migrations/phase4_week_reviews.sql`.

- [ ] **Step 1:** write (plain SQL, `BEGIN; … COMMIT;`, `IF NOT EXISTS`, `-- DOWN:` comment):
```sql
-- Phase 4: weekly reviews (read-only). Run in the Supabase SQL editor.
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
```
- [ ] **Step 2:** commit. Tell the owner to run it; **no later task runs before they confirm** (code that writes it fails until applied).

---

### Task 8: Boundary step and cron hook

**Files:** Create `agents/review/weekBoundary.ts`; modify `agents/dailyCycle.ts`, `scripts/weekReview.ts`.

**Interfaces:** `runWeekBoundary(athleteId: string, now: Date = new Date()): Promise<{ computed: number; finalized: number; superseded: number; skipped: string | null }>`. `runFullDailyCycle(athleteId, opts: { full?, force?, boundary?: boolean })`.

Behaviour: load profile → if `cycleStartDate` null return `{skipped:"no_cycle_start"}` (warn). `today = todayFor(tz, now)`. Load existing rows (`week_reviews` for the athlete, treat a missing table (see `settings/missingTable.ts`) as "skip, warn"). `weeksToReview(...)`; mark `superseded_at = now()` on `supersede` rows; for each planned week: `loadWeekInput` → `buildWeekReview` → upsert on `(athlete_id, week_start)` with `computed_at = now()`, `finalized_at = now()` iff `finalize`, `metrics` including `thresholds: snapshot` and `explainReview` is NOT stored. The upsert must **never touch a finalized row** (query finalized `week_start`s first; `weeksToReview` already skips them). One week failing logs the error class and continues. Never reads/writes anything except `week_reviews`.

In `dailyCycle.ts`: wrap the analysis call as `try { await runDailyAnalysis(...) } finally { try { if (opts.boundary) await runWeekBoundary(athleteId) } catch (err) { console.warn("[dailyCycle] week boundary skipped:", errClass) } }` so the review still runs when the analysis throws, the analysis error still propagates, and a failing review never masks it. The CLI main block accepts `--no-boundary` as an opt-out. `POST /sync` and its callers do not pass `boundary`. The cron workflow/CLI entry (`pnpm daily-cycle` script file) passes `boundary: true`; check how the CLI and `.github/workflows/daily-cycle.yml` invoke the cycle and wire the flag there (CLI default on, HTTP route off).

CLI: `scripts/weekReview.ts --write` runs `runWeekBoundary` (default stays dry-run).

- [ ] **Step 1: Failing test** with fake deps: split the orchestration into a function taking a `deps` object (`loadExisting`, `loadInput`, `upsert`, `supersede`) so a unit test (no db import) asserts: idempotent second run writes the same rows; a finalized row is never passed to `upsert`; a failing week does not stop the others; null cycle start skips; outage gap fills 4 weeks.
- [ ] **Step 2:** FAIL → implement (`weekBoundary.ts` exports the pure-ish `runBoundary(deps, ...)`; a tiny glue file builds real deps) → pass + tsc.
- [ ] **Step 3:** wire `dailyCycle.ts` as above; tsc.
- [ ] **Step 4:** commit `feat(review): week boundary step (cron/CLI only)`.

---

### Task 9: Route and dashboard card

**Files:** Create `api/routes/review.ts`; modify `api/index.ts`; frontend dashboard.

- [ ] **Step 1: Route** `GET /review/:athleteId/latest`: loads the athlete's current `cycleStartDate`; returns the newest non-superseded row whose `cycle_start_date` matches (by `week_end` desc), shaped `{ weekStart, weekEnd, weekNumber, tier, cause, flags, funnel, sentences, finalized }` where `sentences = explainReview(rebuilt)` is rendered from the stored `flags`/`metrics`/`stressors` (add a small `reviewFromRow` mapper). Missing table → `200 { review: null }`. Follow the error handling of `api/routes/adherence.ts` (`isUnknownAthlete`, `isMissingTable`). Add the file to `TARGETS`. Register in `api/index.ts` like `adherenceRoutes`. Test: route-free unit test of `reviewFromRow`.
- [ ] **Step 2: Card:** in `app/[locale]/(protected)/dashboard/page.tsx` add a `WeekReview` component next to `MissedSessions` using the same SWR fetch pattern and styling: header "Last week" with tier chip (`insufficient` shown as "Not enough data"), the funnel line, the sentences, and the list of flags marked as true/false/not enough data. Shown neutrally (no red "missed"). Add i18n keys to the next-intl message files the same way `MissedSessions` does. `cd apps/frontend && npx tsc --noEmit`.
- [ ] **Step 3:** commit `feat(review): latest-review route and dashboard card`.

---

### Task 10: Wrap-up

- [ ] Add every new pure file, `reviewDeps.ts`, `weekBoundary.ts`, `scripts/weekReview.ts` and the route to `TARGETS` (glue files are scanned too); add `wellnessWeek.test.ts` to `test:tz` beside `weeksToReview.test.ts`; run `pnpm test`, `npx tsc --noEmit`, `pnpm test:tz`, frontend `tsc`.
- [ ] Update `docs/superpowers/next-steps.md`: Phase 4 done/unverified list, the verification steps (apply migration, run `pnpm week-review --week <date> --write`, check the card), the known limits (key-session shortfall mostly null at current commit rate; thresholds are defaults; coach-context line deferred), and the AGENTS.md line if anything cost time.
- [ ] Final whole-branch review (most capable model), one fix round, then ask the owner before merging or pushing.

---

## Self-review
- Spec coverage: funnel ✔ (T3), flags/tier/cause ✔ (T4), boundary state-based self-healing ✔ (T5, T8), `week_reviews` ✔ (T7), `pnpm week-review` ✔ (T6/T8), dashboard card ✔ (T9), backtest ✔ (T6 gate). Deferred on purpose: claim/resume, `m`/counterfactual, coach context, monotony/strain.
- Types: `WeekStatus`, `WeekFunnel`, `WeekReviewInput`, `ReviewThresholds`, `ExistingReview`, `WeekPlan` are defined once above and used with the same names in later tasks.
- Risks to confirm at execution: `workMinutesAchieved`'s exact signature (`sessionMatch.ts:52`), `estimateTss` location, the existing CLI/cron entry that calls `runFullDailyCycle`, and the frontend i18n file locations. The implementer reads these first and reports any mismatch instead of guessing.
