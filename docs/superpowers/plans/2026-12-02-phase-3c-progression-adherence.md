# Phase 3c — Progression, Adherence and Honest Goal Coaching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The coach knows whether the athlete actually did the prescribed sessions (even when Intervals.icu did not pair them), progresses key sessions deterministically, checks whether the athlete's FTP number is still credible, and tells the athlete honestly — and works out with them — whether the FTP goal is realistic.

**Architecture:** Pure, tested modules (`sessionMatch`, `adherence`, `progression`, `ftpTrust`, `gapCheck`) fed by thin DB glue (`progressData`), surfaced to the coach as extra context sections through the existing `buildAthleteContext` / chat goal context (no new LLM schema), plus a small adherence API and a dashboard "missed sessions" prompt (the "tap") backed by a `day_reasons` table.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), Hono, Supabase (manual SQL migrations), zod 4, vitest; Next.js 16 + next-intl + SWR + Tailwind 4 (no frontend test runner: verify with `tsc`).

**Spec:** `docs/superpowers/specs/2026-11-30-athlete-notebook-and-proactive-coaching.md` §3.15 (Phase 3c), §3.8/3.13 context. Predecessors: Phase 3a/3b plans (merged to `main`).

## Global Constraints

- Backend commands run from `apps/backend`: `pnpm test`, `npx tsc --noEmit` (clean after every task). Rebuild shared types from the repo root with `pnpm --filter @intervals/shared build` if `packages/shared` changes. Frontend: `npx tsc --noEmit` in `apps/frontend`.
- **Unit-tested modules must not import `db/client.ts`** (directly or transitively). DB access lives only in `agents/progression/progressData.ts`, routes, and existing glue.
- **Progression and targets never override safety:** hard limits (`DayConstraints`), red flags and readiness always win; targets are *soft* context for the coach, never enforced beyond what the 3a validator already checks (duration, intensity, sport).
- **FTP is never written back automatically** (not to Intervals, not to the profile). The coach may recommend a test; the athlete decides.
- All rates/percentages in this plan (ladder step, ramp ceiling, FTP-trust bands, match thresholds) are **generic defaults pending the coach/clinician review** in `next-steps.md`; they live as named constants (or `THRESHOLDS` keys where noted), never as owner-specific literals. No athlete ids, place names, FTP values or dates in non-test code (the `noOwnerLiterals` guard scans `agents/notebook`, `settings` and listed files — add new non-test files outside those folders to its `TARGETS`).
- "Today" is `todayFor(profile.timezone ?? "UTC", now)`; never log message bodies or notebook text.
- Do not use `sed -i` (macOS leaves backup files): use the Edit tool. Before committing run `git status --short` and stage only intended files. Never run the daily step, a route, a script or any DB/Intervals call that writes; verification is tests + `tsc` + reading, unless a step says otherwise.
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Rulings made while writing this plan

