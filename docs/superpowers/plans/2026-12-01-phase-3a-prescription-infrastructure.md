# Phase 3a — Prescription Infrastructure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop the system from overwriting workouts the athlete already pushed to Intervals or confirmed in chat: every prescription write goes through one function (`savePrescription`) that enforces a single lock rule, never deletes-then-inserts, and keeps the Intervals event in sync.

**Architecture:** Pure, tested decision modules (`constraints`, `decide`) and a deps-injected `savePrescription` / `reconcileCommitted` (same pattern as `commitPrescription`), with a thin DB/Intervals glue file. `structured()` gets a `check` hook and a typed `StructuredValidationError`; the coach call uses a deterministic validator and a safe fallback prescription. All six existing writers are rewired to the single path.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), Hono, Supabase (PostgREST; migrations run manually in the SQL editor), zod 4, vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-athlete-notebook-and-proactive-coaching.md` §3.5 (Phase 3a). Findings that this plan fixes: G6 (the largest real bug). Predecessor plan: `docs/superpowers/plans/2026-12-01-phase-2-capture-and-visibility.md`.

## Global Constraints

- Backend commands run from `apps/backend`: tests `pnpm test`, types `npx tsc --noEmit` (clean after every task). The shared package type is rebuilt with `pnpm --filter @intervals/shared build` from the repo root.
- **Unit-tested modules must not import `db/client.ts`** (directly or transitively). DB access lives only in `agents/prescriptions/prescriptionDeps.ts` and the call sites.
- **One write path:** after Task 6/7, nothing outside `savePrescription` (via `prescriptionDeps.ts`) inserts, updates or deletes `prescribed_workouts` content. `saveCommit` (commit columns) and `scripts/linkPushedEvents.ts` (one-off) are the only other writers and keep their narrow column sets.
- **Never delete a prescription row** to replace it. No code path may delete then insert.
- No owner-specific literals in new code; never log message bodies or notebook text; "today" is `todayFor(profile.timezone ?? "UTC", now)`.
- Safety numbers (readiness caps) are generic defaults pending clinician review; they may only tighten.
- Do not use `sed -i` (macOS leaves backup files that get committed): use the Edit tool. Before committing run `git status --short` and stage only intended files.
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Rulings made while writing this plan

- **R1 — Lock rule (spec 3.5, one rule):** a row is *locked* if `committed_at` or `athlete_confirmed_at` is set. Three write intents: `system` (daily cron without force, replan) never changes a locked row; `athlete` (regenerate after confirm, `force`, `/analysis/run`, push, edit) may; `safety` (readiness `rest`/`low` that the locked workout violates) may and records `adapted_reason`.
- **R2 — No generation when nothing may change:** if today's row is locked and does not violate the day's hard constraints and the run is not forced, the daily step **skips the coach LLM call entirely** (saves tokens, cannot overwrite).
- **R3 — Intervals sync is DB-first with a pending flag for every change to a committed row** (simpler than the spec's Intervals-first for athlete changes; same guarantee because `reconcileCommitted` retries): the DB row changes, `provider_sync_pending = true`, an immediate best-effort reconcile runs, and the cron's first step retries any leftovers. A new `rest` prescription on a committed row deletes the Intervals event (404 tolerated) and clears the commit columns.
- **R4 — No `slot_no`** (Phase 5): the key stays `(athlete_id, workout_date)`.
- **R5 — Fallback only on validation exhaustion:** a plain LLM/network error still throws (the old row stays, because nothing is deleted first); only `StructuredValidationError` produces the deterministic fallback.
- **R6 — Readiness constraints in 3a, notebook effects in 3b:** `DayConstraints` already has the fields effects need; 3a fills it from the real readiness only.
- **R7 — `adapted_reason`/`source` are columns written by the system**, not new LLM output fields.

## File Structure

**Create (`apps/backend`):**
- `db/migrations/phase3a_prescription_lock.sql` — `athlete_confirmed_at`, `adapted_reason`, `source`.
- `agents/prescriptions/constraints.ts` (+test) — `DayConstraints`, `constraintsFromReadiness`, `violations`.
- `agents/prescriptions/decide.ts` (+test) — `isLocked`, `decideWrite`, `planDailyWrite`.
- `agents/llm/structuredLoop.ts` (+test) — retry loop with `check` and `StructuredValidationError`.
- `agents/prescriptions/validate.ts`, `fallback.ts` (+tests).
- `agents/prescriptions/save.ts`, `reconcile.ts` (+tests) — deps-injected.
- `agents/prescriptions/prescriptionDeps.ts` — DB + Intervals glue.

**Modify:** `packages/shared/src/types/workout.ts`, `data/intervals/mapper.ts` (type fields), `agents/llm/adapter.ts`, `agents/coach/agent.ts`, `agents/daily.ts`, `agents/dailyCycle.ts`, `api/routes/analysis.ts`, `api/routes/workout.ts`, `agents/tools/regenerateWorkout.ts`, `ARCHITECTURE.md`, `docs/superpowers/next-steps.md`.

---

### Task 1: Migration and type fields

**Files:**
- Create: `apps/backend/db/migrations/phase3a_prescription_lock.sql`
- Modify: `packages/shared/src/types/workout.ts`, `apps/backend/data/intervals/mapper.ts`, `apps/backend/data/intervals/mapper.test.ts`

**Interfaces:**
- Produces: columns `prescribed_workouts.athlete_confirmed_at TIMESTAMPTZ`, `.adapted_reason TEXT`, `.source TEXT`; `PrescribedWorkout` gains optional `athleteConfirmedAt`, `adaptedReason`, `source`, `providerSyncPending`; `fromPrescribedWorkoutRow` maps them.

- [ ] **Step 1: Migration**

```sql
-- Phase 3a: single lock rule columns on prescribed_workouts.
-- Run in the Supabase SQL editor. No existing rows are rewritten.
-- DOWN: ALTER TABLE prescribed_workouts DROP COLUMN IF EXISTS source, DROP COLUMN IF EXISTS adapted_reason, DROP COLUMN IF EXISTS athlete_confirmed_at;
BEGIN;
ALTER TABLE prescribed_workouts
  ADD COLUMN IF NOT EXISTS athlete_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS adapted_reason       TEXT,
  ADD COLUMN IF NOT EXISTS source               TEXT CHECK (source IS NULL OR source IN ('daily','force','run','replan','regenerate','push'));