- **R1 — Intervals pairing stays the most trusted signal.** Order: athlete manual pick (`did_differently`) → Intervals pairing (`paired_event_id`) → name match → *estimated match* (new) → excused → pending → missed. The estimator only fills the gap where the first three cannot (e.g. a workout loaded on MyWhoosh but recorded on the bike computer without the file name).
- **R2 — "Adherence" = a matching activity happened**, independent of whether the workout was pushed. The old commit-rate stays as a secondary number. `classifyCompletion` is untouched; `adherence.ts` composes on top.
- **R3 — Estimator uses the prescription's structured `agent_output.phases`** (minutes + % FTP), Intervals' own `icu_intervals` (WORK efforts: minutes + average watts), duration, sport and intensity factor. Run/swim/other sessions are matched on sport + duration + intensity factor only.
- **R4 — Ladder works per energy system over the last 28 days of key sessions** (`sessionType = "key"`): advance `+12%` work minutes when ≥70% went as prescribed (no big RPE), hold when mixed, regress one step (`×0.85`) after a missed/failed key session or an interruption. Target = soft context, clamped by the day's duration cap at use.
- **R5 — FTP trust compares three things:** the profile FTP (the athlete's tested number — the truth), Intervals' rolling eFTP (an early-warning signal) and the athlete's own recent efforts (short hard intervals and long threshold-length efforts). Evidence from the athlete's own efforts can "support" the profile FTP even when eFTP is low (eFTP only rises with maximal efforts). A **test is due** when `blocksSinceTest >= ftp_test_every_blocks` (default 3), when the state is `diverged`, or when eFTP is >8% below and no threshold-length effort was seen recently. The system only recommends; it never writes FTP.
- **R6 — Gap check is arithmetic + honesty, not a decision:** required %/block vs a ramp ceiling and a typical rate; a plain message with scenario FTPs. The coach is instructed to discuss it conversationally and to record any goal change through the existing `proposeMilestones` confirm flow.
- **R7 — The "tap" stores reasons in a new `day_reasons` table** (one row per athlete+date). `busy`, `planned_rest`, `sick` excuse the day; `tired` and `other` count as a miss with a reason; `did_differently` links an activity (counts as done). `sick` also creates an illness notebook item (so the return ramp and limits apply).
- **R8 — Commit profile is soft context:** per-weekday done-rate and typical (median / P80) actual minutes as text for the coach ("size sessions near the usual duration on low-adherence days; place key sessions on reliable days"). It is not enforced.
- **R9 — A scheduled FTP test is a first-class exception.** The owner will test in the recovery week of the current block; the coach's own rules forbid hard sessions in recovery weeks, so Task 9 adds a "test day" context (athlete-scheduled via chat/notebook, tagged `ftp_test`, limits and readiness still win) and resets the test counter automatically when the FTP changes in Intervals.
- **R10 — Not in 3c:** auto-push of the daily suggestion (later), proactive nudges, weekly budget/plan, writing FTP anywhere.

## File Structure

**Create (`apps/backend`):**
- `db/migrations/phase3c_adherence.sql` — `day_reasons`, `athlete_settings.last_ftp_test_on`, `ftp_test_every_blocks`.
- `data/processors/sessionMatch.ts` (+test) — pure estimator.
- `data/processors/adherence.ts` (+test) — pure day states, rates, unresolved list, commit profile.
- `agents/progression/progression.ts` (+test) — pure key-session ladder.
- `agents/progression/ftpTrust.ts` (+test), `gapCheck.ts` (+test) — pure.
- `agents/progression/progressContext.ts` (+test) — pure text rendering of all of the above for the coach.
- `agents/progression/progressData.ts` — DB glue (loaders + `buildProgressContext`).
- `api/routes/adherence.ts` — unresolved days + reason endpoint.

**Modify:** `agents/planning/athleteContext.ts`, `agents/chat/agent.ts` (goal context), `agents/chat/prompt.ts` (static guidance for the gap conversation), `agents/prescriptions/trace.ts` (+test), `agents/notebook/effects.ts` (excused union, optional), `scripts/completionReport.ts`, `api/index.ts` (mount route), `api/routes/analysis.ts` (+ `getGoalProgress` tool) for athlete-timezone "today", `ARCHITECTURE.md`, `docs/superpowers/next-steps.md`. Frontend: `app/[locale]/(protected)/dashboard/page.tsx`, `messages/en.json`.

---

### Task 1: Migration and shared types

**Files:**
- Create: `apps/backend/db/migrations/phase3c_adherence.sql`
- Modify: `apps/backend/settings/loadSettings.ts` (expose the two new settings, see Step 2)

**Interfaces:**
- Produces: table `day_reasons(athlete_id, day, reason, activity_id, note, created_at)` with PK `(athlete_id, day)`; `athlete_settings.last_ftp_test_on DATE`, `athlete_settings.ftp_test_every_blocks INTEGER NOT NULL DEFAULT 3`; `loadFtpTestSettings(athleteId): Promise<{ lastTestOn: string | null; everyBlocks: number }>` in `settings/loadSettings.ts`.

- [ ] **Step 1: Migration**

```sql
-- Phase 3c: per-day reasons for missed sessions ("the tap") and FTP test cadence.
-- Run in the Supabase SQL editor. No existing rows are rewritten.
-- DOWN: DROP TABLE IF EXISTS day_reasons; ALTER TABLE athlete_settings DROP COLUMN IF EXISTS ftp_test_every_blocks, DROP COLUMN IF EXISTS last_ftp_test_on;
BEGIN;

CREATE TABLE IF NOT EXISTS day_reasons (
  athlete_id  TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('tired','busy','sick','planned_rest','did_differently','other')),
  activity_id UUID REFERENCES activities(id) ON DELETE SET NULL,
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (athlete_id, day)
);

ALTER TABLE athlete_settings
  ADD COLUMN IF NOT EXISTS last_ftp_test_on      DATE,
  ADD COLUMN IF NOT EXISTS ftp_test_every_blocks INTEGER NOT NULL DEFAULT 3 CHECK (ftp_test_every_blocks BETWEEN 1 AND 12);

COMMIT;
```

- [ ] **Step 2: Loader** — in `settings/loadSettings.ts` add (after `getThreshold`), tolerating a missing row/column the same way `loadAthleteSettings` tolerates a missing table (use the same `isMissingTableError` helper for the table; a missing *column* before the migration is applied must degrade to defaults, so also treat PostgREST code `42703`/`PGRST204` as "defaults" **here only**):

```ts
export async function loadFtpTestSettings(athleteId: string): Promise<{ lastTestOn: string | null; everyBlocks: number }> {
  const { data, error } = await db.from("athlete_settings").select("last_ftp_test_on, ftp_test_every_blocks").eq("athlete_id", athleteId).maybeSingle();
  if (error || !data) return { lastTestOn: null, everyBlocks: 3 }; // defaults: no row, or the migration is not applied yet
  return { lastTestOn: (data.last_ftp_test_on as string | null) ?? null, everyBlocks: Number(data.ftp_test_every_blocks ?? 3) };
}
```

- [ ] **Step 3: Verify and commit** — `pnpm test && npx tsc --noEmit` green.

```bash
git add apps/backend
git commit -m "feat(db): phase 3c day_reasons table and FTP test settings"
```
> **Owner action (before Tasks 6/7 are exercised live):** apply `phase3c_adherence.sql` in the Supabase SQL editor.

---

### Task 2: Session matcher (pure)

**Files:**
- Create: `apps/backend/data/processors/sessionMatch.ts`, `sessionMatch.test.ts`

**Interfaces:**
- Produces: `RxForMatch`, `ActForMatch`, `MatchResult`, `matchSession(rx: RxForMatch, act: ActForMatch, ftp: number | null): MatchResult`, constants `MATCH_THRESHOLD = 0.75`, `PROBABLE_THRESHOLD = 0.55`.

- [ ] **Step 1: Failing tests** — `sessionMatch.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { matchSession, type ActForMatch, type RxForMatch } from "./sessionMatch.js";

const phases = [{ label: "Warm Up", durationMin: 15, intensityPct: 62 }, { label: "Main Set", durationMin: 20, intensityPct: 112 }, { label: "Cool Down", durationMin: 15, intensityPct: 55 }];
const hardBike: RxForMatch = { sport: "bike", intensity: "hard", durationMin: 90, sessionType: "key", phases };
const eff = (minutes: number, watts: number) => ({ minutes, watts });

describe("matchSession", () => {
  it("matches a hard interval session that was ridden as planned (efforts clearly at target)", () => {
    const act: ActForMatch = { sport: "bike", durationSecs: 80 * 60, tss: 88, intensityFactor: 0.81, efforts: [eff(4, 263), eff(3.9, 263), eff(4, 261), eff(3.9, 257), eff(4, 246)] };
    const r = matchSession(hardBike, act, 241);
    expect(r.verdict).toBe("match");
    expect(r.score).toBeGreaterThan(0.9);
  });
  it("is unlikely for a different sport", () => {
    const r = matchSession(hardBike, { sport: "run", durationSecs: 5400, tss: 60, intensityFactor: 0.85, efforts: [] }, 241);
    expect(r).toMatchObject({ verdict: "unlikely", score: 0 });
    expect(r.reasons.join(" ")).toContain("different sport");
  });
  it("is unlikely when a hard interval session was ridden easy with no efforts", () => {
    const r = matchSession({ ...hardBike, durationMin: 60 }, { sport: "bike", durationSecs: 3600, tss: 40, intensityFactor: 0.55, efforts: [] }, 241);
    expect(r.verdict).toBe("unlikely");
    expect(r.score).toBeCloseTo(0.4, 1);
  });
  it("is probable when only the duration drifted (easy session, 30% longer)", () => {
    const easy: RxForMatch = { sport: "bike", intensity: "easy", durationMin: 60, sessionType: "endurance", phases: [{ label: "Main Set", durationMin: 60, intensityPct: 62 }] };
    const r = matchSession(easy, { sport: "bike", durationSecs: 78 * 60, tss: 55, intensityFactor: 0.6, efforts: [] }, 241);
    expect(r.verdict).toBe("probable");
  });
  it("matches a run on sport, duration and intensity alone (no FTP, no structure)", () => {
    const run: RxForMatch = { sport: "run", intensity: "easy", durationMin: 60, sessionType: "endurance", phases: [] };
    const r = matchSession(run, { sport: "Run", durationSecs: 58 * 60, tss: 50, intensityFactor: 0.7, efforts: [] }, null);
    expect(r.verdict).toBe("match");
  });
  it("treats a missing intensity factor as neutral, not as a mismatch", () => {
    const run: RxForMatch = { sport: "run", intensity: "easy", durationMin: 60, sessionType: "endurance", phases: [] };
    const r = matchSession(run, { sport: "run", durationSecs: 60 * 60, tss: null, intensityFactor: null, efforts: [] }, null);
    expect(r.verdict).not.toBe("unlikely");
  });
});
```
Run → FAIL (module missing).

- [ ] **Step 2: Implement `sessionMatch.ts`**

```ts
// apps/backend/data/processors/sessionMatch.ts
// Pure: estimate whether an executed activity was the prescribed session. Used only where Intervals.icu pairing and the
// event-name match could not identify it (e.g. a workout loaded on a trainer app but recorded without the workout file).
export interface RxForMatch {
  sport: string;
  intensity: string;
  durationMin: number;
  sessionType: string | null;
  /** agent_output.phases: minutes and % of FTP. */
  phases: { label: string; durationMin: number; intensityPct: number }[];
}
export interface ActForMatch {
  sport: string;
  durationSecs: number;
  tss: number | null;
  /** Fraction (0.81 = 81%), not percent. */
  intensityFactor: number | null;
  /** Intervals.icu WORK intervals: minutes and average watts. */
  efforts: { minutes: number; watts: number }[];
}
export interface MatchResult {
  score: number;
  verdict: "match" | "probable" | "unlikely";
  reasons: string[];
}

export const MATCH_THRESHOLD = 0.75;
export const PROBABLE_THRESHOLD = 0.55;

const IF_BANDS: Record<string, [number, number]> = { easy: [0.4, 0.75], moderate: [0.7, 0.88], hard: [0.78, 1.15] };
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

function family(s: string): string {
  const t = s.toLowerCase();
  if (t.includes("run")) return "run";
  if (t.includes("bike") || t.includes("ride") || t.includes("cycl")) return "bike";
  if (t.includes("swim")) return "swim";
  return t;
}

const durationScore = (actualMin: number, rxMin: number) => (rxMin > 0 ? clamp01(1 - Math.max(0, Math.abs(actualMin / rxMin - 1) - 0.1) / 0.3) : 0);

function intensityScore(i: number | null, intensity: string): number {
  const band = IF_BANDS[intensity];
  if (!band || i === null) return 0.5; // unknown is neutral
  const out = i < band[0] ? band[0] - i : i > band[1] ? i - band[1] : 0;
  return clamp01(1 - out / 0.1);
}

/** Minutes spent at (or above) the prescribed hard-phase power vs the prescribed minutes; null when there is no hard structure to compare. */
function structureScore(rx: RxForMatch, act: ActForMatch, ftp: number | null): number | null {
  if (ftp === null || family(rx.sport) !== "bike") return null;
  const work = rx.phases.filter((p) => p.intensityPct >= 90);
  if (!work.length) return null;
  const expectedMin = work.reduce((a, p) => a + p.durationMin, 0);
  const thresholdW = 0.92 * (Math.min(...work.map((p) => p.intensityPct)) / 100) * ftp;
  const actualMin = act.efforts.filter((e) => e.watts >= thresholdW).reduce((a, e) => a + e.minutes, 0);
  const hi = Math.max(actualMin, expectedMin);
  return hi === 0 ? 0 : Math.min(actualMin, expectedMin) / hi;
}

export function matchSession(rx: RxForMatch, act: ActForMatch, ftp: number | null): MatchResult {
  if (family(rx.sport) !== family(act.sport)) return { score: 0, verdict: "unlikely", reasons: ["a different sport"] };
  const parts: { w: number; s: number; why: string }[] = [
    { w: 0.4, s: durationScore(act.durationSecs / 60, rx.durationMin), why: "duration" },
    { w: 0.3, s: intensityScore(act.intensityFactor, rx.intensity), why: "intensity" },
  ];
  const structure = structureScore(rx, act, ftp);
  if (structure !== null) parts.push({ w: 0.3, s: structure, why: "interval structure" });
  const total = parts.reduce((a, p) => a + p.w, 0);
  const score = parts.reduce((a, p) => a + p.w * p.s, 0) / total;
  const verdict = score >= MATCH_THRESHOLD ? "match" : score >= PROBABLE_THRESHOLD ? "probable" : "unlikely";
  return { score: Math.round(score * 100) / 100, verdict, reasons: parts.map((p) => `${p.why} ${Math.round(p.s * 100)}%`) };
}
```
Checks against the tests: case 3 → duration 1, intensity 0 (IF 0.55 is 0.23 under 0.78), structure 0 → (0.4)/(1.0)=0.4 ✓; case 4 → (0.4×0.333+0.3×1)/0.7 = 0.619 ✓ probable; run case → duration (58/60: dev 0.033 → 1) 1, intensity IF 0.7 in [0.4,0.75] → 1, no structure → score 1 ✓; Dec-1 case: efforts ≥ 0.92×1.12×241 = 248.3 W → 263, 263, 261, 257 count (15.8 min vs expected 20 → 0.79); score ≈ 0.92 ✓.

- [ ] **Step 3: Verify and commit** — `pnpm test && npx tsc --noEmit` green.

```bash
git add apps/backend/data/processors/sessionMatch.ts apps/backend/data/processors/sessionMatch.test.ts
git commit -m "feat(adherence): estimate whether an unpaired activity was the prescribed session (pure)"
```

---

### Task 3: Adherence, unresolved days and commit profile (pure)

**Files:**
- Create: `apps/backend/data/processors/adherence.ts`, `adherence.test.ts`

**Interfaces:**
- Consumes: `eventNameFor` (`data/intervals/commit.ts`), `matchSession`, `RxForMatch`, `ActForMatch` (Task 2), `addDays` (`utils/dates.ts`).
- Produces:
  - `type DayState = "done_manual" | "done_paired" | "done_named" | "done_estimated" | "excused" | "missed" | "pending"`
  - `type Reason = "tired" | "busy" | "sick" | "planned_rest" | "did_differently" | "other"`
  - `interface AdherenceRx { date: string; sport: string; intensity: string; durationMin: number; sessionType: string | null; phases: RxForMatch["phases"]; providerEventId: string | null; committed: boolean }`
  - `interface AdherenceAct extends ActForMatch { id: string; name: string; pairedEventId: string | null }`
  - `interface DayResult { date: string; state: DayState; reason: Reason | null; activityId: string | null; actualMin: number | null; confidence: "high" | "probable" | null; sessionType: string | null; sport: string; intensity: string }`
  - `classifyDay(rx, actsOnDate: AdherenceAct[], ctx: { today: string; ftp: number | null; excusedByNotebook: boolean; reason: { reason: Reason; activityId: string | null } | null }): DayResult`
  - `adherenceRates(results: DayResult[]): { prescribed: number; done: number; adherence: number | null; excused: number; missed: number; estimated: number; pending: number }`
  - `unresolvedDays(results: DayResult[], today: string, days: number): DayResult[]` (missed, no reason, within the last `days`, newest first)
  - `commitProfile(results: DayResult[]): { weekday: number; prescribed: number; done: number; rate: number | null; medianMin: number | null; p80Min: number | null }[]` (weekday 1=Mon … 7=Sun; only weekdays with data)
  - constant `EXCUSING_REASONS = ["busy", "planned_rest", "sick"]`

- [ ] **Step 1: Failing tests** — `adherence.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { adherenceRates, classifyDay, commitProfile, unresolvedDays, type AdherenceAct, type AdherenceRx, type DayResult } from "./adherence.js";
import { eventNameFor } from "../intervals/commit.js";

const rx = (o: Partial<AdherenceRx> = {}): AdherenceRx => ({
  date: "2026-12-01", sport: "bike", intensity: "easy", durationMin: 60, sessionType: "endurance", phases: [{ label: "Main Set", durationMin: 60, intensityPct: 62 }],
  providerEventId: null, committed: false, ...o,
});
const act = (o: Partial<AdherenceAct> = {}): AdherenceAct => ({
  id: "act1", name: "Indoor Cycling", pairedEventId: null, sport: "bike", durationSecs: 3600, tss: 50, intensityFactor: 0.6, efforts: [], ...o,
});
const ctx = (o: Record<string, unknown> = {}) => ({ today: "2026-12-05", ftp: 241, excusedByNotebook: false, reason: null, ...o });

describe("classifyDay", () => {
  it("trusts an athlete's manual pick first", () => {
    const r = classifyDay(rx(), [act({ id: "a9" })], ctx({ reason: { reason: "did_differently", activityId: "a9" } }));
    expect(r).toMatchObject({ state: "done_manual", activityId: "a9", reason: "did_differently" });
  });
  it("uses Intervals pairing when the workout was pushed", () => {
    const r = classifyDay(rx({ committed: true, providerEventId: "e1" }), [act({ pairedEventId: "e1" })], ctx());
    expect(r).toMatchObject({ state: "done_paired", confidence: "high", actualMin: 60 });
  });
  it("falls back to the event-name match", () => {
    const name = eventNameFor({ sport: "bike", intensity: "easy", durationMin: 60 });
    expect(classifyDay(rx(), [act({ name })], ctx()).state).toBe("done_named");
  });
  it("estimates when nothing identifies the session but the activity looks like it", () => {
    const r = classifyDay(rx(), [act()], ctx());
    expect(r).toMatchObject({ state: "done_estimated", confidence: "high" });
  });
  it("labels a weaker estimate as probable", () => {
    const r = classifyDay(rx(), [act({ durationSecs: 78 * 60 })], ctx());
    expect(r).toMatchObject({ state: "done_estimated", confidence: "probable" });
  });
  it("is missed in the past, pending today or later, excused by a notebook item or an excusing reason", () => {
    expect(classifyDay(rx(), [], ctx()).state).toBe("missed");
    expect(classifyDay(rx({ date: "2026-12-05" }), [], ctx()).state).toBe("pending");
    expect(classifyDay(rx(), [], ctx({ excusedByNotebook: true })).state).toBe("excused");
    expect(classifyDay(rx(), [], ctx({ reason: { reason: "busy", activityId: null } })).state).toBe("excused");
    expect(classifyDay(rx(), [], ctx({ reason: { reason: "tired", activityId: null } }))).toMatchObject({ state: "missed", reason: "tired" });
  });
  it("ignores an activity of another sport that day", () => {
    expect(classifyDay(rx(), [act({ sport: "run" })], ctx()).state).toBe("missed");
  });
});

const res = (o: Partial<DayResult>): DayResult => ({ date: "2026-12-01", state: "missed", reason: null, activityId: null, actualMin: null, confidence: null, sessionType: "endurance", sport: "bike", intensity: "easy", ...o });

describe("adherenceRates", () => {
  it("counts done states as done, excludes excused and pending from the denominator", () => {
    const r = adherenceRates([res({ state: "done_paired" }), res({ state: "done_estimated" }), res({ state: "missed" }), res({ state: "excused" }), res({ state: "pending" })]);
    expect(r).toEqual({ prescribed: 5, done: 2, adherence: 2 / 3, excused: 1, missed: 1, estimated: 1, pending: 1 });
  });
  it("is null when nothing is due", () => {
    expect(adherenceRates([res({ state: "pending" })]).adherence).toBeNull();
  });
});

describe("unresolvedDays", () => {
  it("lists recent missed days without a reason, newest first", () => {
    const list = unresolvedDays([
      res({ date: "2026-11-20" }), res({ date: "2026-12-02" }), res({ date: "2026-12-03", reason: "tired" }), res({ date: "2026-12-01", state: "done_paired" }), res({ date: "2026-12-04" }),
    ], "2026-12-05", 7);
    expect(list.map((d) => d.date)).toEqual(["2026-12-04", "2026-12-02"]);
  });
});

describe("commitProfile", () => {
  it("summarises done-rate and typical duration per weekday", () => {
    // 2026-12-02 is a Wednesday, 2026-12-05 a Saturday.
    const p = commitProfile([
      res({ date: "2026-11-25", state: "missed" }), res({ date: "2026-12-02", state: "done_paired", actualMin: 50 }),
      res({ date: "2026-11-28", state: "done_paired", actualMin: 150 }), res({ date: "2026-12-05", state: "done_estimated", actualMin: 170 }),
      res({ date: "2026-12-06", state: "pending" }), res({ date: "2026-12-07", state: "excused" }),
    ]);
    const wed = p.find((x) => x.weekday === 3)!;
    const sat = p.find((x) => x.weekday === 6)!;
    expect(wed).toMatchObject({ prescribed: 2, done: 1, rate: 0.5, medianMin: 50 });
    expect(sat).toMatchObject({ prescribed: 2, done: 2, rate: 1, medianMin: 160 });
    expect(p.find((x) => x.weekday === 7)).toBeUndefined(); // only pending/excused days: no data
  });
});
```

- [ ] **Step 2: Implement `adherence.ts`**

```ts
// apps/backend/data/processors/adherence.ts
// Pure: did the athlete do the prescribed session? Independent of whether it was pushed to Intervals.icu.
import { eventNameFor } from "../intervals/commit.js";
import { matchSession, type ActForMatch, type RxForMatch } from "./sessionMatch.js";

export type DayState = "done_manual" | "done_paired" | "done_named" | "done_estimated" | "excused" | "missed" | "pending";
export type Reason = "tired" | "busy" | "sick" | "planned_rest" | "did_differently" | "other";
export const EXCUSING_REASONS: Reason[] = ["busy", "planned_rest", "sick"];

export interface AdherenceRx {
  date: string;
  sport: string;
  intensity: string;
  durationMin: number;
  sessionType: string | null;
  phases: RxForMatch["phases"];
  providerEventId: string | null;
  committed: boolean;
}
export interface AdherenceAct extends ActForMatch {
  id: string;
  name: string;
  pairedEventId: string | null;
}
export interface DayResult {
  date: string;
  state: DayState;
  reason: Reason | null;
  activityId: string | null;
  actualMin: number | null;
  confidence: "high" | "probable" | null;
  sessionType: string | null;
  sport: string;
  intensity: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[—–-]/g, "-").replace(/\s+/g, " ").trim();
const DONE: DayState[] = ["done_manual", "done_paired", "done_named", "done_estimated"];
const minutes = (a: AdherenceAct) => Math.round(a.durationSecs / 60);

export function classifyDay(
  rx: AdherenceRx,
  actsOnDate: AdherenceAct[],
  ctx: { today: string; ftp: number | null; excusedByNotebook: boolean; reason: { reason: Reason; activityId: string | null } | null },
): DayResult {
  const base = { date: rx.date, sessionType: rx.sessionType, sport: rx.sport, intensity: rx.intensity };
  const done = (state: DayState, a: AdherenceAct, confidence: "high" | "probable"): DayResult => ({
    ...base, state, reason: ctx.reason?.reason ?? null, activityId: a.id, actualMin: minutes(a), confidence,
  });

  if (ctx.reason?.reason === "did_differently" && ctx.reason.activityId) {
    const picked = actsOnDate.find((a) => a.id === ctx.reason!.activityId);
    return picked ? done("done_manual", picked, "high") : { ...base, state: "done_manual", reason: "did_differently", activityId: ctx.reason.activityId, actualMin: null, confidence: "high" };
  }
  if (rx.committed && rx.providerEventId) {
    const paired = actsOnDate.find((a) => a.pairedEventId === rx.providerEventId);
    if (paired) return done("done_paired", paired, "high");
  }
  const want = norm(eventNameFor({ sport: rx.sport, intensity: rx.intensity, durationMin: rx.durationMin }));
  const named = actsOnDate.find((a) => norm(a.name).includes(want));
  if (named) return done("done_named", named, "high");

  let best: { a: AdherenceAct; verdict: "match" | "probable"; score: number } | null = null;
  for (const a of actsOnDate) {
    const m = matchSession({ sport: rx.sport, intensity: rx.intensity, durationMin: rx.durationMin, sessionType: rx.sessionType, phases: rx.phases }, a, ctx.ftp);
    if (m.verdict !== "unlikely" && (!best || m.score > best.score)) best = { a, verdict: m.verdict, score: m.score };
  }
  if (best) return done("done_estimated", best.a, best.verdict === "match" ? "high" : "probable");

  if (ctx.excusedByNotebook || (ctx.reason && EXCUSING_REASONS.includes(ctx.reason.reason))) {
    return { ...base, state: "excused", reason: ctx.reason?.reason ?? null, activityId: null, actualMin: null, confidence: null };
  }
  if (rx.date >= ctx.today) return { ...base, state: "pending", reason: null, activityId: null, actualMin: null, confidence: null };
  return { ...base, state: "missed", reason: ctx.reason?.reason ?? null, activityId: null, actualMin: null, confidence: null };
}

export function adherenceRates(results: DayResult[]) {
  const done = results.filter((r) => DONE.includes(r.state)).length;
  const excused = results.filter((r) => r.state === "excused").length;
  const missed = results.filter((r) => r.state === "missed").length;
  const pending = results.filter((r) => r.state === "pending").length;
  const due = done + missed;
  return { prescribed: results.length, done, adherence: due ? done / due : null, excused, missed, estimated: results.filter((r) => r.state === "done_estimated").length, pending };
}

export function unresolvedDays(results: DayResult[], today: string, days: number): DayResult[] {
  const from = new Date(Date.parse(today + "T00:00:00Z") - days * 86400000).toISOString().slice(0, 10);
  return results.filter((r) => r.state === "missed" && r.reason === null && r.date >= from && r.date < today).sort((a, b) => b.date.localeCompare(a.date));
}

const weekdayOf = (d: string) => ((new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7) + 1; // 1=Mon..7=Sun
const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1) + 0.5))];

export function commitProfile(results: DayResult[]) {
  const byDay = new Map<number, DayResult[]>();
  for (const r of results) if (r.state !== "pending" && r.state !== "excused") byDay.set(weekdayOf(r.date), [...(byDay.get(weekdayOf(r.date)) ?? []), r]);
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([weekday, list]) => {
    const doneList = list.filter((r) => DONE.includes(r.state));
    const mins = doneList.map((r) => r.actualMin).filter((m): m is number => m !== null).sort((a, b) => a - b);
    return {
      weekday, prescribed: list.length, done: doneList.length, rate: list.length ? doneList.length / list.length : null,
      medianMin: mins.length ? pct(mins, 0.5) : null, p80Min: mins.length ? pct(mins, 0.8) : null,
    };
  });
}
```
Check against the tests: the Saturday medians: mins [150,170] → `pct(sorted,0.5)` = index `floor(0.5*1+0.5)=1` → 170?? The test expects median 160. Use a true median: for even length average the two middle values. Replace the median call with `median(mins)`:

```ts
const median = (s: number[]) => (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2);
```
and use `medianMin: mins.length ? median(mins) : null`. Wednesday: only one done (50) → median 50 ✓. In the commit-profile test the Wednesday has `missed` (11-25 is a Wednesday) and `done` (12-02) → prescribed 2, done 1, rate 0.5 ✓; Saturday: 11-28 and 12-05 both done → rate 1, median 160 ✓; Sunday: 12-06 pending and 12-07 (Monday) excused → no data ✓ (12-06 is Sunday: pending skipped; weekday 7 absent ✓).
In `classifyDay` the "done_manual" test expects `reason: "did_differently"` ✓ (`ctx.reason.reason`).
The estimated-match tests: rx easy bike 60 min with phases single 62% (<90 → no structure) and act IF 0.6, 60 min → score 1 → `done_estimated`/high ✓; 78 min → duration 0.333 → score 0.619 → probable ✓.

- [ ] **Step 3: Verify and commit** — `pnpm test && npx tsc --noEmit` green.

```bash
git add apps/backend/data/processors/adherence.ts apps/backend/data/processors/adherence.test.ts
git commit -m "feat(adherence): day states independent of push, unresolved days and weekday commit profile (pure)"
```

---

### Task 4: Key-session ladder (pure)

**Files:**
- Create: `apps/backend/agents/progression/progression.ts`, `progression.test.ts`

**Interfaces:**
- Produces:
  - `interface KeySession { date: string; energySystem: string; sport: string; state: DayState; workMinPrescribed: number | null; workMinActual: number | null; rpe: number | null }` (`DayState` from `adherence.ts`)
  - `type LadderState = "advance" | "hold" | "regress" | "no_data"`
  - `interface LadderEntry { energySystem: string; state: LadderState; targetWorkMin: number | null; intensityBandPct: [number, number] | null; intensityHold: boolean; reason: string }`
  - `workMinutes(phases: { durationMin: number; intensityPct: number }[]): number` — minutes at ≥ 90% FTP.
  - `computeLadder(sessions: KeySession[], opts: { interrupted: boolean; ftpDiverged: boolean }): LadderEntry[]`
  - constants `ADVANCE_FACTOR = 1.12`, `REGRESS_FACTOR = 0.85`, `ADVANCE_RATIO = 0.7`, `ENERGY_CENTER_PCT = { tempo: 85, threshold: 97, vo2max: 112, anaerobic: 130 }`.

- [ ] **Step 1: Failing tests** — `progression.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { computeLadder, workMinutes, type KeySession } from "./progression.js";

const s = (o: Partial<KeySession> = {}): KeySession => ({ date: "2026-11-20", energySystem: "vo2max", sport: "bike", state: "done_paired", workMinPrescribed: 20, workMinActual: 20, rpe: 7, ...o });
const opts = { interrupted: false, ftpDiverged: false };

describe("workMinutes", () => {
  it("sums the minutes at or above 90% of FTP", () => {
    expect(workMinutes([{ durationMin: 15, intensityPct: 62 }, { durationMin: 20, intensityPct: 112 }, { durationMin: 5, intensityPct: 90 }, { durationMin: 10, intensityPct: 50 }])).toBe(25);
  });
});

describe("computeLadder", () => {
  it("advances ~12% when at least 70% of the block's key sessions went as prescribed", () => {
    const [e] = computeLadder([s(), s({ date: "2026-11-27" }), s({ date: "2026-12-01", workMinActual: 19 })], opts);
    expect(e).toMatchObject({ energySystem: "vo2max", state: "advance", targetWorkMin: 22, intensityBandPct: [109, 115], intensityHold: false });
  });
  it("holds when results are mixed", () => {
    const [e] = computeLadder([s(), s({ workMinActual: 12 }), s({ workMinActual: 11 })], opts);
    expect(e).toMatchObject({ state: "hold", targetWorkMin: 20 });
  });
  it("regresses one step after a missed key session", () => {
    const [e] = computeLadder([s(), s({ state: "missed", workMinActual: null })], opts);
    expect(e).toMatchObject({ state: "regress", targetWorkMin: 17 });
  });
  it("regresses after a very hard effort (RPE 9+) or an interruption", () => {
    expect(computeLadder([s({ rpe: 9 })], opts)[0].state).toBe("regress");
    expect(computeLadder([s(), s()], { interrupted: true, ftpDiverged: false })[0].state).toBe("regress");
  });
  it("does not count an excused session against the athlete", () => {
    const [e] = computeLadder([s(), s({ state: "excused", workMinActual: null }), s({ date: "2026-12-01" })], opts);
    expect(e.state).toBe("advance");
  });
  it("holds intensity progression (not volume) while the FTP number is doubtful", () => {
    const [e] = computeLadder([s(), s(), s()], { interrupted: false, ftpDiverged: true });
    expect(e).toMatchObject({ state: "advance", intensityHold: true });
  });
  it("reports no data without key sessions and groups by energy system", () => {
    expect(computeLadder([], opts)).toEqual([]);
    const l = computeLadder([s(), s({ energySystem: "threshold", workMinPrescribed: 30, workMinActual: 30 })], opts);
    expect(l.map((x) => x.energySystem).sort()).toEqual(["threshold", "vo2max"]);
    expect(l.find((x) => x.energySystem === "threshold")?.intensityBandPct).toEqual([94, 100]);
  });
});
```

- [ ] **Step 2: Implement `progression.ts`**

```ts
// apps/backend/agents/progression/progression.ts
// Pure: the key-session progression ladder per energy system (soft targets for the coach; never overrides limits or readiness).
import type { DayState } from "../../data/processors/adherence.js";

export interface KeySession {
  date: string;
  energySystem: string;
  sport: string;
  state: DayState;
  workMinPrescribed: number | null;
  workMinActual: number | null;
  rpe: number | null;
}
export type LadderState = "advance" | "hold" | "regress" | "no_data";
export interface LadderEntry {
  energySystem: string;
  state: LadderState;
  targetWorkMin: number | null;
  intensityBandPct: [number, number] | null;
  intensityHold: boolean;
  reason: string;
}

export const ADVANCE_FACTOR = 1.12;
export const REGRESS_FACTOR = 0.85;
export const ADVANCE_RATIO = 0.7;
export const ENERGY_CENTER_PCT: Record<string, number> = { tempo: 85, threshold: 97, vo2max: 112, anaerobic: 130 };
const BAND = 3;
const HARD_RPE = 9;
const DONE_STATES: DayState[] = ["done_manual", "done_paired", "done_named", "done_estimated"];

export const workMinutes = (phases: { durationMin: number; intensityPct: number }[]): number =>
  phases.filter((p) => p.intensityPct >= 90).reduce((a, p) => a + p.durationMin, 0);

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function computeLadder(sessions: KeySession[], opts: { interrupted: boolean; ftpDiverged: boolean }): LadderEntry[] {
  const bySystem = new Map<string, KeySession[]>();
  for (const k of sessions) if (k.state !== "excused" && k.state !== "pending") bySystem.set(k.energySystem, [...(bySystem.get(k.energySystem) ?? []), k]);
  const out: LadderEntry[] = [];
  for (const [system, list] of bySystem) {
    const prescribed = list.map((k) => k.workMinPrescribed).filter((m): m is number => m !== null && m > 0);
    const base = prescribed.length ? median(prescribed) : null;
    const center = ENERGY_CENTER_PCT[system];
    const band: [number, number] | null = center ? [center - BAND, center + BAND] : null;
    const failed = list.some((k) => k.state === "missed" || (k.rpe !== null && k.rpe >= HARD_RPE));
    const asPrescribed = list.filter((k) => DONE_STATES.includes(k.state) && (k.workMinPrescribed === null || (k.workMinActual ?? 0) >= 0.9 * k.workMinPrescribed) && (k.rpe === null || k.rpe <= 8)).length;
    const ratio = asPrescribed / list.length;
    let state: LadderState;
    let reason: string;
    if (failed || opts.interrupted) {
      state = "regress";
      reason = failed ? "a key session was missed or felt too hard" : "an illness or injury interrupted training";
    } else if (ratio >= ADVANCE_RATIO) {
      state = "advance";
      reason = `${asPrescribed} of ${list.length} key sessions went as prescribed`;
    } else {
      state = "hold";
      reason = `only ${asPrescribed} of ${list.length} key sessions went as prescribed`;
    }
    const factor = state === "advance" ? ADVANCE_FACTOR : state === "regress" ? REGRESS_FACTOR : 1;
    out.push({
      energySystem: system, state, targetWorkMin: base === null ? null : Math.round(base * factor), intensityBandPct: band,
      intensityHold: opts.ftpDiverged, reason: opts.ftpDiverged ? `${reason}; intensity is held until the FTP number is confirmed` : reason,
    });
  }
  return out;
}
```
Check: "advance" test: three sessions, third `workMinActual: 19` ≥ 0.9×20=18 ✓ all as prescribed, rpe 7 → ratio 1 → advance; target round(20×1.12=22.4)=22 ✓; band vo2max 112±3 = [109,115] ✓. "hold": [20 ok, 12 (<18), 11] → 1/3 → hold, target 20 ✓. Regress: missed → target round(20×0.85)=17 ✓ (median of prescribed [20,20]). "excused not counted" ✓ (filtered out). threshold band [94,100] ✓. `ftpDiverged` test: advance + intensityHold true ✓.

- [ ] **Step 3: Verify and commit** — `pnpm test && npx tsc --noEmit` green.

```bash
git add apps/backend/agents/progression
git commit -m "feat(progression): deterministic key-session ladder per energy system (pure)"
```

---

### Task 5: FTP trust and gap check (pure)

**Files:**
- Create: `apps/backend/agents/progression/ftpTrust.ts`, `ftpTrust.test.ts`, `gapCheck.ts`, `gapCheck.test.ts`

**Interfaces:**
- `ftpTrust.ts` produces:
  - `interface FtpInput { profileFtp: number; eftp: { date: string; value: number }[]; efforts: { date: string; minutes: number; watts: number }[]; today: string; blocksSinceTest: number | null; testEveryBlocks: number }`
  - `interface FtpTrust { state: "consistent" | "drifting" | "diverged"; supportedByEfforts: boolean; thresholdUnverified: boolean; testDue: boolean; eftpRecent: number | null; gapPct: number | null; reasons: string[] }`
  - `evaluateFtpTrust(i: FtpInput): FtpTrust`; constants `DRIFT_PCT = 0.03`, `DIVERGE_PCT = 0.08`, `SHORT_SUPPORT_RATIO = 1.07`, `LONG_SUPPORT_RATIO = 0.97`, `EVIDENCE_DAYS = 56`, `EFTP_DAYS = 21`.
- `gapCheck.ts` produces:
  - `interface GapInput { current: number; target: number; targetDate: string; today: string }`
  - `interface GapResult { verdict: "achieved" | "past_due" | "on_track" | "stretch" | "unlikely"; weeksLeft: number; blocksLeft: number; requiredPctPerBlock: number | null; scenarios: { label: string; pctPerBlock: number; ftp: number }[]; message: string }`
  - `evaluateGap(i: GapInput): GapResult`; constants `CONSERVATIVE_PCT = 0.01`, `TYPICAL_PCT = 0.02`, `CEILING_PCT = 0.04`.

- [ ] **Step 1: Failing tests**

`ftpTrust.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { evaluateFtpTrust, type FtpInput } from "./ftpTrust.js";

const base: FtpInput = { profileFtp: 241, eftp: [], efforts: [], today: "2026-12-01", blocksSinceTest: 1, testEveryBlocks: 3 };
const e = (date: string, value: number) => ({ date, value });
const ef = (date: string, minutes: number, watts: number) => ({ date, minutes, watts });

describe("evaluateFtpTrust", () => {
  it("is consistent when the estimate is within 3%", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 236), e("2026-11-25", 238), e("2026-11-30", 237)] });
    expect(r).toMatchObject({ state: "consistent", gapPct: expect.closeTo(0.017, 2), testDue: false });
  });
  it("is drifting when the estimate is 3-8% off and the athlete's own efforts do not support the number", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 225), e("2026-11-25", 226), e("2026-11-30", 224)] });
    expect(r.state).toBe("drifting");
    expect(r.reasons.join(" ")).toContain("test");
  });
  it("is diverged when the estimate is >8% off and nothing supports the number; a test is due", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 216), e("2026-11-25", 217), e("2026-11-30", 216)], efforts: [ef("2026-11-28", 5, 240)] });
    expect(r).toMatchObject({ state: "diverged", supportedByEfforts: false, testDue: true });
  });
  it("stays consistent when strong recent efforts support the number, but flags that no threshold-length effort was seen", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 216), e("2026-11-25", 217), e("2026-11-30", 216)], efforts: [ef("2026-12-01", 4, 263), ef("2026-11-27", 4, 263)] });
    expect(r).toMatchObject({ state: "consistent", supportedByEfforts: true, thresholdUnverified: true, testDue: true });
    expect(r.reasons.join(" ")).toMatch(/threshold/i);
  });
  it("a long effort near FTP supports it and clears the threshold flag", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 216), e("2026-11-25", 217), e("2026-11-30", 216)], efforts: [ef("2026-11-20", 25, 236)] });
    expect(r).toMatchObject({ supportedByEfforts: true, thresholdUnverified: false, testDue: false });
  });
  it("schedules a test by cadence and ignores too few estimate points", () => {
    expect(evaluateFtpTrust({ ...base, blocksSinceTest: 3 }).testDue).toBe(true);
    expect(evaluateFtpTrust({ ...base, eftp: [e("2026-11-30", 216)] }).gapPct).toBeNull();
  });
  it("ignores old evidence outside the windows", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-09-01", 216), e("2026-09-02", 216), e("2026-09-03", 216)], efforts: [ef("2026-06-18", 20, 234)] });
    expect(r.eftpRecent).toBeNull();
    expect(r.supportedByEfforts).toBe(false);
  });
});
```

`gapCheck.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { evaluateGap } from "./gapCheck.js";

describe("evaluateGap", () => {
  it("achieved and past due", () => {
    expect(evaluateGap({ current: 260, target: 260, targetDate: "2027-02-15", today: "2026-12-01" }).verdict).toBe("achieved");
    expect(evaluateGap({ current: 241, target: 260, targetDate: "2026-11-01", today: "2026-12-01" }).verdict).toBe("past_due");
  });
  it("a goal that needs a bit more than a typical ramp is a stretch, with scenarios", () => {
    const r = evaluateGap({ current: 241, target: 260, targetDate: "2027-02-15", today: "2026-12-01" });
    expect(r.verdict).toBe("stretch");
    expect(r.weeksLeft).toBeCloseTo(10.9, 1);
    expect(r.blocksLeft).toBeCloseTo(2.7, 1);
    expect(r.requiredPctPerBlock).toBeCloseTo(0.028, 3);
    expect(r.scenarios.map((s) => s.label)).toEqual(["conservative", "typical", "ceiling"]);
    expect(r.scenarios[1].ftp).toBeGreaterThan(250);
    expect(r.scenarios[1].ftp).toBeLessThan(258);
    expect(r.message).toContain("260 W");
    expect(r.message).toContain("241 W");
  });
  it("on track when a typical ramp is enough; unlikely when even the ceiling is not", () => {
    expect(evaluateGap({ current: 255, target: 260, targetDate: "2027-02-15", today: "2026-12-01" }).verdict).toBe("on_track");
    const far = evaluateGap({ current: 216, target: 260, targetDate: "2027-02-15", today: "2026-12-01" });
    expect(far.verdict).toBe("unlikely");
    expect(far.message).toMatch(/not realistic|unlikely/i);
  });
});
```

- [ ] **Step 2: Implement `ftpTrust.ts`**

```ts
// apps/backend/agents/progression/ftpTrust.ts
// Pure: is the athlete's FTP number still credible? The profile (tested) FTP is the truth; Intervals' rolling eFTP is an early-warning
// signal that only rises with maximal efforts, so the athlete's own recent efforts can support the number even when eFTP is low.
import { addDays } from "../../utils/dates.js";

export interface FtpInput {
  profileFtp: number;
  eftp: { date: string; value: number }[];
  efforts: { date: string; minutes: number; watts: number }[];
  today: string;
  blocksSinceTest: number | null;
  testEveryBlocks: number;
}
export interface FtpTrust {
  state: "consistent" | "drifting" | "diverged";
  supportedByEfforts: boolean;
  thresholdUnverified: boolean;
  testDue: boolean;
  eftpRecent: number | null;
  gapPct: number | null;
  reasons: string[];
}

export const DRIFT_PCT = 0.03;
export const DIVERGE_PCT = 0.08;
export const SHORT_SUPPORT_RATIO = 1.07; // a 3.5-6.5 min effort at >=107% of FTP
export const LONG_SUPPORT_RATIO = 0.97; // an effort of >=18 min at >=97% of FTP
export const EVIDENCE_DAYS = 56;
export const EFTP_DAYS = 21;
const MIN_EFTP_POINTS = 3;

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function evaluateFtpTrust(i: FtpInput): FtpTrust {
  const recentE = i.eftp.filter((p) => p.date > addDays(i.today, -EFTP_DAYS) && p.date <= i.today).map((p) => p.value);
  const eftpRecent = recentE.length >= MIN_EFTP_POINTS ? Math.round(median(recentE)) : null;
  const gapPct = eftpRecent === null ? null : (i.profileFtp - eftpRecent) / i.profileFtp;

  const recent = i.efforts.filter((x) => x.date > addDays(i.today, -EVIDENCE_DAYS) && x.date <= i.today);
  const shortSupport = recent.some((x) => x.minutes >= 3.5 && x.minutes <= 6.5 && x.watts / i.profileFtp >= SHORT_SUPPORT_RATIO);
  const longSupport = recent.some((x) => x.minutes >= 18 && x.watts / i.profileFtp >= LONG_SUPPORT_RATIO);
  const supportedByEfforts = shortSupport || longSupport;
  const thresholdUnverified = !longSupport;

  const reasons: string[] = [];
  const abs = gapPct === null ? 0 : Math.abs(gapPct);
  let state: FtpTrust["state"] = "consistent";
  if (gapPct !== null && abs > DIVERGE_PCT && !supportedByEfforts) state = "diverged";
  else if (gapPct !== null && abs > DRIFT_PCT && !supportedByEfforts) state = "drifting";

  if (gapPct !== null && abs > DRIFT_PCT) {
    const pct = Math.round(abs * 100);
    reasons.push(`Intervals' estimate (${eftpRecent} W) is ${pct}% ${gapPct > 0 ? "below" : "above"} your ${i.profileFtp} W.`);
    if (supportedByEfforts) reasons.push("Your recent hard efforts support your number, so the estimate is probably running low.");
  }
  if (thresholdUnverified && gapPct !== null && abs > DIVERGE_PCT) reasons.push("I have not seen a threshold-length effort recently, so the number is not verified at threshold.");

  const cadenceDue = i.blocksSinceTest !== null && i.blocksSinceTest >= i.testEveryBlocks;
  const testDue = cadenceDue || state === "diverged" || (thresholdUnverified && gapPct !== null && abs > DIVERGE_PCT);
  if (testDue) reasons.push("A test in the next recovery week would settle it.");
  else if (state === "drifting") reasons.push("Keep an eye on it; a test would settle it.");
  return { state, supportedByEfforts, thresholdUnverified, testDue, eftpRecent, gapPct, reasons };
}
```
Test checks: consistent case — eFTP 236,238,237 median 237 → gap 0.0166 ✓ (<3%) → consistent; testDue false (blocksSinceTest 1<3; thresholdUnverified true but abs ≤ 8%) ✓. Drifting: median 225 → gap 0.066; efforts none → not supported → drifting; reasons includes "A test…"? testDue false (abs 6.6% < 8) → `else if drifting` → "Keep an eye on it; a test would settle it." contains "test" ✓. Diverged: median 216 → gap 10.4%; effort 5 min 240 W ratio 0.996 <1.07 → unsupported → diverged ✓ testDue ✓. Support case: efforts 4 min 263 (1.09) ✓ supported, long none → thresholdUnverified true, abs 10.4% >8% → testDue true, reasons contain "threshold" ✓ and state consistent ✓. Long effort: 25 min 236 W → ratio 0.979 ≥ 0.97 ✓ supported, thresholdUnverified false → testDue false ✓ (cadence 1<3). Cadence: blocksSinceTest 3 → due ✓; one eFTP point → null ✓. Old evidence: eFTP in September outside 21 days → eftpRecent null ✓; effort 2026-06-18 outside 56 days → unsupported ✓.

- [ ] **Step 3: Implement `gapCheck.ts`**

```ts
// apps/backend/agents/progression/gapCheck.ts
// Pure: arithmetic for "is this goal realistic?" — facts for a conversation, never a decision.
import { daysBetween } from "../../utils/dates.js";

export interface GapInput {
  current: number;
  target: number;
  targetDate: string;
  today: string;
}
export interface GapResult {
  verdict: "achieved" | "past_due" | "on_track" | "stretch" | "unlikely";
  weeksLeft: number;
  blocksLeft: number;
  requiredPctPerBlock: number | null;
  scenarios: { label: string; pctPerBlock: number; ftp: number }[];
  message: string;
}

export const CONSERVATIVE_PCT = 0.01;
export const TYPICAL_PCT = 0.02;
export const CEILING_PCT = 0.04;
const BLOCK_WEEKS = 4;

export function evaluateGap(i: GapInput): GapResult {
  const days = daysBetween(i.today, i.targetDate);
  const weeksLeft = Math.round((days / 7) * 10) / 10;
  const blocksLeft = Math.round((days / 7 / BLOCK_WEEKS) * 10) / 10;
  const empty = { weeksLeft, blocksLeft, requiredPctPerBlock: null, scenarios: [] as GapResult["scenarios"] };
  if (i.current >= i.target) return { ...empty, verdict: "achieved", message: `Goal reached: ${i.current} W is at or above the ${i.target} W target.` };
  if (days <= 0) return { ...empty, verdict: "past_due", message: `The target date has passed and you are at ${i.current} W against a ${i.target} W goal; worth setting a new date.` };

  const exactBlocks = days / 7 / BLOCK_WEEKS;
  const required = Math.pow(i.target / i.current, 1 / exactBlocks) - 1;
  const scenarios = ([["conservative", CONSERVATIVE_PCT], ["typical", TYPICAL_PCT], ["ceiling", CEILING_PCT]] as const).map(([label, pct]) => ({
    label, pctPerBlock: pct, ftp: Math.round(i.current * Math.pow(1 + pct, exactBlocks)),
  }));
  const verdict: GapResult["verdict"] = required > CEILING_PCT ? "unlikely" : required > TYPICAL_PCT ? "stretch" : "on_track";
  const req = `${(required * 100).toFixed(1)}%`;
  const range = `${scenarios[0].ftp}-${scenarios[1].ftp} W at a conservative-to-typical ramp (${scenarios[2].ftp} W only at the safe ceiling)`;
  const message =
    verdict === "unlikely"
      ? `Goal: ${i.target} W by ${i.targetDate} (${weeksLeft} weeks). From ${i.current} W that needs about ${req} per 4-week block, above the safe ramp ceiling of ${CEILING_PCT * 100}% — not realistic by that date. Realistic by then: ${range}.`
      : `Goal: ${i.target} W by ${i.targetDate} (${weeksLeft} weeks, about ${blocksLeft} blocks). From ${i.current} W that needs about ${req} per block (${verdict === "stretch" ? "more than a typical ramp, a stretch" : "within a typical ramp"}). Realistic by then: ${range}.`;
  return { verdict, weeksLeft, blocksLeft, requiredPctPerBlock: required, scenarios, message };
}
```
Confirm `daysBetween(a, b)` in `utils/dates.ts` returns b − a in days (the map says `daysBetween` exists; READ it and adapt the sign/argument order). Test numbers: days = 76 → weeks 10.9, blocks 2.7; required = (260/241)^(1/2.714)−1 = exp(ln(1.07884)/2.714)−1 = exp(0.07589/2.714)−1 = exp(0.02796)−1 = 0.0284 → toBeCloseTo(0.028, 3) passes (|0.0284−0.028|<0.0005 ✓). typical scenario = 241×1.02^2.714 = 241×1.0552 = 254.3 ✓ (250 < x < 258). 255→260: required = (260/255)^(1/2.714)−1 = 0.0072 → on_track ✓. 216→260 required: (1.2037)^(0.3684)−1 = exp(0.1859×0.3684)−1 = 0.0709 > 0.04 → unlikely ✓; message contains "not realistic" ✓.

- [ ] **Step 4: Verify and commit** — `pnpm test && npx tsc --noEmit` green.

```bash
git add apps/backend/agents/progression
git commit -m "feat(progression): FTP trust (profile vs eFTP vs own efforts) and goal gap check (pure)"
```

---

### Task 6: Progress context for the coach (render + data glue + integration)

**Files:**
- Create: `agents/progression/progressContext.ts`, `progressContext.test.ts` (pure rendering); `agents/progression/progressData.ts` (DB glue)
- Modify: `agents/planning/athleteContext.ts`, `agents/chat/agent.ts` (`buildGoalContext`), `agents/chat/prompt.ts`, `agents/prescriptions/trace.ts` (+ `trace.test.ts`), `scripts/completionReport.ts`, `agents/notebook/noOwnerLiterals.test.ts` (TARGETS)

**Interfaces:**
- Produces:
  - `renderProgressContext(i: { ladder: LadderEntry[]; ftp: FtpTrust | null; gap: GapResult | null; adherence: ReturnType<typeof adherenceRates> | null; profile: ReturnType<typeof commitProfile>; recentReasons: { tired: number; busy: number; sick: number }; weekday: number }): string[]` — sections for the coach (empty array when there is nothing to say).
  - `loadProgressInputs(athleteId: string, today: string): Promise<{ results: DayResult[]; ladder: LadderEntry[]; ftp: FtpTrust | null; gap: GapResult | null }>` and `buildProgressContext(athleteId: string, today: string): Promise<{ sections: string[]; traceLines: string[] }>` in `progressData.ts`.
  - `TraceInput.progress?: string[]` / `DecisionTrace.progress` (up to 3 short lines) and one extra `explainTrace` line each.

- [ ] **Step 1: Failing tests** — `progressContext.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { renderProgressContext } from "./progressContext.js";