COMMIT;
```

- [ ] **Step 2: Failing mapper test** — in `data/intervals/mapper.test.ts` add (reuse the file's existing helpers/imports; add `fromPrescribedWorkoutRow` to its import from `./mapper.js` if absent):

```ts
describe("fromPrescribedWorkoutRow lock fields", () => {
  const row = {
    id: "p1", athlete_id: "a", workout_date: "2026-12-02", sport: "bike", duration_min: 60, intensity: "easy", session_type: "endurance",
    energy_system: "base", had_deviation_flag: false, deviation_severity: null, structure: "- 60m 60%", rationale: "r", agent_output: {}, model_used: "m",
    completed: false, provider_event_id: "123", committed_at: "2026-12-01T07:00:00Z", provider_sync_pending: true,
    athlete_confirmed_at: "2026-12-01T08:00:00Z", adapted_reason: "readiness is low", source: "regenerate",
  };
  it("maps the lock, sync and provenance fields", () => {
    expect(fromPrescribedWorkoutRow(row)).toMatchObject({
      athleteConfirmedAt: "2026-12-01T08:00:00Z", adaptedReason: "readiness is low", source: "regenerate", providerSyncPending: true,
    });
  });
  it("defaults them to null/false when absent", () => {
    const { athlete_confirmed_at, adapted_reason, source, provider_sync_pending, ...rest } = row;
    expect(fromPrescribedWorkoutRow(rest)).toMatchObject({ athleteConfirmedAt: null, adaptedReason: null, source: null, providerSyncPending: false });
  });
});
```
Run `pnpm vitest run data/intervals/mapper.test.ts` → FAIL.

- [ ] **Step 3: Implement** — in `packages/shared/src/types/workout.ts` add to `PrescribedWorkout` (next to `providerEventId?`/`committedAt?`): `athleteConfirmedAt?: string | null; adaptedReason?: string | null; source?: string | null; providerSyncPending?: boolean;`. In `fromPrescribedWorkoutRow` (`data/intervals/mapper.ts`) add: `athleteConfirmedAt: r.athlete_confirmed_at ?? null, adaptedReason: r.adapted_reason ?? null, source: r.source ?? null, providerSyncPending: r.provider_sync_pending ?? false,`.

- [ ] **Step 4: Verify** — from the repo root `pnpm --filter @intervals/shared build`; then in `apps/backend`: `pnpm test && npx tsc --noEmit` → green.

- [ ] **Step 5: Commit**

```bash
git add apps/backend/db/migrations/phase3a_prescription_lock.sql packages/shared apps/backend/data/intervals
git commit -m "feat(db): phase 3a prescription lock columns and mapper fields"
```
> **Owner action:** apply `phase3a_prescription_lock.sql` in the Supabase SQL editor before Task 6/7 are exercised live (unit tests do not need it). Verify with `select athlete_confirmed_at, adapted_reason, source from prescribed_workouts limit 1;`.

---

### Task 2: Constraints and write decisions (pure)

**Files:**
- Create: `apps/backend/agents/prescriptions/constraints.ts`, `constraints.test.ts`, `decide.ts`, `decide.test.ts`

**Interfaces:**
- Produces:
  - `type Level = "moderate" | "hard"`; `type Readiness = "high" | "moderate" | "low" | "rest"`
  - `interface DayConstraints { restOnly: boolean; maxDurationMin: number | null; noIntensity: Level[]; sportRestrictions: Record<string, Level[]>; avoidSports: string[]; reasons: string[] }`
  - `constraintsFromReadiness(readiness: Readiness): DayConstraints`
  - `violations(rx: { sport: string | null; durationMin: number | null; intensity: string | null }, c: DayConstraints): string[]`
  - `interface ExistingRx { committedAt: string | null; athleteConfirmedAt: string | null; providerEventId: string | null; sport: string | null; durationMin: number | null; intensity: string | null }`
  - `isLocked(r: Pick<ExistingRx, "committedAt" | "athleteConfirmedAt"> | null): boolean`
  - `type Intent = "system" | "athlete" | "safety"`; `type Source = "daily" | "force" | "run" | "replan" | "regenerate" | "push"`; `interface WriteInput { intent: Intent; source: Source; confirmed?: boolean; adaptedReason?: string | null }`
  - `type Decision = { action: "insert"; confirmedAt: "set" | "none"; adaptedReason: string | null } | { action: "update"; confirmedAt: "set" | "clear" | "keep"; syncPending: boolean; adaptedReason: string | null } | { action: "skip"; reason: "locked" }`
  - `decideWrite(existing: ExistingRx | null, input: WriteInput): Decision`
  - `planDailyWrite(existing: ExistingRx | null, c: DayConstraints, opts: { force: boolean; isToday: boolean }): { generate: boolean; intent: Intent; reason: string | null }`

- [ ] **Step 1: Failing tests**

`constraints.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { constraintsFromReadiness, violations } from "./constraints.js";

describe("constraintsFromReadiness", () => {
  it("rest means rest only; low forbids hard; high/moderate are unrestricted", () => {
    expect(constraintsFromReadiness("rest")).toMatchObject({ restOnly: true, reasons: ["readiness is rest"] });
    expect(constraintsFromReadiness("low")).toMatchObject({ restOnly: false, noIntensity: ["hard"], reasons: ["readiness is low"] });
    for (const r of ["high", "moderate"] as const) expect(constraintsFromReadiness(r)).toMatchObject({ restOnly: false, noIntensity: [], reasons: [] });
  });
});

describe("violations", () => {
  const free = constraintsFromReadiness("high");
  it("flags a non-rest session on a rest-only day, but accepts rest", () => {
    const c = constraintsFromReadiness("rest");
    expect(violations({ sport: "bike", durationMin: 60, intensity: "easy" }, c)).toEqual(["a rest day is required"]);
    expect(violations({ sport: "rest", durationMin: 0, intensity: "rest" }, c)).toEqual([]);
  });
  it("flags hard on a low-readiness day", () => {
    const c = constraintsFromReadiness("low");
    expect(violations({ sport: "run", durationMin: 40, intensity: "hard" }, c)).toEqual(["hard intensity is not allowed"]);
    expect(violations({ sport: "run", durationMin: 40, intensity: "easy" }, c)).toEqual([]);
  });
  it("flags duration caps, sport restrictions and avoided sports (used by Phase 3b effects)", () => {
    const c = { ...free, maxDurationMin: 45, sportRestrictions: { run: ["moderate", "hard"] as ("moderate" | "hard")[] }, avoidSports: ["swim"] };
    expect(violations({ sport: "bike", durationMin: 60, intensity: "easy" }, c)).toEqual(["60 min exceeds the 45 min cap"]);
    expect(violations({ sport: "run", durationMin: 30, intensity: "moderate" }, c)).toEqual(["moderate run is not allowed"]);
    expect(violations({ sport: "swim", durationMin: 30, intensity: "easy" }, c)).toEqual(["swim should be avoided"]);
  });
  it("ignores null fields", () => {
    expect(violations({ sport: null, durationMin: null, intensity: null }, constraintsFromReadiness("low"))).toEqual([]);
  });
});
```

`decide.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { constraintsFromReadiness } from "./constraints.js";
import { decideWrite, isLocked, planDailyWrite, type ExistingRx } from "./decide.js";

const row = (o: Partial<ExistingRx> = {}): ExistingRx => ({ committedAt: null, athleteConfirmedAt: null, providerEventId: null, sport: "bike", durationMin: 60, intensity: "hard", ...o });
const pushed = row({ committedAt: "2026-12-01T07:00:00Z", providerEventId: "e1" });
const confirmed = row({ athleteConfirmedAt: "2026-12-01T08:00:00Z" });

describe("isLocked", () => {
  it("is locked when committed or confirmed", () => {
    expect(isLocked(row())).toBe(false);
    expect(isLocked(pushed)).toBe(true);
    expect(isLocked(confirmed)).toBe(true);
    expect(isLocked(null)).toBe(false);
  });
});

describe("decideWrite", () => {
  it("inserts when there is no row (and records a chat confirmation)", () => {
    expect(decideWrite(null, { intent: "system", source: "daily" })).toEqual({ action: "insert", confirmedAt: "none", adaptedReason: null });
    expect(decideWrite(null, { intent: "athlete", source: "regenerate", confirmed: true })).toEqual({ action: "insert", confirmedAt: "set", adaptedReason: null });
  });
  it("updates an unlocked row in place for any intent", () => {
    expect(decideWrite(row(), { intent: "system", source: "replan" })).toEqual({ action: "update", confirmedAt: "keep", syncPending: false, adaptedReason: null });
  });
  it("never lets a system write change a locked row", () => {
    expect(decideWrite(pushed, { intent: "system", source: "daily" })).toEqual({ action: "skip", reason: "locked" });
    expect(decideWrite(confirmed, { intent: "system", source: "replan" })).toEqual({ action: "skip", reason: "locked" });
  });
  it("lets an athlete action change a pushed row and flags the Intervals event for sync", () => {
    expect(decideWrite(pushed, { intent: "athlete", source: "force" })).toEqual({ action: "update", confirmedAt: "clear", syncPending: true, adaptedReason: null });
    expect(decideWrite(pushed, { intent: "athlete", source: "regenerate", confirmed: true })).toEqual({ action: "update", confirmedAt: "set", syncPending: true, adaptedReason: null });
  });
  it("lets a safety write change a locked row, clears the confirmation and records the reason", () => {
    expect(decideWrite(confirmed, { intent: "safety", source: "daily", adaptedReason: "readiness is low" })).toEqual({ action: "update", confirmedAt: "clear", syncPending: false, adaptedReason: "readiness is low" });
    expect(decideWrite(pushed, { intent: "safety", source: "daily", adaptedReason: "readiness is rest" })).toMatchObject({ syncPending: true, adaptedReason: "readiness is rest" });
  });
});