const none = { ladder: [], ftp: null, gap: null, adherence: null, profile: [], recentReasons: { tired: 0, busy: 0, sick: 0 }, weekday: 3 };

describe("renderProgressContext", () => {
  it("is empty when there is nothing to say", () => {
    expect(renderProgressContext(none)).toEqual([]);
  });
  it("renders ladder targets as soft targets that never override limits", () => {
    const out = renderProgressContext({ ...none, ladder: [{ energySystem: "vo2max", state: "advance", targetWorkMin: 22, intensityBandPct: [109, 115], intensityHold: false, reason: "3 of 3 key sessions went as prescribed" }] }).join("\n");
    expect(out).toContain("KEY-SESSION PROGRESSION");
    expect(out).toContain("vo2max: advance");
    expect(out).toContain("22 min of work");
    expect(out).toContain("109-115% of FTP");
    expect(out).toMatch(/never override/i);
  });
  it("tells the coach to hold intensity when FTP is doubtful", () => {
    const out = renderProgressContext({ ...none, ladder: [{ energySystem: "vo2max", state: "advance", targetWorkMin: 22, intensityBandPct: [109, 115], intensityHold: true, reason: "r" }] }).join("\n");
    expect(out).toMatch(/hold intensity/i);
  });
  it("renders the FTP check and the gap with instructions to discuss it honestly with the athlete", () => {
    const out = renderProgressContext({
      ...none,
      ftp: { state: "consistent", supportedByEfforts: true, thresholdUnverified: true, testDue: true, eftpRecent: 216, gapPct: 0.104, reasons: ["Intervals' estimate (216 W) is 10% below your 241 W."] },
      gap: { verdict: "stretch", weeksLeft: 10.9, blocksLeft: 2.7, requiredPctPerBlock: 0.028, scenarios: [], message: "Goal: 260 W by 2027-02-15." },
    }).join("\n");
    expect(out).toContain("FTP CHECK");
    expect(out).toContain("test");
    expect(out).toContain("GOAL REALISM");
    expect(out).toMatch(/honest/i);
    expect(out).toMatch(/proposeMilestones|confirm/i);
  });
  it("renders adherence, the weekday pattern and tiredness signals", () => {
    const out = renderProgressContext({
      ...none,
      adherence: { prescribed: 20, done: 12, adherence: 0.6, excused: 2, missed: 6, estimated: 3, pending: 0 },
      profile: [{ weekday: 3, prescribed: 4, done: 1, rate: 0.25, medianMin: 50, p80Min: 60 }, { weekday: 6, prescribed: 4, done: 4, rate: 1, medianMin: 150, p80Min: 170 }],
      recentReasons: { tired: 3, busy: 0, sick: 0 },
      weekday: 3,
    }).join("\n");
    expect(out).toContain("ADHERENCE");
    expect(out).toContain("60%");
    expect(out).toContain("Wed");
    expect(out).toMatch(/tired/i);
    expect(out).toMatch(/today is a wednesday/i);
  });
});
```
Add to `trace.test.ts`: `buildTrace({ ...base, progress: ["vo2max target 22 min"] }).progress` equals that array and `explainTrace` includes "Progression: vo2max target 22 min."; the `TraceInput` `base` helper in that file needs `progress: []` if you make the field required (make it optional).

- [ ] **Step 2: Implement `progressContext.ts`**

```ts
// apps/backend/agents/progression/progressContext.ts
// Pure: turn progression, FTP trust, gap check and adherence into context sections for the coach. Soft guidance only.
import type { adherenceRates, commitProfile } from "../../data/processors/adherence.js";
import type { FtpTrust } from "./ftpTrust.js";
import type { GapResult } from "./gapCheck.js";
import type { LadderEntry } from "./progression.js";

export interface ProgressRenderInput {
  ladder: LadderEntry[];
  ftp: FtpTrust | null;
  gap: GapResult | null;
  adherence: ReturnType<typeof adherenceRates> | null;
  profile: ReturnType<typeof commitProfile>;
  recentReasons: { tired: number; busy: number; sick: number };
  /** 1=Mon..7=Sun for the day being planned. */
  weekday: number;
}

const DAY = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_LONG = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function renderProgressContext(i: ProgressRenderInput): string[] {
  const out: string[] = [];

  if (i.ladder.length) {
    const lines = i.ladder.map((l) => {
      const target = l.targetWorkMin !== null ? `target about ${l.targetWorkMin} min of work` : "no target yet";
      const band = l.intensityBandPct ? `, ${l.intensityBandPct[0]}-${l.intensityBandPct[1]}% of FTP` : "";
      const hold = l.intensityHold ? " (hold intensity at the current level until the FTP check is settled; progress volume only)" : "";
      return `- ${l.energySystem}: ${l.state} — ${target}${band}${hold}. Why: ${l.reason}.`;
    });
    out.push(`KEY-SESSION PROGRESSION (soft targets for the next key session of each type; they never override the hard limits, readiness or red flags):\n${lines.join("\n")}`);
  }

  if (i.ftp && (i.ftp.reasons.length || i.ftp.testDue)) {
    out.push(`FTP CHECK (the athlete's tested FTP is the working number; do not change it yourself):\n${i.ftp.reasons.map((r) => `- ${r}`).join("\n")}${i.ftp.testDue ? "\n- A test is due: suggest scheduling it in the next recovery week and explain why, in plain words." : ""}`);
  }

  if (i.gap && i.gap.verdict !== "achieved") {
    out.push(
      `GOAL REALISM (facts, not a decision): ${i.gap.message}\nBe honest with the athlete about this when it comes up or when asked, and work out a plan together: present the options (keep going and retest, raise volume or intensity within safe limits, move the date, adjust the target). If they decide to change the goal, record it through proposeMilestones and the usual confirmation flow. Do not change the goal on your own and do not be alarmist.`,
    );
  }

  const a = i.adherence;
  if (a && a.adherence !== null) {
    const lines = [`- ${Math.round(a.adherence * 100)}% of the sessions that were due in the last 90 days were done (${a.done} of ${a.done + a.missed}; ${a.estimated} identified by comparing the workout with the plan; ${a.excused} excused).`];
    if (i.recentReasons.tired >= 2) lines.push(`- The athlete reported being tired for ${i.recentReasons.tired} recent missed sessions: favour recovery and do not stack hard days.`);
    if (i.recentReasons.sick > 0) lines.push("- Recent illness is on record: respect any return-to-training limits.");
    out.push(`ADHERENCE:\n${lines.join("\n")}`);
  }

  const today = i.profile.find((p) => p.weekday === i.weekday);
  if (i.profile.length) {
    const rows = i.profile.map((p) => `${DAY[p.weekday]} ${p.rate === null ? "-" : `${Math.round(p.rate * 100)}%`} done${p.medianMin !== null ? `, usually ${p.medianMin} min` : ""}`).join("; ");
    const hint = today && today.rate !== null && today.rate < 0.5 && today.medianMin !== null ? ` Today is a ${DAY_LONG[i.weekday]}, which the athlete often skips: size today's session near ${today.medianMin} min.` : ` Today is a ${DAY_LONG[i.weekday]}.`;
    out.push(`WEEKDAY PATTERN (last 90 days; place key sessions on reliable days and size sessions near the usual duration on weak days): ${rows}.${hint}`);
  }
  return out;
}
```

- [ ] **Step 3: Trace** — in `agents/prescriptions/trace.ts` add optional `progress?: string[]` to `TraceInput` and `progress: string[]` to `DecisionTrace` (`buildTrace` sets `progress: (i.progress ?? []).slice(0, 3).map((s) => s.slice(0, 120))`); `explainTrace` appends `Progression: ${line}.` for each. Update `trace.test.ts` as described.

- [ ] **Step 4: Data glue `progressData.ts`** — READ these first: `db/loaders.ts` (`loadActivities`, `loadPrescribedWorkouts`, `loadActivityIntervals`, `loadGoalMilestones`, `loadProfile`), `data/processors/cycleTracker.ts` (`computeCurrentBlockBounds`), `agents/notebook/store.ts` (`loadNotebook`), `agents/notebook/effects.ts` (`excusedDates`), `settings/loadSettings.ts` (`loadFtpTestSettings`). Implement:

```ts
// apps/backend/agents/progression/progressData.ts
// Glue: load what the pure progression modules need, run them once per planning day, and render the coach sections.
export async function loadProgressInputs(athleteId: string, today: string) { /* below */ }
export async function buildProgressContext(athleteId: string, today: string): Promise<{ sections: string[]; traceLines: string[] }> { /* below */ }
```
  - **Adherence window:** the last 90 days. Prescriptions via `loadPrescribedWorkouts(athleteId, { from: addDays(today, -90), to: addDays(today, 7) })` excluding `intensity === "rest"`; each → `AdherenceRx` (`phases` from `agentOutput.phases` or `[]`; `committed: !!committedAt`).
  - **Activities:** `select` from `activities` for the same window (id, activity_date, sport, name, duration_secs, tss, intensity_factor, paired_event_id, raw_data) — use a direct `db.from("activities")` select because `loadActivities` drops `raw_data`; map `intensity_factor` to a fraction (`v > 3 ? v / 100 : v`; stored values are percentages like 88.8) and `efforts` from `loadActivityIntervals`-style rows: query `activity_intervals` once for all activity ids in the window (`.in("activity_id", ids)`), keep `interval_type === "WORK"` with `moving_time >= 120` s → `{ minutes: moving_time / 60, watts: average_watts }` (skip null watts).
  - **Reasons:** `select * from day_reasons` for the window → `Map<date, {reason, activityId}>`; if the table/column is missing (migration not applied) treat as empty (log the error class only).
  - **Excused by notebook:** `excusedDates(await loadNotebook(athleteId, { includeInactiveSince: from }), from, today)`.
  - **DayResults:** `classifyDay` per prescription with `ftp = profile.ftp`.
  - **Ladder:** key sessions = results whose `sessionType === "key"` in the last 28 days, joined to their prescription's `energySystem` and `workMinutes(phases)` (prescribed) and the matched activity's work minutes (sum of efforts with watts ≥ 0.9 × the lowest ≥90% phase power; reuse the same rule as `structureScore`: export a tiny `workMinutesAchieved(phases, efforts, ftp)` from `sessionMatch.ts` and use it here and in `structureScore`), RPE from `rpe ?? session_rpe`. `interrupted` = any notebook item with subtype `illness`/`pain` overlapping the last 14 days. `ftpDiverged` = `ftp.state === "diverged"`.
  - **FTP trust:** `eftp` series from activity `raw_data.icu_rolling_ftp` (bike activities, last 60 days; `{date, value}`), `efforts` = all WORK efforts ≥ 3.5 min of bike activities in the last 56 days, `profileFtp = profile.ftp` (skip the check when null), `blocksSinceTest` from `lastTestOn` via `computeCurrentBlockBounds`/block arithmetic (number of 4-week blocks between `lastTestOn` and `today`, or `null` when unknown), `testEveryBlocks` from settings.
  - **Gap:** from the active FTP milestone (`loadGoalMilestones(athleteId, { status: "active" })`, `metricKey === "ftp"`): `current = profile.ftp`, `target = targetValue`, `targetDate`.
  - **Render:** `renderProgressContext({... recentReasons: counts of tired/busy/sick reasons in the last 14 days, weekday of today })`. `traceLines`: up to 3 short strings, e.g. `vo2max key-session target ~22 min (advance)`, `FTP check: test recommended`.
  - Every sub-step is wrapped so that **a failure returns whatever was computed or `{ sections: [], traceLines: [] }` and logs only the error class** — progression is advisory and must never break planning (unlike the 3b notebook limits, which fail closed).
- [ ] **Step 5: Integrate** — (a) `agents/planning/athleteContext.ts`: after the notebook block, `const progress = await buildProgressContext(athleteId, date).catch(() => ({ sections: [], traceLines: [] }))`, push `...progress.sections` into `sections` (before the chat tail) and expose `progressTrace: string[]` on `AthleteDayContext`. (b) The three call sites that build a trace (`runDailyAnalysis`, `replanWeekWorkouts`, `applyRegenerateWorkout`) pass `progress: ctx.progressTrace` to `buildTrace`. (c) `agents/chat/agent.ts` `buildGoalContext`: append the FTP-check and goal-realism sections by calling `buildProgressContext(athleteId, todayFor(tz, new Date()))` and adding only the sections that start with `FTP CHECK` or `GOAL REALISM` (the chat does not need the ladder), inside the existing try/catch. (d) `agents/chat/prompt.ts` static prompt: add a short paragraph "GOAL CONVERSATIONS" telling the coach that when the athlete asks about the goal or when GOAL REALISM / FTP CHECK context is present it must be honest, give the numbers it was given (never invent others), offer options and let the athlete decide. (e) `scripts/completionReport.ts`: after the existing output also print the new adherence rates and the weekday commit profile using `classifyDay` over the same data (read-only script; do not run it).
- [ ] **Step 6: Verify and commit** — add `agents/progression/progressContext.ts` to the `noOwnerLiterals` TARGETS (the pure files in `agents/progression/` and `data/processors/sessionMatch.ts`, `adherence.ts` too). `pnpm test && npx tsc --noEmit` green. Read every edited function once for unused imports. Nothing is run live.

```bash
git add -A apps/backend
git commit -m "feat(progression): progress context for the coach (ladder, FTP check, goal realism, adherence) and its wiring"
```

---

### Task 7: Adherence API and the dashboard "tap"

**Files:**
- Create: `apps/backend/api/routes/adherence.ts`
- Modify: `apps/backend/api/index.ts`, `apps/frontend/app/[locale]/(protected)/dashboard/page.tsx`, `apps/frontend/messages/en.json`

**Interfaces:**
- `GET /adherence/:athleteId/unresolved?days=14` → `{ days: { date, sport, intensity, durationMin, candidates: { id, name, durationMin, sport }[] }[] }` (at most 3, newest first; uses `loadProgressInputs` results + the day's same-date activities as `candidates`).
- `POST /adherence/:athleteId/reason` body `{ date: "YYYY-MM-DD", reason: "tired"|"busy"|"sick"|"planned_rest"|"did_differently"|"other", activityId?: string }` → `{ ok: true }`. Upserts `day_reasons`; for `sick` also adds an illness notebook item (`kind: "health"`, `subtype: "illness"`, `tags: ["illness"]`, `startsOn = endsOn = date`, `source: "ui"`, summary "Sick (reported on the dashboard)") through `applyNotebookOps(..., { actor: "athlete_ui" })`; `did_differently` requires `activityId` and validates that it is an activity of that date.

- [ ] **Step 1: Routes** — read `api/routes/notebook.ts` for the style (zod body parsing, `isUnknownAthlete`, error mapping) and `api/index.ts` for mounting. Implement both endpoints with zod validation (date via `isIsoDate`), reject future dates, and map a missing `day_reasons` table to a 503 with a plain message. Use `todayFor(profile.timezone ?? "UTC", new Date())` for "today". No message bodies in logs.
- [ ] **Step 2: Strings** — `messages/en.json`, under `dashboard`, add:

```json
"missed": {
  "title": "Missed sessions",
  "subtitle": "No activity was found for these planned sessions. What happened?",
  "tired": "Too tired",
  "busy": "Too busy",
  "sick": "Sick or injured",
  "planned_rest": "Planned rest",
  "did_differently": "I did something else",
  "other": "Other",
  "pick": "Which activity was it?",
  "saved": "Thanks, noted.",
  "error": "That didn't work. Please try again."
}
```
- [ ] **Step 3: UI** — in the dashboard page add a small client component `MissedSessions` (copy the SWR + button patterns of the workout card and the notebook page; read `apps/frontend/AGENTS.md` and an existing component first): `useSWR(`${API_URL}/adherence/${ATHLETE_ID}/unresolved?days=14`)`; for each day a row "Mon 30 Nov — bike, easy, 60 min" with the six reason buttons; choosing "I did something else" first shows the `candidates` as buttons (if there are none, hide that option); POST to `/reason`, then `mutate()`; render nothing when the list is empty; show the error string on failure. Place it directly below the workout card.
- [ ] **Step 4: Verify and commit** — `cd apps/backend && pnpm test && npx tsc --noEmit`; `cd ../frontend && npx tsc --noEmit`. No dev server, no live calls.

```bash
git add -A apps
git commit -m "feat(adherence): missed-session reasons API and dashboard prompt"
```

---

### Task 8: Athlete-timezone "today" in the remaining UTC spots

**Files:**
- Modify: `apps/backend/api/routes/analysis.ts` (`/today`, `/upcoming`, and any other `new Date().toISOString().slice(0, 10)`), `apps/backend/agents/tools/getGoalProgress.ts`, `apps/backend/agents/chat/agent.ts` (`buildGoalContext`, `buildScheduleContext` if they use UTC), `apps/backend/api/routes/workout.ts` (`getTodayDate()` use), `apps/backend/utils/dates.ts` only if a tiny helper helps

- [ ] **Step 1:** `grep -rn "toISOString().slice(0, 10)\|getTodayDate()" apps/backend --include="*.ts" --exclude-dir=node_modules` and list every use that means "the athlete's today". For each, load the profile timezone (`loadProfile(athleteId)` is already used nearby in most handlers) and use `todayFor(profile.timezone ?? "UTC", new Date())`. Leave date arithmetic on explicit dates (`addDays`, ranges) alone.
- [ ] **Step 2: Verify and commit** — `pnpm test && npx tsc --noEmit` green; read each edited handler once. Nothing is run live.

```bash
git add apps/backend
git commit -m "fix(dates): use the athlete's timezone for 'today' in routes and goal tools"
```

---

### Task 9: FTP test day

The coach's core rules forbid hard or moderate sessions in a recovery week, but the planned FTP test belongs in a recovery week (owner's plan: test in the recovery week of the current block, then every 3-4 blocks). A test therefore needs an explicit, athlete-scheduled exception.

**Files:**
- Modify: `agents/tools/recordAthleteFact.ts` (tool description), `agents/notebook/extractor.ts` (rules text), `agents/planning/athleteContext.ts`, `agents/progression/progressContext.ts` (+test), `data/sync/pipeline.ts` (`syncAthleteThresholds`), `agents/notebook/noOwnerLiterals.test.ts` only if a new non-test file is added

**Interfaces:**
- A scheduled test is a notebook item `kind: "intent"`, `tags: ["ftp_test"]`, `startsOn = endsOn = <test date>`, `effects: [{ type: "planned_session", sport: "bike", durationMin: <n>, intensity: "hard" }]`, created by the athlete in chat ("I'll do my FTP test on Wednesday") or on the notebook page. No new table.
- `ftpTestSection(i: { testToday: boolean; testTomorrow: boolean; yesterdayWasTest: boolean }): string[]` (pure, in `progressContext.ts`).

- [ ] **Step 1: Failing test** — in `progressContext.test.ts` add:

```ts
import { ftpTestSection } from "./progressContext.js";