describe("planDailyWrite", () => {
  const ok = constraintsFromReadiness("high");
  const low = constraintsFromReadiness("low");
  it("generates when there is no row or it is unlocked (system intent)", () => {
    expect(planDailyWrite(null, ok, { force: false, isToday: true })).toEqual({ generate: true, intent: "system", reason: null });
    expect(planDailyWrite(row(), ok, { force: false, isToday: true })).toEqual({ generate: true, intent: "system", reason: null });
  });
  it("keeps an existing row for a non-today date unless forced", () => {
    expect(planDailyWrite(row(), ok, { force: false, isToday: false }).generate).toBe(false);
    expect(planDailyWrite(row(), ok, { force: true, isToday: false }).generate).toBe(true);
  });
  it("skips generation for a locked row that still satisfies the day's constraints", () => {
    expect(planDailyWrite(pushed, ok, { force: false, isToday: true })).toEqual({ generate: false, intent: "system", reason: null });
    expect(planDailyWrite({ ...pushed, intensity: "easy" }, low, { force: false, isToday: true }).generate).toBe(false);
  });
  it("generates with safety intent when a locked row violates the constraints", () => {
    expect(planDailyWrite(pushed, low, { force: false, isToday: true })).toEqual({ generate: true, intent: "safety", reason: "hard intensity is not allowed" });
  });
  it("force on a locked row is an athlete action", () => {
    expect(planDailyWrite(pushed, ok, { force: true, isToday: true })).toEqual({ generate: true, intent: "athlete", reason: null });
  });
});
```
Run `pnpm vitest run agents/prescriptions` → FAIL (modules missing).

- [ ] **Step 2: Implement `constraints.ts`**

```ts
// apps/backend/agents/prescriptions/constraints.ts
// Pure: the hard constraints a day's prescription must respect. Phase 3a fills them from readiness only;
// Phase 3b merges notebook effects into the same shape.
export type Level = "moderate" | "hard";
export type Readiness = "high" | "moderate" | "low" | "rest";

export interface DayConstraints {
  restOnly: boolean;
  maxDurationMin: number | null;
  noIntensity: Level[];
  sportRestrictions: Record<string, Level[]>;
  avoidSports: string[];
  reasons: string[];
}

export function constraintsFromReadiness(readiness: Readiness): DayConstraints {
  const base: DayConstraints = { restOnly: false, maxDurationMin: null, noIntensity: [], sportRestrictions: {}, avoidSports: [], reasons: [] };
  if (readiness === "rest") return { ...base, restOnly: true, reasons: ["readiness is rest"] };
  if (readiness === "low") return { ...base, noIntensity: ["hard"], reasons: ["readiness is low"] };
  return base;
}

export function violations(rx: { sport: string | null; durationMin: number | null; intensity: string | null }, c: DayConstraints): string[] {
  const out: string[] = [];
  if (c.restOnly && rx.intensity !== null && rx.intensity !== "rest") out.push("a rest day is required");
  if (c.maxDurationMin !== null && rx.durationMin !== null && rx.durationMin > c.maxDurationMin) out.push(`${rx.durationMin} min exceeds the ${c.maxDurationMin} min cap`);
  if (rx.intensity && (c.noIntensity as string[]).includes(rx.intensity)) out.push(`${rx.intensity} intensity is not allowed`);
  if (rx.sport && rx.intensity && (c.sportRestrictions[rx.sport] as string[] | undefined)?.includes(rx.intensity)) out.push(`${rx.intensity} ${rx.sport} is not allowed`);
  if (rx.sport && rx.intensity !== "rest" && c.avoidSports.includes(rx.sport)) out.push(`${rx.sport} should be avoided`);
  return out;
}
```

- [ ] **Step 3: Implement `decide.ts`**

```ts
// apps/backend/agents/prescriptions/decide.ts
// Pure: the single lock rule. A row is locked once pushed to the provider (committed_at) or confirmed in chat (athlete_confirmed_at).
// Locked rows change only by an explicit athlete action or a safety trigger, never by the cron or a replan.
import { violations, type DayConstraints } from "./constraints.js";

export interface ExistingRx {
  committedAt: string | null;
  athleteConfirmedAt: string | null;
  providerEventId: string | null;
  sport: string | null;
  durationMin: number | null;
  intensity: string | null;
}

export type Intent = "system" | "athlete" | "safety";
export type Source = "daily" | "force" | "run" | "replan" | "regenerate" | "push";
export interface WriteInput {
  intent: Intent;
  source: Source;
  /** The athlete explicitly confirmed this exact prescription in chat. */
  confirmed?: boolean;
  adaptedReason?: string | null;
}

export type Decision =
  | { action: "insert"; confirmedAt: "set" | "none"; adaptedReason: string | null }
  | { action: "update"; confirmedAt: "set" | "clear" | "keep"; syncPending: boolean; adaptedReason: string | null }
  | { action: "skip"; reason: "locked" };

export const isLocked = (r: Pick<ExistingRx, "committedAt" | "athleteConfirmedAt"> | null): boolean => !!r && (!!r.committedAt || !!r.athleteConfirmedAt);

export function decideWrite(existing: ExistingRx | null, input: WriteInput): Decision {
  const adaptedReason = input.adaptedReason ?? null;
  if (!existing) return { action: "insert", confirmedAt: input.confirmed ? "set" : "none", adaptedReason };
  if (!isLocked(existing)) return { action: "update", confirmedAt: input.confirmed ? "set" : "keep", syncPending: false, adaptedReason };
  if (input.intent === "system") return { action: "skip", reason: "locked" };
  return {
    action: "update",
    confirmedAt: input.confirmed ? "set" : "clear",
    syncPending: existing.providerEventId !== null,
    adaptedReason: input.intent === "safety" ? adaptedReason : null,
  };
}

/** Should the daily step even call the coach, and with which intent? Locked + compliant + not forced => no LLM call. */
export function planDailyWrite(
  existing: ExistingRx | null,
  c: DayConstraints,
  opts: { force: boolean; isToday: boolean },
): { generate: boolean; intent: Intent; reason: string | null } {
  if (!existing) return { generate: true, intent: "system", reason: null };
  if (opts.force) return { generate: true, intent: isLocked(existing) ? "athlete" : "system", reason: null };
  if (!isLocked(existing)) return { generate: opts.isToday, intent: "system", reason: null };
  const v = violations(existing, c);
  if (v.length) return { generate: true, intent: "safety", reason: v.join("; ") };
  return { generate: false, intent: "system", reason: null };
}
```
Check against the tests: `planDailyWrite(row(), ok, {force:true,isToday:false})` → generate true ✓; unlocked row + non-today + not forced → generate false ✓.

- [ ] **Step 4: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green.

```bash
git add apps/backend/agents/prescriptions
git commit -m "feat(prescriptions): single lock rule, day constraints and daily write planning (pure)"
```

---

### Task 3: `structured()` check hook and typed error

**Files:**
- Create: `apps/backend/agents/llm/structuredLoop.ts`, `apps/backend/agents/llm/structuredLoop.test.ts`
- Modify: `apps/backend/agents/llm/adapter.ts`

**Interfaces:**
- Produces: `class StructuredValidationError extends Error { violation: string }`; `structuredLoop<T>(messages: Message[], schema: z.ZodType<T>, chatFn: (history: Message[]) => Promise<string>, opts: { maxRetries: number; check?: (parsed: T) => string | null }): Promise<T>`; `structured<T>(messages, schema, options = {}, check?: (parsed: T) => string | null)` (4th argument added; existing callers unchanged).

- [ ] **Step 1: Failing tests** — `agents/llm/structuredLoop.test.ts`:

```ts
import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { StructuredValidationError, structuredLoop } from "./structuredLoop.js";
import type { Message } from "./types.js";

const schema = z.object({ n: z.number() });
const msgs: Message[] = [{ role: "system", content: "sys" }, { role: "user", content: "go" }];
const replies = (...r: string[]) => {
  const fn = vi.fn();
  r.forEach((x) => fn.mockResolvedValueOnce(x));
  return fn;
};

describe("structuredLoop", () => {
  it("returns the parsed value on the first valid reply", async () => {
    expect(await structuredLoop(msgs, schema, replies('{"n":1}'), { maxRetries: 3 })).toEqual({ n: 1 });
  });
  it("retries on invalid JSON and feeds the error back", async () => {
    const chatFn = replies("nope", '{"n":2}');
    expect(await structuredLoop(msgs, schema, chatFn, { maxRetries: 3 })).toEqual({ n: 2 });
    const second = chatFn.mock.calls[1][0] as Message[];
    expect(String(second[second.length - 1].content)).toContain("failed validation");
  });
  it("retries when the check reports a violation and feeds it back", async () => {
    const chatFn = replies('{"n":99}', '{"n":5}');
    const out = await structuredLoop(msgs, schema, chatFn, { maxRetries: 3, check: (p) => (p.n > 10 ? "n must be <= 10" : null) });
    expect(out).toEqual({ n: 5 });
    const second = chatFn.mock.calls[1][0] as Message[];
    expect(String(second[second.length - 1].content)).toContain("n must be <= 10");
  });
  it("throws StructuredValidationError when the check never passes", async () => {
    const chatFn = replies('{"n":99}', '{"n":98}', '{"n":97}');
    await expect(structuredLoop(msgs, schema, chatFn, { maxRetries: 3, check: () => "always wrong" })).rejects.toMatchObject({ name: "StructuredValidationError", violation: "always wrong" });
    expect(chatFn).toHaveBeenCalledTimes(3);
  });
  it("throws a plain error (not a validation error) when parsing never succeeds", async () => {
    const err = await structuredLoop(msgs, schema, replies("a", "b", "c"), { maxRetries: 3 }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(StructuredValidationError);
    expect(String(err.message)).toContain("Structured output failed after 3 attempts");
  });
  it("appends the JSON-only instruction to the first system message", async () => {
    const chatFn = replies('{"n":1}');
    await structuredLoop(msgs, schema, chatFn, { maxRetries: 3 });
    expect(String((chatFn.mock.calls[0][0] as Message[])[0].content)).toContain("single valid JSON object");
  });
});
```

- [ ] **Step 2: Implement `structuredLoop.ts`** (mirrors the current body of `structured()`, adding the check)

```ts
// apps/backend/agents/llm/structuredLoop.ts
// The retry loop behind structured(): parse + zod validation + an optional semantic check, with the failure fed back to the model.
import type { z } from "zod";
import type { Message } from "./types.js";

export class StructuredValidationError extends Error {
  constructor(public readonly violation: string) {
    super(`Structured output violated a constraint after retries: ${violation}`);
    this.name = "StructuredValidationError";
  }
}

const JSON_INSTRUCTION =
  "\n\nIMPORTANT: Respond with a single valid JSON object only. No markdown fences, no explanations, no text outside the JSON.";

export async function structuredLoop<T>(
  messages: Message[],
  schema: z.ZodType<T>,
  chatFn: (history: Message[]) => Promise<string>,
  opts: { maxRetries: number; check?: (parsed: T) => string | null },
): Promise<T> {
  const history: Message[] = messages.map((m, i) => (i === 0 && m.role === "system" ? { ...m, content: (m.content as string) + JSON_INSTRUCTION } : m));
  let lastViolation: string | null = null;

  for (let attempt = 1; attempt <= opts.maxRetries; attempt++) {
    const raw = await chatFn(history);
    try {
      const parsed = schema.parse(JSON.parse(raw.trim()));
      const violation = opts.check?.(parsed) ?? null;
      if (violation) {
        lastViolation = violation;
        if (attempt === opts.maxRetries) throw new StructuredValidationError(violation);
        history.push(
          { role: "assistant", content: raw },
          { role: "user", content: `Your response violates a hard constraint: ${violation}. Fix it and respond again with only the corrected JSON object.` },
        );
        continue;
      }
      return parsed;
    } catch (err) {
      if (err instanceof StructuredValidationError) throw err;
      lastViolation = null;
      if (attempt === opts.maxRetries) {
        throw new Error(`Structured output failed after ${opts.maxRetries} attempts. Last error: ${String(err)}\nLast response: ${raw}`);
      }
      history.push(
        { role: "assistant", content: raw },
        { role: "user", content: `Your response failed validation: ${String(err)}. Fix the JSON and respond again with only the corrected JSON object.` },
      );
    }
  }
  throw new Error("Unreachable");
}
```
(`lastViolation` is only informational; remove the variable if the linter flags it as unused.)

- [ ] **Step 3: Wire `adapter.ts`** — read `structured()` (≈ lines 72-112). Replace its body so it delegates, keeping the exact current temperature behaviour (`{ ...options, temperature: 0.1 }`) and `MAX_RETRIES`:

```ts
export async function structured<T>(
  messages: Message[],
  schema: z.ZodType<T>,
  options: StructuredOptions = {},
  check?: (parsed: T) => string | null,
): Promise<T> {
  return structuredLoop(messages, schema, (history) => chat(history, { ...options, temperature: 0.1 }), { maxRetries: MAX_RETRIES, check });
}
```
and `import { structuredLoop } from "./structuredLoop.js";` (and re-export the error: `export { StructuredValidationError } from "./structuredLoop.js";`). Remove the now-unused local JSON instruction constant if any.

- [ ] **Step 4: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green (existing callers of `structured` still compile).

```bash
git add apps/backend/agents/llm
git commit -m "feat(llm): structured() check hook and typed StructuredValidationError"
```

---

### Task 4: Validator, safe fallback and coach integration

**Files:**
- Create: `apps/backend/agents/prescriptions/validate.ts`, `validate.test.ts`, `fallback.ts`, `fallback.test.ts`
- Modify: `apps/backend/agents/coach/agent.ts`

**Interfaces:**
- Consumes: `DayConstraints`, `violations` (Task 2); `structured`, `StructuredValidationError` (Task 3); `CoachOutput` (`agents/coach/schema.ts`).
- Produces: `validatePrescription(out: Pick<CoachOutput, "sport" | "durationMin" | "intensity">, c: DayConstraints): string | null`; `safeFallbackPrescription(c: DayConstraints, sport?: string | null): CoachOutput`; `runCoachAgent` accepts an optional `constraints?: DayConstraints`: when given, the output is validated inside the retry loop and, on `StructuredValidationError`, the safe fallback is returned (logged, never silent).

- [ ] **Step 1: Failing tests**

`validate.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { constraintsFromReadiness } from "./constraints.js";
import { validatePrescription } from "./validate.js";

describe("validatePrescription", () => {
  it("returns null when compliant and a joined message when not", () => {
    expect(validatePrescription({ sport: "bike", durationMin: 60, intensity: "easy" }, constraintsFromReadiness("high"))).toBeNull();
    expect(validatePrescription({ sport: "bike", durationMin: 60, intensity: "hard" }, constraintsFromReadiness("low"))).toBe("hard intensity is not allowed");
    expect(validatePrescription({ sport: "bike", durationMin: 60, intensity: "easy" }, { ...constraintsFromReadiness("rest"), maxDurationMin: 30 })).toBe("a rest day is required; 60 min exceeds the 30 min cap");
  });
});
```

`fallback.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { CoachOutputSchema } from "../coach/schema.js";
import { constraintsFromReadiness } from "./constraints.js";
import { safeFallbackPrescription } from "./fallback.js";
import { validatePrescription } from "./validate.js";

describe("safeFallbackPrescription", () => {
  it("is a rest day when only rest is allowed", () => {
    const out = safeFallbackPrescription(constraintsFromReadiness("rest"));
    expect(out).toMatchObject({ intensity: "rest", sessionType: "rest", durationMin: 0 });
    expect(CoachOutputSchema.safeParse(out).success).toBe(true);
  });
  it("is a short easy session otherwise, within every cap and never hard", () => {
    const c = { ...constraintsFromReadiness("low"), maxDurationMin: 30 };
    const out = safeFallbackPrescription(c, "run");
    expect(out).toMatchObject({ sport: "run", intensity: "easy", durationMin: 30 });
    expect(validatePrescription(out, c)).toBeNull();
    expect(CoachOutputSchema.safeParse(out).success).toBe(true);
  });
  it("picks an allowed sport when the preferred one is avoided, and rests when none is", () => {
    const c = { ...constraintsFromReadiness("high"), avoidSports: ["run"] };
    expect(safeFallbackPrescription(c, "run").sport).not.toBe("run");
    const all = { ...constraintsFromReadiness("high"), avoidSports: ["bike", "run", "swim"] };
    expect(safeFallbackPrescription(all, "run")).toMatchObject({ intensity: "rest" });
  });
  it("always passes its own validator and says it is an automatic fallback", () => {
    for (const r of ["high", "moderate", "low", "rest"] as const) {
      const c = constraintsFromReadiness(r);
      const out = safeFallbackPrescription(c);
      expect(validatePrescription(out, c)).toBeNull();
      expect(out.rationale).toContain("automatic");
    }
  });
});
```

- [ ] **Step 2: Implement `validate.ts`**

```ts
// apps/backend/agents/prescriptions/validate.ts
import type { CoachOutput } from "../coach/schema.js";
import { violations, type DayConstraints } from "./constraints.js";

/** Hard constraints only (spacing / hard-session counts stay prompt-level). Returns a message for the model, or null. */
export function validatePrescription(out: Pick<CoachOutput, "sport" | "durationMin" | "intensity">, c: DayConstraints): string | null {
  const v = violations(out, c);
  return v.length ? v.join("; ") : null;
}
```

- [ ] **Step 3: Implement `fallback.ts`**

```ts
// apps/backend/agents/prescriptions/fallback.ts
// Deterministic safe prescription used when the model cannot produce a compliant one after its retries.
import type { CoachOutput } from "../coach/schema.js";
import type { DayConstraints } from "./constraints.js";

const SPORTS = ["bike", "run", "swim"] as const;
const DEFAULT_MINUTES = 45;

const structureFor = (sport: string, n: number): string =>
  sport === "bike" ? `- ${n}m 60%` : sport === "run" ? `- ${n}m 70% Pace` : `- ${n}m Z2`;

function rest(reason: string): CoachOutput {
  return {
    sport: "rest", durationMin: 0, intensity: "rest", sessionType: "rest", workoutStructure: "",
    rationale: `Rest day (automatic safe fallback: ${reason}).`, adjustmentsFromPlan: [], periodizationPhase: "n/a", phases: [], energySystem: "recovery",
  };
}

export function safeFallbackPrescription(c: DayConstraints, sport: string | null = null): CoachOutput {
  if (c.restOnly) return rest(c.reasons.join("; ") || "rest required");
  const allowed = SPORTS.filter((s) => !c.avoidSports.includes(s));
  const chosen = sport && allowed.includes(sport as (typeof SPORTS)[number]) ? sport : allowed[0];
  if (!chosen) return rest("no allowed sport");
  const minutes = Math.min(c.maxDurationMin ?? DEFAULT_MINUTES, DEFAULT_MINUTES);
  if (minutes <= 0) return rest("no allowed duration");
  return {
    sport: chosen, durationMin: minutes, intensity: "easy", sessionType: "recovery", workoutStructure: structureFor(chosen, minutes),
    rationale: `Easy ${minutes}-minute session (automatic safe fallback: ${c.reasons.join("; ") || "the planner could not produce a compliant workout"}).`,
    adjustmentsFromPlan: [], periodizationPhase: "n/a",
    phases: [{ label: "Main Set", durationMin: minutes, intensityPct: 62 }], energySystem: "recovery",
  };
}
```
If `CoachOutputSchema` requires fields not listed here (read `agents/coach/schema.ts` in full), add them with neutral values so the `safeParse` assertions pass.

- [ ] **Step 4: Integrate into `runCoachAgent`** — read `agents/coach/agent.ts` (the `structured(...)` call is at ≈ line 60 with options `{ temperature: 1, label: "coach" }`). Add `constraints?: DayConstraints` to the params. Replace the call so that, when `constraints` is provided, it passes `check` and handles exhaustion:

```ts
  const check = params.constraints ? (o: CoachOutput) => validatePrescription(o, params.constraints!) : undefined;
  try {
    return await structured(messages, CoachOutputSchema, { temperature: 1, label: "coach" }, check);
  } catch (err) {
    if (err instanceof StructuredValidationError && params.constraints) {
      console.warn(`[coach] no compliant prescription after retries (${err.violation}) — using the safe fallback`);
      return safeFallbackPrescription(params.constraints, params.profile.disciplines?.[0] ?? null);
    }
    throw err;
  }
```
with the imports `StructuredValidationError` from `../llm/adapter.js`, `validatePrescription` from `../prescriptions/validate.js`, `safeFallbackPrescription` from `../prescriptions/fallback.js`, `type DayConstraints` from `../prescriptions/constraints.js`. Keep the existing return shape of `runCoachAgent` (a `CoachOutput`); if the function currently post-processes the output after `structured`, apply the same post-processing to the fallback.

- [ ] **Step 5: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green.

```bash
git add apps/backend/agents
git commit -m "feat(prescriptions): validator, safe fallback and coach integration"
```

---

### Task 5: `savePrescription`, `reconcileCommitted` and DB glue

**Files:**
- Create: `apps/backend/agents/prescriptions/save.ts`, `save.test.ts`, `reconcile.ts`, `reconcile.test.ts`, `prescriptionDeps.ts`

**Interfaces:**
- Consumes: `decideWrite`, `ExistingRx`, `WriteInput` (Task 2); `commitPrescription`, `CommitRow`, `CommitDeps` (`data/intervals/commit.ts`); `intervalsCommitDeps` (`data/intervals/commitDeps.ts`); `deleteWorkoutEvent`, `IntervalsApiError` (`data/intervals/client.ts`).
- Produces:
  - `interface PrescriptionContent { sport: string; durationMin: number; intensity: string; sessionType?: string | null; energySystem?: string | null; structure: string; rationale: string; agentOutput: unknown; modelUsed?: string | null }`
  - `interface PrescriptionDeps { loadRow(athleteId: string, date: string): Promise<ExistingRx | null>; insertRow(athleteId: string, date: string, c: PrescriptionContent, extra: { source: Source; confirmedAt: string | null; adaptedReason: string | null }): Promise<void>; updateRow(athleteId: string, date: string, c: PrescriptionContent, patch: { source: Source; confirmedAt: string | null | undefined; adaptedReason: string | null; syncPending: boolean }): Promise<void>; now(): Date }`
  - `savePrescription(deps, athleteId, date, content, input: WriteInput): Promise<{ result: "inserted" | "updated" | "skipped"; syncPending: boolean }>`
  - `interface PendingRow { athleteId: string; workoutDate: string; sport: string; intensity: string; durationMin: number; structure: string; providerEventId: string | null; committedAt: string | null }`
  - `interface ReconcileDeps { listPending(athleteId: string, date?: string): Promise<PendingRow[]>; commit(row: PendingRow): Promise<void>; deleteEvent(eventId: string): Promise<void>; clearCommit(athleteId: string, date: string): Promise<void> }`
  - `reconcileCommitted(deps: ReconcileDeps, athleteId: string, opts?: { date?: string }): Promise<{ pushed: number; deleted: number; failed: number }>`
  - glue: `prescriptionDeps(): PrescriptionDeps`, `reconcileDeps(): ReconcileDeps`.

- [ ] **Step 1: Failing tests**

`save.test.ts` (one test per call-site semantics, using an in-memory fake):

```ts
import { describe, it, expect } from "vitest";
import type { ExistingRx } from "./decide.js";
import { savePrescription, type PrescriptionContent, type PrescriptionDeps } from "./save.js";

const content: PrescriptionContent = { sport: "run", durationMin: 40, intensity: "easy", structure: "- 40m 70% Pace", rationale: "r", agentOutput: {} };
const NOW = new Date("2026-12-01T09:00:00.000Z");

function fake(existing: ExistingRx | null) {
  const calls: { kind: string; args: unknown[] }[] = [];
  const deps: PrescriptionDeps = {
    loadRow: async () => existing,
    insertRow: async (...args) => void calls.push({ kind: "insert", args }),
    updateRow: async (...args) => void calls.push({ kind: "update", args }),
    now: () => NOW,
  };
  return { deps, calls };
}
const row = (o: Partial<ExistingRx> = {}): ExistingRx => ({ committedAt: null, athleteConfirmedAt: null, providerEventId: null, sport: "bike", durationMin: 60, intensity: "hard", ...o });
const pushed = row({ committedAt: "2026-12-01T07:00:00Z", providerEventId: "e1" });

describe("savePrescription", () => {
  it("cron (system) inserts when there is no row", async () => {
    const { deps, calls } = fake(null);
    expect(await savePrescription(deps, "a", "2026-12-01", content, { intent: "system", source: "daily" })).toEqual({ result: "inserted", syncPending: false });
    expect(calls).toEqual([{ kind: "insert", args: ["a", "2026-12-01", content, { source: "daily", confirmedAt: null, adaptedReason: null }] }]);
  });
  it("cron (system) updates an unlocked row in place, keeping the confirmation", async () => {
    const { deps, calls } = fake(row());
    expect((await savePrescription(deps, "a", "2026-12-01", content, { intent: "system", source: "daily" })).result).toBe("updated");
    expect(calls[0]).toMatchObject({ kind: "update" });
    expect((calls[0].args[3] as { confirmedAt: unknown }).confirmedAt).toBeUndefined();
  });
  it("cron and replan never touch a pushed row", async () => {
    for (const source of ["daily", "replan"] as const) {
      const { deps, calls } = fake(pushed);
      expect(await savePrescription(deps, "a", "2026-12-01", content, { intent: "system", source })).toEqual({ result: "skipped", syncPending: false });
      expect(calls).toEqual([]);
    }
  });
  it("force/run (athlete) update a pushed row, clear the confirmation and flag the Intervals event for sync", async () => {
    const { deps, calls } = fake(pushed);
    expect(await savePrescription(deps, "a", "2026-12-01", content, { intent: "athlete", source: "force" })).toEqual({ result: "updated", syncPending: true });
    expect(calls[0].args[3]).toEqual({ source: "force", confirmedAt: null, adaptedReason: null, syncPending: true });
  });
  it("regenerate after confirm stamps athlete_confirmed_at with the injected clock", async () => {
    const { deps, calls } = fake(pushed);
    await savePrescription(deps, "a", "2026-12-01", content, { intent: "athlete", source: "regenerate", confirmed: true });
    expect((calls[0].args[3] as { confirmedAt: unknown }).confirmedAt).toBe(NOW.toISOString());
    const ins = fake(null);
    await savePrescription(ins.deps, "a", "2026-12-01", content, { intent: "athlete", source: "regenerate", confirmed: true });
    expect((ins.calls[0].args[3] as { confirmedAt: unknown }).confirmedAt).toBe(NOW.toISOString());
  });
  it("a safety write replaces a confirmed row and records why", async () => {
    const { deps, calls } = fake(row({ athleteConfirmedAt: "2026-12-01T08:00:00Z" }));
    await savePrescription(deps, "a", "2026-12-01", content, { intent: "safety", source: "daily", adaptedReason: "readiness is low" });
    expect(calls[0].args[3]).toEqual({ source: "daily", confirmedAt: null, adaptedReason: "readiness is low", syncPending: false });
  });
});
```

`reconcile.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { reconcileCommitted, type PendingRow, type ReconcileDeps } from "./reconcile.js";

const pending = (o: Partial<PendingRow> = {}): PendingRow => ({
  athleteId: "a", workoutDate: "2026-12-01", sport: "bike", intensity: "easy", durationMin: 60, structure: "- 60m 60%", providerEventId: "e1", committedAt: "2026-12-01T07:00:00Z", ...o,
});
function deps(rows: PendingRow[], over: Partial<ReconcileDeps> = {}) {
  const log: string[] = [];
  const d: ReconcileDeps = {
    listPending: async () => rows,
    commit: async (r) => void log.push(`commit ${r.workoutDate}`),
    deleteEvent: async (id) => void log.push(`delete ${id}`),
    clearCommit: async (_a, date) => void log.push(`clear ${date}`),
    ...over,
  };
  return { d, log };
}

describe("reconcileCommitted", () => {
  it("re-pushes a changed prescription", async () => {
    const { d, log } = deps([pending()]);
    expect(await reconcileCommitted(d, "a")).toEqual({ pushed: 1, deleted: 0, failed: 0 });
    expect(log).toEqual(["commit 2026-12-01"]);
  });
  it("deletes the Intervals event and clears the commit when the new prescription is rest", async () => {
    const { d, log } = deps([pending({ intensity: "rest" })]);
    expect(await reconcileCommitted(d, "a")).toEqual({ pushed: 0, deleted: 1, failed: 0 });
    expect(log).toEqual(["delete e1", "clear 2026-12-01"]);
  });
  it("counts a failure and still processes the other rows", async () => {
    const { d, log } = deps([pending({ workoutDate: "2026-12-01" }), pending({ workoutDate: "2026-12-02" })], {
      commit: async (r) => {
        if (r.workoutDate === "2026-12-01") throw new Error("boom");
        log.push(`commit ${r.workoutDate}`);
      },
    });
    expect(await reconcileCommitted(d, "a")).toEqual({ pushed: 1, deleted: 0, failed: 1 });
  });
  it("passes the optional date filter through", async () => {
    let seen: string | undefined = "unset";
    const { d } = deps([], { listPending: async (_a, date) => ((seen = date), []) });
    await reconcileCommitted(d, "a", { date: "2026-12-03" });
    expect(seen).toBe("2026-12-03");
  });
});
```
Run `pnpm vitest run agents/prescriptions` → FAIL for the new modules.

- [ ] **Step 2: Implement `save.ts`**

```ts
// apps/backend/agents/prescriptions/save.ts
// The single write path for prescribed_workouts content. Deps-injected so every call-site rule is unit-tested without a database.
import { decideWrite, type ExistingRx, type Source, type WriteInput } from "./decide.js";

export interface PrescriptionContent {
  sport: string;
  durationMin: number;
  intensity: string;
  sessionType?: string | null;
  energySystem?: string | null;
  structure: string;
  rationale: string;
  agentOutput: unknown;
  modelUsed?: string | null;
}

export interface PrescriptionDeps {
  loadRow(athleteId: string, date: string): Promise<ExistingRx | null>;
  insertRow(athleteId: string, date: string, c: PrescriptionContent, extra: { source: Source; confirmedAt: string | null; adaptedReason: string | null }): Promise<void>;
  /** confirmedAt: ISO = set, null = clear, undefined = leave as is. */
  updateRow(athleteId: string, date: string, c: PrescriptionContent, patch: { source: Source; confirmedAt: string | null | undefined; adaptedReason: string | null; syncPending: boolean }): Promise<void>;
  now(): Date;
}

export async function savePrescription(
  deps: PrescriptionDeps,
  athleteId: string,
  date: string,
  content: PrescriptionContent,
  input: WriteInput,
): Promise<{ result: "inserted" | "updated" | "skipped"; syncPending: boolean }> {
  // Always decide against the CURRENT row, never a snapshot taken before a long LLM call.
  const existing = await deps.loadRow(athleteId, date);
  const decision = decideWrite(existing, input);
  const stamp = deps.now().toISOString();

  if (decision.action === "skip") return { result: "skipped", syncPending: false };
  if (decision.action === "insert") {
    await deps.insertRow(athleteId, date, content, {
      source: input.source,
      confirmedAt: decision.confirmedAt === "set" ? stamp : null,
      adaptedReason: decision.adaptedReason,
    });
    return { result: "inserted", syncPending: false };
  }
  await deps.updateRow(athleteId, date, content, {
    source: input.source,
    confirmedAt: decision.confirmedAt === "set" ? stamp : decision.confirmedAt === "clear" ? null : undefined,
    adaptedReason: decision.adaptedReason,
    syncPending: decision.syncPending,
  });
  return { result: "updated", syncPending: decision.syncPending };
}
```

- [ ] **Step 3: Implement `reconcile.ts`**

```ts
// apps/backend/agents/prescriptions/reconcile.ts
// Push DB-first prescription changes to the provider calendar. Safe to run repeatedly; one failing row never blocks the rest.
export interface PendingRow {
  athleteId: string;
  workoutDate: string;
  sport: string;
  intensity: string;
  durationMin: number;
  structure: string;
  providerEventId: string | null;
  committedAt: string | null;
}

export interface ReconcileDeps {
  listPending(athleteId: string, date?: string): Promise<PendingRow[]>;
  commit(row: PendingRow): Promise<void>;
  deleteEvent(eventId: string): Promise<void>;
  clearCommit(athleteId: string, date: string): Promise<void>;
}

export async function reconcileCommitted(
  deps: ReconcileDeps,
  athleteId: string,
  opts: { date?: string } = {},
): Promise<{ pushed: number; deleted: number; failed: number }> {
  const out = { pushed: 0, deleted: 0, failed: 0 };
  for (const row of await deps.listPending(athleteId, opts.date)) {
    try {
      if (row.intensity === "rest") {
        if (row.providerEventId) await deps.deleteEvent(row.providerEventId);
        await deps.clearCommit(row.athleteId, row.workoutDate);
        out.deleted++;
      } else {
        await deps.commit(row);
        out.pushed++;
      }
    } catch {
      out.failed++; // stays provider_sync_pending; the next cron run retries
    }
  }
  return out;
}
```

- [ ] **Step 4: Glue `prescriptionDeps.ts`** — DB + Intervals (no unit tests; verify by `tsc` and reading):

```ts
// apps/backend/agents/prescriptions/prescriptionDeps.ts
// DB and Intervals.icu implementations of the prescription deps. The ONLY place that writes prescribed_workouts content.
import { db } from "../../db/client.js";
import { commitPrescription } from "../../data/intervals/commit.js";
import { intervalsCommitDeps } from "../../data/intervals/commitDeps.js";
import { IntervalsApiError, deleteWorkoutEvent } from "../../data/intervals/client.js";
import type { ExistingRx } from "./decide.js";
import type { PendingRow, ReconcileDeps } from "./reconcile.js";
import type { PrescriptionContent, PrescriptionDeps } from "./save.js";

const contentColumns = (c: PrescriptionContent) => ({
  sport: c.sport,
  duration_min: c.durationMin,
  intensity: c.intensity,
  session_type: c.sessionType ?? null,
  energy_system: c.energySystem ?? null,
  structure: c.structure,
  rationale: c.rationale,
  agent_output: c.agentOutput,
  ...(c.modelUsed !== undefined ? { model_used: c.modelUsed } : {}),
});

export function prescriptionDeps(): PrescriptionDeps {
  return {
    async loadRow(athleteId, date): Promise<ExistingRx | null> {
      const { data, error } = await db.from("prescribed_workouts").select("committed_at, athlete_confirmed_at, provider_event_id, sport, duration_min, intensity").eq("athlete_id", athleteId).eq("workout_date", date).maybeSingle();
      if (error) throw new Error(`prescription load: ${error.message}`);
      if (!data) return null;
      return {
        committedAt: (data.committed_at as string | null) ?? null,
        athleteConfirmedAt: (data.athlete_confirmed_at as string | null) ?? null,
        providerEventId: (data.provider_event_id as string | null) ?? null,
        sport: (data.sport as string | null) ?? null,
        durationMin: (data.duration_min as number | null) ?? null,
        intensity: (data.intensity as string | null) ?? null,
      };
    },
    async insertRow(athleteId, date, c, extra) {
      const { error } = await db.from("prescribed_workouts").insert({
        athlete_id: athleteId, workout_date: date, ...contentColumns(c), source: extra.source, athlete_confirmed_at: extra.confirmedAt, adapted_reason: extra.adaptedReason,
      });
      if (error) throw new Error(`prescription insert: ${error.message}`);
    },
    async updateRow(athleteId, date, c, patch) {
      const { error } = await db
        .from("prescribed_workouts")
        .update({
          ...contentColumns(c), source: patch.source, adapted_reason: patch.adaptedReason,
          ...(patch.confirmedAt !== undefined ? { athlete_confirmed_at: patch.confirmedAt } : {}),
          ...(patch.syncPending ? { provider_sync_pending: true } : {}),
        })
        .eq("athlete_id", athleteId)
        .eq("workout_date", date);
      if (error) throw new Error(`prescription update: ${error.message}`);
    },
    now: () => new Date(),
  };
}

export function reconcileDeps(): ReconcileDeps {
  const commitDeps = intervalsCommitDeps();
  return {
    async listPending(athleteId, date) {
      let q = db.from("prescribed_workouts").select("athlete_id, workout_date, sport, intensity, duration_min, structure, provider_event_id, committed_at").eq("athlete_id", athleteId).eq("provider_sync_pending", true);
      if (date) q = q.eq("workout_date", date);
      const { data, error } = await q;
      if (error) throw new Error(`reconcile list: ${error.message}`);
      return (data ?? []).map((r) => ({
        athleteId: r.athlete_id as string, workoutDate: r.workout_date as string, sport: (r.sport as string | null) ?? "", intensity: (r.intensity as string | null) ?? "easy",
        durationMin: (r.duration_min as number | null) ?? 0, structure: typeof r.structure === "string" ? r.structure : "", providerEventId: (r.provider_event_id as string | null) ?? null,
        committedAt: (r.committed_at as string | null) ?? null,
      }));
    },
    async commit(row: PendingRow) {
      await commitPrescription(commitDeps, { athleteId: row.athleteId, workoutDate: row.workoutDate, sport: row.sport, intensity: row.intensity, durationMin: row.durationMin, structure: row.structure, providerEventId: row.providerEventId, committedAt: row.committedAt }, new Date());
    },
    async deleteEvent(eventId) {
      try {
        await deleteWorkoutEvent(eventId);
      } catch (e) {
        if (!(e instanceof IntervalsApiError && e.status === 404)) throw e; // already gone is fine
      }
    },
    async clearCommit(athleteId, date) {
      const { error } = await db.from("prescribed_workouts").update({ provider_event_id: null, committed_at: null, provider_sync_pending: false }).eq("athlete_id", athleteId).eq("workout_date", date);
      if (error) throw new Error(`reconcile clear: ${error.message}`);
    },
  };
}
```
Check the real signatures first: open `data/intervals/commit.ts` (`CommitRow`, `commitPrescription`), `data/intervals/commitDeps.ts` (`intervalsCommitDeps`), and `data/intervals/client.ts` (`deleteWorkoutEvent(eventId: string)`, `IntervalsApiError.status`) and adapt names/imports if they differ; list every adaptation in your report. `commitPrescription` resets `provider_sync_pending` through `saveCommit`.

- [ ] **Step 5: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green.

```bash
git add apps/backend/agents/prescriptions
git commit -m "feat(prescriptions): savePrescription single write path, reconcileCommitted and DB/Intervals glue"
```

---

### Task 6: Wire the daily step, `/analysis/run` and the cron

**Files:**
- Modify: `apps/backend/agents/daily.ts`, `apps/backend/api/routes/analysis.ts`, `apps/backend/agents/dailyCycle.ts`

**Interfaces:**
- Consumes: `savePrescription`, `prescriptionDeps`, `reconcileDeps`, `reconcileCommitted`, `planDailyWrite`, `constraintsFromReadiness`.
- Behaviour after this task: the morning cron can no longer overwrite a pushed or chat-confirmed workout; `force` and `/analysis/run` no longer delete the row; a locked workout that violates today's readiness is replaced as a *safety* change and re-pushed; a locked, compliant workout skips the coach LLM call.

- [ ] **Step 1: `runDailyAnalysis` (`agents/daily.ts`)** — read the whole function first. Make exactly these changes:
  1. **Remove** the `force` block's deletion of `prescribed_workouts` (keep deleting the `daily_analyses` row so the analysis regenerates). Never delete prescription rows.
  2. After the recovery analysis exists (so `recovery.readiness` is known) and **before** the Coach Agent block, compute:

```ts
  const constraints = constraintsFromReadiness(recovery.readiness);
  const isToday = today === todayFor(profile.timezone ?? "UTC", now);
  const rxDeps = prescriptionDeps();
  const current = await rxDeps.loadRow(athleteId, today); // fresh read; not the pre-LLM snapshot
  const plan = planDailyWrite(current, constraints, { force, isToday });
```
  3. If `!plan.generate`, log `[daily] Keeping existing prescription for ${today} (locked or future date)` and **skip the coach call, the write and the semantic-memory step** for the prescription (the analysis row was already stored). Otherwise call `runCoachAgent({ ..., constraints })` (pass the new `constraints`), keeping `existingPlan` only when the current row is unlocked.
  4. **Replace** the whole `shouldUpdate`/UPDATE/INSERT block with:

```ts
  const saved = await savePrescription(
    rxDeps, athleteId, today,
    { sport: workout.sport, durationMin: workout.durationMin, intensity: workout.intensity, sessionType: workout.sessionType ?? null, energySystem: workout.energySystem ?? null, structure: workout.workoutStructure, rationale: workout.rationale, agentOutput: workout, modelUsed: MODEL },
    { intent: plan.intent, source: force ? "force" : "daily", adaptedReason: plan.reason },
  );
  console.log(`[daily] Prescription ${saved.result}${plan.intent === "safety" ? ` (safety: ${plan.reason})` : ""}`);
  if (saved.syncPending) {
    const r = await reconcileCommitted(reconcileDeps(), athleteId, { date: today }).catch(() => null);
    if (!r || r.failed) console.warn("[daily] Intervals still shows the previous session; it will be retried by the next cron run");
  }
```
  Remove the now-dead `isToday` computed earlier in the old block and any unused variables. Insert/update errors now throw (no more silent ignored `{ error }`).
- [ ] **Step 2: `/analysis/:athleteId/run` (`api/routes/analysis.ts` ≈ lines 72-95)** — remove the `prescribed_workouts` delete and the `daily_analyses` delete from the route and call `await runDailyAnalysis(athleteId, today, undefined, undefined, true)` (force = an explicit athlete action; `force` already deletes only the analysis row). Keep the response shape.
- [ ] **Step 3: cron reconcile (`agents/dailyCycle.ts`)** — import `reconcileCommitted` and `reconcileDeps`; before the best-effort calendar/extraction steps add:

```ts
  try {
    const r = await reconcileCommitted(reconcileDeps(), athleteId);
    if (r.pushed || r.deleted || r.failed) console.log("[dailyCycle] Intervals reconcile:", r);
  } catch (err) {
    console.warn("[dailyCycle] reconcile skipped:", err instanceof Error ? err.message : err); // best effort
  }
```
- [ ] **Step 4: Verify** — `pnpm test && npx tsc --noEmit` (backend) green; `grep -n "prescribed_workouts" apps/backend/agents/daily.ts apps/backend/api/routes/analysis.ts` shows only **reads** (and `replanWeekWorkouts`, which Task 7 rewires). Read the final `runDailyAnalysis` once end-to-end for unused variables and for the early-return when `!plan.generate`. The DB glue is not unit-tested; do **not** run the daily step live.
- [ ] **Step 5: Commit**

```bash
git add apps/backend
git commit -m "feat(daily): route daily, force and /run through savePrescription; reconcile Intervals in the cron"
```

---

### Task 7: Wire replan, regenerate and push

**Files:**
- Modify: `apps/backend/agents/daily.ts` (`replanWeekWorkouts`), `apps/backend/agents/tools/regenerateWorkout.ts` (`applyRegenerateWorkout`), `apps/backend/api/routes/workout.ts` (push)

- [ ] **Step 1: `replanWeekWorkouts`** — remove the bulk DELETE. For each date, build `constraintsFromReadiness(recoveryContext.readiness)`, pass `constraints` to `runCoachAgent`, then `savePrescription(rxDeps, athleteId, date, content, { intent: "system", source: "replan" })`. Locked days are skipped by the rule (log the count of skipped dates, no dates' contents). Include only inserted/updated days in the returned list. Errors now throw instead of being ignored; a failure midway leaves earlier rows as they were (nothing was deleted).
- [ ] **Step 2: `applyRegenerateWorkout`** — (a) replace the synthetic readiness with the real one: `const analysis = await loadDailyAnalysis(athleteId, date)` (from `db/loaders.js`); use `analysis?.agentOutput` as `recovery` when present, else keep the existing synthetic object. (b) Build `constraints` from that readiness and pass them to `runCoachAgent`. (c) Replace the DELETE + INSERT with `savePrescription(prescriptionDeps(), athleteId, date, content, { intent: "athlete", source: "regenerate", confirmed: true })`. (d) If `syncPending`, call `reconcileCommitted(reconcileDeps(), athleteId, { date })` best-effort and, if it failed, make the returned confirmation text say the Intervals calendar will update at the next sync. Keep the function's return type; extend only the message.
- [ ] **Step 3: Push route (`workout.ts` POST /push)** — keep the existing 409 guard for an already-committed day. Replace the `upsert` with `savePrescription(prescriptionDeps(), athleteId, date, { ...from body.workout..., modelUsed: undefined }, { intent: "athlete", source: "push" })`, then continue with the existing reload + `commitPrescription` unchanged.
- [ ] **Step 4: Verify** — `pnpm test && npx tsc --noEmit` green. Then run the repository-wide check that no other writer is left: `grep -rn "from(\"prescribed_workouts\")" apps/backend --include="*.ts" --exclude-dir=node_modules | grep -v "\.select(" ` must list only `prescriptionDeps.ts`, `commitDeps.ts` (`saveCommit`), `scripts/linkPushedEvents.ts` and `reconcileDeps.clearCommit`/`listPending` inside `prescriptionDeps.ts`. Paste the output in your report.
- [ ] **Step 5: Commit**

```bash
git add apps/backend
git commit -m "feat(prescriptions): route replan, regenerate and push through savePrescription; use real readiness in regenerate"
```

---

### Task 8: Docs and final verification

**Files:** Modify `apps/backend/ARCHITECTURE.md`, `docs/superpowers/next-steps.md`.

- [ ] **Step 1:** In `ARCHITECTURE.md` add a "Phase 3a — prescription write path" section: the lock rule, the three intents and which call site uses which, `planDailyWrite` skipping the LLM, `savePrescription`/`reconcileCommitted`, the DB-first pending-sync protocol, `structured()`'s `check` and `StructuredValidationError`, the validator/fallback, and the new columns. Update any text that says the cron or replan overwrite prescriptions.
- [ ] **Step 2:** In `next-steps.md` mark 3a built; list what remains to verify live: apply `phase3a_prescription_lock.sql` (owner), then: push today's workout, run `pnpm daily-cycle --force`... **do not run force in a test that would change the real plan without the owner's say-so**; instead the owner checks that after pushing a workout and running the cron, `prescribed_workouts` is unchanged (`select workout_date, source, committed_at, athlete_confirmed_at from prescribed_workouts order by workout_date desc limit 5;`).
- [ ] **Step 3:** From `apps/backend`: `pnpm test && npx tsc --noEmit && pnpm test:tz`; from `apps/frontend`: `npx tsc --noEmit`. Report the numbers.
- [ ] **Step 4: Commit**

```bash
git add -A apps/backend/ARCHITECTURE.md docs
git commit -m "docs: phase 3a architecture notes and next steps"
```

---

## Self-review (plan author)

**Spec coverage (3.5):** `savePrescription` single write path and single lock rule → Tasks 2, 5, 6, 7 (R1, R4); cron `isToday` UPDATE and `replanWeekWorkouts` skip locked days → Tasks 6, 7; safety override clears the lock and writes `adapted_reason` → Task 2 `decideWrite`/Task 6; Intervals sync with `provider_sync_pending` and `reconcileCommitted` at the start of every cron run → Tasks 5, 6 (R3; deviation from the spec's Intervals-first for athlete changes is ruled in R3); stale `existingWorkout` after `force` fixed → `savePrescription` re-reads the row, and `force` no longer deletes; `structured()` `check` + typed error → Task 3; validator and deterministic safe fallback → Task 4; real readiness in `applyRegenerateWorkout` → Task 7; "tests per call site" → `save.test.ts` (daily/cron, replan, force/run, regenerate, safety) + `decide.test.ts`. Done-criteria: "confirmed workout survives cron/force/`/analysis/run`/replan per rules" (Tasks 2, 5 tests); "violating fake LLM yields compliant coherent prescription" (`structuredLoop` + fallback tests); "no-prescription-on-LLM-failure case gone" (nothing is deleted before generation).
**Not in 3a (deliberate):** `slot_no` and weekly slots (Phase 5), notebook effects in the planner (3b: `DayConstraints` already has the fields), `appliedContext` on the coach output (R7), changing the temperature behaviour of `structured()` (unchanged on purpose).
**Placeholder scan:** none; Tasks 6 and 7 describe edits to large existing functions by exact replacement blocks and explicit instructions because the implementer must read those functions first; every new module has complete code and tests.
**Type consistency:** `ExistingRx`/`WriteInput`/`Decision`/`Source` (Task 2) are used unchanged by `save.ts` (Task 5); `DayConstraints` (Task 2) by `validate`, `fallback`, `runCoachAgent` (Task 4) and the call sites (Tasks 6, 7); `PendingRow`/`ReconcileDeps` (Task 5) by the glue and the cron.

## Execution Handoff

Plan saved to `docs/superpowers/plans/2026-12-01-phase-3a-prescription-infrastructure.md`. Execute with superpowers:subagent-driven-development. The owner must apply the Task 1 migration before Tasks 6 and 7 are exercised live.