describe("ftpTestSection", () => {
  it("is empty when no test is near", () => {
    expect(ftpTestSection({ testToday: false, testTomorrow: false, yesterdayWasTest: false })).toEqual([]);
  });
  it("on test day: suspends the recovery-week hard-session rule for this one session, keeps safety limits, lets the athlete choose the protocol", () => {
    const out = ftpTestSection({ testToday: true, testTomorrow: false, yesterdayWasTest: false }).join("\n");
    expect(out).toContain("FTP TEST DAY");
    expect(out).toMatch(/recovery week/i);
    expect(out).toMatch(/hard limits|readiness/i);
    expect(out).toMatch(/protocol/i);
    expect(out).toMatch(/do not (set|change)|never write/i);
  });
  it("the day before: easy or rest; the day after: easy recovery", () => {
    expect(ftpTestSection({ testToday: false, testTomorrow: true, yesterdayWasTest: false }).join(" ")).toMatch(/day before.*easy|easy.*day before/i);
    expect(ftpTestSection({ testToday: false, testTomorrow: false, yesterdayWasTest: true }).join(" ")).toMatch(/after.*easy|easy.*after/i);
  });
});
```

- [ ] **Step 2: Implement** — in `progressContext.ts`:

```ts
export function ftpTestSection(i: { testToday: boolean; testTomorrow: boolean; yesterdayWasTest: boolean }): string[] {
  if (i.testToday) {
    return [
      "FTP TEST DAY: the athlete scheduled an FTP test for today. For this one session the recovery-week rule against hard sessions is suspended, but the HARD LIMITS and readiness still win (if readiness is low or rest, say so and suggest moving the test). Propose a standard protocol and let the athlete choose it (for example a 20-minute test with FTP about 95% of the average power, or a ramp test), with a proper warm-up and a cool-down. Do not set or change the athlete's FTP yourself: they update it in Intervals after the test. Tell them the result will also reset the key-session progression.",
    ];
  }
  if (i.testTomorrow) return ["FTP TEST TOMORROW: the day before the test keep today easy or rest so the athlete arrives fresh."];
  if (i.yesterdayWasTest) return ["FTP TEST YESTERDAY: keep today easy recovery; do not stack another hard session."];
  return [];
}
```
- [ ] **Step 3: Wire** — in `athleteContext.ts` after `buildProgressContext`, find the notebook items with the tag `ftp_test` (from the already loaded `items`): `testToday` if one has `startsOn <= date <= endsOn` and `date === startsOn`, `testTomorrow` if `startsOn === addDays(date, 1)`, `yesterdayWasTest` if `startsOn === addDays(date, -1)`; push `...ftpTestSection(...)` into `sections` right after the limits block (before the notebook block). The planned session itself still reaches the coach through the existing `plannedRequest`; the constraint check (readiness/limits) is unchanged, so the test is refused automatically on a rest or low-readiness day.
- [ ] **Step 4: Capture** — in `recordAthleteFact`'s tool description and in `EXTRACTOR_RULES` rule 6, add one sentence: "If the athlete says they will do an FTP test on a date, record an intent item tagged `ftp_test` with a planned_session (bike, hard) on that date." (Keep `extractor.fixtures.test.ts` and the eval fixtures passing: add one fixture, `"schedules an FTP test"`, expecting an add with `kindIn: ["intent"]`, `tagsInclude: ["ftp_test"]`, `effectTypes: ["planned_session"]`, startsOn the stated date, with its gold output.)
- [ ] **Step 5: Record the test automatically** — in `syncAthleteThresholds` (`data/sync/pipeline.ts`), before it overwrites `athlete_profiles.ftp`, read the current `ftp`; when the new Intervals FTP differs from the stored one by at least 2 W (and the stored one is not null), upsert `athlete_settings.last_ftp_test_on = <today in the athlete's timezone>` (best effort, errors swallowed and logged by class only; a missing column degrades silently). Rationale: the athlete only changes FTP in Intervals after a test or a deliberate review, which is exactly the moment the test counter should reset.
- [ ] **Step 6: Verify and commit** — `pnpm test && npx tsc --noEmit` green (the extractor fixtures test must still pass with the new fixture's gold output).

```bash
git add -A apps/backend
git commit -m "feat(progression): FTP test day exception for recovery weeks, scheduled in chat, and automatic test-date reset when FTP changes"
```

---

### Task 10: Docs and final verification

- [ ] **Step 1:** `apps/backend/ARCHITECTURE.md` — add "Phase 3c — progression and adherence": the day-state order (R1), the estimator inputs (R3), the ladder rules and constants (R4), the FTP-trust logic (R5), the gap check (R6), the `day_reasons` table and the tap (R7), the commit profile as soft context (R8), where each section is injected (`buildAthleteContext`, chat goal context), the `progress` lines in the decision trace, and the advisory/fail-open behaviour of progress context versus the fail-closed notebook limits.
- [ ] **Step 2:** `docs/superpowers/next-steps.md` — mark 3c built; list what the owner must apply/verify: apply `phase3c_adherence.sql`; set `athlete_settings.last_ftp_test_on` (and optionally `ftp_test_every_blocks`) when a test is done (`insert into athlete_settings (athlete_id, last_ftp_test_on) values ('<id>', '<date>') on conflict (athlete_id) do update set last_ftp_test_on = excluded.last_ftp_test_on;`); check the dashboard "Missed sessions" prompt appears for past days without a matching activity; ask the coach "is my FTP goal realistic?" and check it answers with the numbers from the context; known limits: estimator thresholds and the ladder/ramp percentages are defaults pending review, the estimator compares against `agent_output.phases` only (run/swim structure is not compared), auto-push is not built, FTP is never written automatically.
- [ ] **Step 3:** From `apps/backend`: `pnpm test && npx tsc --noEmit && pnpm test:tz`; from `apps/frontend`: `npx tsc --noEmit`. Report the numbers.
- [ ] **Step 4: Commit**

```bash
git add -A apps/backend/ARCHITECTURE.md docs
git commit -m "docs: phase 3c architecture notes and next steps"
```

---

## Self-review (plan author)

**Spec coverage (3.15 / 3c):** key-session ladder (advance +10–15%, hold, regress after failure/interruption) → Task 4 (R4); goal gap check with honest message (R6) → Task 5; FTP checkpoint = FTP trust + a test every `ftp_test_every_blocks` (default 3) blocks and when diverged (R5) → Tasks 1, 5, 6; commit-rate mechanisms: (a) the reason tap → Tasks 1, 7 (R7), (b) commit profile → Tasks 3, 6 (R8), (c) delivered-load baseline is Phase 5; "daily coach prompt receives the next key-session target and the gap-check message; precedence: clamped by readiness caps, constraint effects and red flags" → Task 6 (soft targets, stated as never overriding limits; enforcement beyond duration/intensity/sport is prompt-level, a deliberate deviation from "the validator clamps targetWorkMin/intensityPct" because the validator has no work-minute input — recorded in the global constraints). New (owner-requested, not in the spec): the adherence estimator (R1–R3) and the collaborative goal conversation (R6).
**Not in 3c:** auto-push (R9), proactive messages, weekly plan/budget, baseline-lift proposal (needs the weekly review), writing FTP anywhere.
**Placeholder scan:** none in new modules (full code + tests for Tasks 2–5 and the renderer); Tasks 6–8 describe glue edits with explicit read-first instructions and exact data shapes because they modify large existing functions.
**Type consistency:** `DayState`/`DayResult`/`AdherenceRx`/`AdherenceAct` (Task 3) are consumed by Tasks 4, 6, 7; `RxForMatch.phases` shape equals `agent_output.phases`; `LadderEntry`, `FtpTrust`, `GapResult` (Tasks 4–5) are the inputs of `renderProgressContext` (Task 6); `workMinutesAchieved` is added to `sessionMatch.ts` in Task 6 and reused by `structureScore`.

## Execution Handoff

Plan saved to `docs/superpowers/plans/2026-12-02-phase-3c-progression-adherence.md`. Execute with superpowers:subagent-driven-development. The owner applies `phase3c_adherence.sql` before Tasks 6–7 are exercised live. **Do not start until the owner says go.**
