# Phase 3b — The Notebook Drives the Daily Workout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** What the athlete tells the coach (and what the body data shows) becomes a hard limit on the workout the system generates, a deterministic red-flag layer pauses intensity when something looks wrong, and every prescription carries a plain-language "why" the athlete can read.

**Architecture:** Pure, tested modules (`dayContext`, `redFlags`, `symptoms`, `trace`) compose the day's constraints from readiness + notebook effects + red flags; thin glue (`athleteContext.ts`, call-site edits) feeds them to the existing single write path from Phase 3a. A `decision_trace` JSON on each prescription is explained server-side and shown in a "Why this workout" expander.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), Hono, Supabase (manual SQL migrations), zod 4, vitest; Next.js 16 + next-intl + SWR + Tailwind 4 (no frontend test runner: verify with `tsc`).

**Spec:** `docs/superpowers/specs/2026-11-30-athlete-notebook-and-proactive-coaching.md` §3.3 (effects, override), §3.4, §3.11 (interruptions, red-flag layer), §3.14 (explainability), Phase 3b in §4. Predecessors: `plans/2026-12-01-phase-3a-prescription-infrastructure.md`, `plans/2026-12-01-phase-2-capture-and-visibility.md`.

## Global Constraints

- Backend commands run from `apps/backend`: `pnpm test`, `npx tsc --noEmit` (clean after every task). Rebuild shared types from the repo root with `pnpm --filter @intervals/shared build` when `packages/shared` changes. Frontend: `npx tsc --noEmit` in `apps/frontend`.
- **Unit-tested modules must not import `db/client.ts`.** DB access lives only in glue: `agents/planning/athleteContext.ts`, `agents/planning/chatTail.ts`, `agents/prescriptions/prescriptionDeps.ts`, `agents/notebook/store.ts`, call sites and routes.
- **One write path:** prescriptions only through `savePrescription`; the notebook only through `applyNotebookOps`. Effects can only **tighten**. Safety numbers are generic defaults pending the clinician review in `next-steps.md`.
- Never log message bodies or notebook text; no owner-specific literals in new code (the `noOwnerLiterals` guard scans `agents/notebook`, `settings` and listed files — add new non-test files outside those folders to its `TARGETS`); "today" is `todayFor(profile.timezone ?? "UTC", now)`.
- The red-flag layer is **deterministic code**, never an LLM decision. Soft-tier signals (resting HR / HRV) must **never** produce a "see a doctor" message; only an unambiguous symptom or the hard tier may. The product is not a medical device.
- Do not use `sed -i` (macOS leaves backup files): use the Edit tool. Before committing run `git status --short` and stage only intended files. Never run the daily step, any route, script or DB/Intervals call that writes; verification is tests + `tsc` + reading, unless a step says otherwise.
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Rulings made while writing this plan

- **R1 — Constraints in the prompt, not only the validator:** `DayConstraints` is currently enforced only after generation (retry loop + fallback). 3b also renders the limits as a "HARD LIMITS TODAY" block in the coach's context so the model plans within them from the start (fewer retries and fallbacks).
- **R2 — Duration caps become real:** the day's max minutes today is prompt-only (`todayMaxHours`). The illness return ramp (`durationFractionCap`) is applied as `floor(todayMaxHours × 60 × fraction)`; explicit `max_duration` effects are minutes. `DayConstraints.maxDurationMin` gets the minimum of the two.
- **R3 — `planned_session` never overrides a limit:** a planned session is used only if it violates none of the day's constraints; otherwise it is skipped, and the trace/notes say why. It reaches the coach as `userRequest` (sport lock + exact duration) only when no explicit request already exists.
- **R4 — New actor `"system"`:** deterministic writers (the red-flag layer) call `applyNotebookOps` with `actor: "system"`. It bypasses the LLM-only gates (like the athlete UI) but is a distinct actor for provenance; the item `source` is `"system"`.
- **R5 — Red-flag items live in the notebook:** soft tier = a health item tagged `red_flag_soft` with `no_intensity` for 2 days (`endsOn = today + 1`); hard tier = a health item tagged `red_flag`, `no_intensity`, **no `endsOn`**, never auto-resolved (health items are exempt from expiry); only the athlete clears it (panel, or chat with a verbatim quote). Both reuse the existing validator path.
- **R6 — `loadConversationContext` is removed:** replaced by `buildAthleteContext` (structured limits + notebook block + chat summary/recent messages). The legacy `note` memories are dropped (the notebook replaces them).
- **R7 — Trace stores facts, not model reasoning:** `decision_trace` is a small structured JSON (lock state, readiness, limits, which notebook items applied, whether a fallback/planned session/red flag was involved, model id). Notebook summaries in it are truncated to 80 chars; message bodies never go in. `explainTrace` turns it into plain sentences server-side so the frontend stays dumb.
- **R8 — "Kept" decisions are recorded:** when the cron leaves a locked workout alone, only `decision_trace` is updated ("Kept your pushed workout…") via an optional `recordTrace` dep, because the non-events are what make the system explainable.

## File Structure

**Create (`apps/backend`):**
- `db/migrations/phase3b_decision_trace.sql`
- `agents/prescriptions/dayContext.ts` (+test) — pure: effects + readiness → constraints, planned session, limits text, applied items.
- `agents/safety/symptoms.ts` (+test) — pure keyword detector (EN/DE).
- `agents/safety/redFlags.ts` (+test) — pure physiological tiers and the notebook item planner.
- `agents/prescriptions/trace.ts` (+test) — pure `buildTrace`, `explainTrace`.
- `agents/planning/athleteContext.ts`, `agents/planning/chatTail.ts` — glue.

**Modify:** `agents/notebook/effects.ts` (+test), `agents/notebook/ops.ts` (Actor), `settings/thresholds.ts` (+test), `agents/prescriptions/{save,prescriptionDeps}.ts`, `agents/coach/agent.ts`, `agents/daily.ts`, `agents/tools/regenerateWorkout.ts`, `api/routes/{chat,workout,analysis}.ts`, `agents/chat/agent.ts`, `agents/dailyCycle.ts` (none expected), `data/intervals/mapper.ts` + `packages/shared/src/types/workout.ts`, `ARCHITECTURE.md`, `docs/superpowers/next-steps.md`; delete `agents/chat/conversationContext.ts`. Frontend: `app/[locale]/(protected)/dashboard/page.tsx`, `messages/en.json`.

---

### Task 1: Migration and trace plumbing

**Files:**
- Create: `apps/backend/db/migrations/phase3b_decision_trace.sql`
- Modify: `agents/prescriptions/save.ts`, `agents/prescriptions/prescriptionDeps.ts`, `packages/shared/src/types/workout.ts`, `data/intervals/mapper.ts`, `data/intervals/mapper.test.ts`

**Interfaces:**
- Produces: column `prescribed_workouts.decision_trace JSONB`; `PrescriptionContent.decisionTrace?: unknown` (undefined = leave the column alone); optional `PrescriptionDeps.recordTrace?(athleteId: string, date: string, trace: unknown): Promise<void>` (updates only `decision_trace`); `PrescribedWorkout.decisionTrace?: unknown`.

- [ ] **Step 1: Migration**

```sql
-- Phase 3b: decision trace per prescription. Run in the Supabase SQL editor. No existing rows are rewritten.
-- DOWN: ALTER TABLE prescribed_workouts DROP COLUMN IF EXISTS decision_trace;
BEGIN;
ALTER TABLE prescribed_workouts ADD COLUMN IF NOT EXISTS decision_trace JSONB;
COMMIT;
```

- [ ] **Step 2: Failing mapper test** — in `data/intervals/mapper.test.ts`, in the existing `fromPrescribedWorkoutRow lock fields` describe (or a new one next to it) add:

```ts
it("maps decision_trace and defaults it to null", () => {
  const base = { id: "p1", athlete_id: "a", workout_date: "2026-12-02", sport: "bike", duration_min: 60, intensity: "easy", agent_output: {} };
  expect(fromPrescribedWorkoutRow({ ...base, decision_trace: { v: 1 } })).toMatchObject({ decisionTrace: { v: 1 } });
  expect(fromPrescribedWorkoutRow(base)).toMatchObject({ decisionTrace: null });
});
```
Run `pnpm vitest run data/intervals/mapper.test.ts` → FAIL.

- [ ] **Step 3: Implement** — `PrescribedWorkout` (shared type): add `decisionTrace?: unknown;`. `fromPrescribedWorkoutRow`: add `decisionTrace: r.decision_trace ?? null,`. `save.ts`: add `decisionTrace?: unknown;` to `PrescriptionContent` and `recordTrace?(athleteId: string, date: string, trace: unknown): Promise<void>;` to `PrescriptionDeps` (optional, so the existing fake deps in `save.test.ts` still compile). `prescriptionDeps.ts`: in `contentColumns` add `...(c.decisionTrace !== undefined ? { decision_trace: c.decisionTrace } : {}),`; add to the returned deps object:

```ts
    async recordTrace(athleteId, date, trace) {
      const { error } = await db.from("prescribed_workouts").update({ decision_trace: trace }).eq("athlete_id", athleteId).eq("workout_date", date);
      if (error) throw new Error(`prescription trace: ${error.message}`);
    },
```

- [ ] **Step 4: Verify and commit** — `pnpm --filter @intervals/shared build` (repo root), then `pnpm test && npx tsc --noEmit` (backend) → green.

```bash
git add apps/backend packages/shared
git commit -m "feat(db): phase 3b decision_trace column and trace plumbing"
```
> **Owner action (before the trace is exercised live):** apply `phase3b_decision_trace.sql` in the Supabase SQL editor.

---

### Task 2: Day context — effects, readiness and planned sessions into constraints (pure)

**Files:**
- Create: `apps/backend/agents/prescriptions/dayContext.ts`, `dayContext.test.ts`

**Interfaces:**
- Consumes: `resolveDayEffects`, `DayEffects`, `EffectThresholds` (`agents/notebook/effects.ts`); `describeEffect`, `refFor` (`agents/notebook/render.ts`); `constraintsFromReadiness`, `violations`, `DayConstraints`, `Level`, `Readiness` (`constraints.ts`); `NotebookItem`.
- Produces: `PlannedSession`, `constraintsForDay(readiness, fx, todayMaxMin): DayConstraints`, `plannedSessionFor(fx, c): { session: PlannedSession | null; skipped: { itemId: string; reasons: string[] }[] }`, `limitsText(c): string[]`, `appliedItems(items, fx): { ref: string; summary: string; effects: string[] }[]`, `DayContext`, `composeDayContext(items, th, date, readiness, todayMaxMin): DayContext`.

- [ ] **Step 1: Failing tests** — `dayContext.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import type { DayEffects, EffectThresholds } from "../notebook/effects.js";
import type { NotebookItem } from "../notebook/types.js";
import { appliedItems, composeDayContext, constraintsForDay, limitsText, plannedSessionFor } from "./dayContext.js";

const th: EffectThresholds = { painStopSeverity: 4, painClearSeverity: 2, painClearDays: 2, illnessReturnDays: 3, illnessReturnCapFraction: 0.6 };
const fx = (o: Partial<DayEffects> = {}): DayEffects => ({
  unavailable: false, maxDurationMin: null, durationFractionCap: null, noIntensity: [], sportRestrictions: {}, avoidSports: [], plannedSessions: [], reasons: [], ...o,
});
const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: "abcd1234-aaaa-4aaa-8aaa-aaaaaaaaaaaa", athleteId: "a", kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05",
  status: "active", resolvedAt: null, priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null,
  source: "chat", sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", ...o,
});

describe("constraintsForDay", () => {
  it("is just the readiness constraints when no effects apply", () => {
    expect(constraintsForDay("low", fx(), 90)).toMatchObject({ restOnly: false, noIntensity: ["hard"], maxDurationMin: null, avoidSports: [] });
  });
  it("unavailable makes the day rest-only; readiness rest does too", () => {
    expect(constraintsForDay("high", fx({ unavailable: true }), 90).restOnly).toBe(true);
    expect(constraintsForDay("rest", fx(), 90).restOnly).toBe(true);
  });
  it("takes the strictest duration cap: explicit minutes and the illness fraction of today's max", () => {
    expect(constraintsForDay("high", fx({ maxDurationMin: 45 }), 90).maxDurationMin).toBe(45);
    expect(constraintsForDay("high", fx({ durationFractionCap: 0.6 }), 90).maxDurationMin).toBe(54);
    expect(constraintsForDay("high", fx({ maxDurationMin: 60, durationFractionCap: 0.5 }), 90).maxDurationMin).toBe(45);
  });
  it("unions intensity bans, merges sport restrictions and avoided sports, and records notebook reasons", () => {
    const c = constraintsForDay("low", fx({ noIntensity: ["moderate"], sportRestrictions: { run: ["moderate", "hard"] }, avoidSports: ["swim"], reasons: [{ itemId: "i1", summary: "Left knee pain" }] }), 90);
    expect(c.noIntensity.sort()).toEqual(["hard", "moderate"]);
    expect(c.sportRestrictions).toEqual({ run: ["moderate", "hard"] });
    expect(c.avoidSports).toEqual(["swim"]);
    expect(c.reasons).toEqual(["readiness is low", "notebook: Left knee pain"]);
  });
});

describe("plannedSessionFor", () => {
  const planned = (o: Record<string, unknown> = {}) => ({ sport: "bike", durationMin: 45, intensity: "easy" as const, itemId: "i1", ...o });
  it("uses a planned session that respects every limit", () => {
    const r = plannedSessionFor(fx({ plannedSessions: [planned()] }), constraintsForDay("high", fx(), 90));
    expect(r.session).toMatchObject({ sport: "bike", durationMin: 45 });
    expect(r.skipped).toEqual([]);
  });
  it("never overrides a limit: a planned hard session on a no-hard day is skipped with the reason", () => {
    const f = fx({ plannedSessions: [planned({ intensity: "hard", itemId: "i2" })] });
    const r = plannedSessionFor(f, constraintsForDay("low", f, 90));
    expect(r.session).toBeNull();
    expect(r.skipped).toEqual([{ itemId: "i2", reasons: ["hard intensity is not allowed"] }]);
  });
  it("falls through to the next planned session that fits", () => {
    const f = fx({ plannedSessions: [planned({ durationMin: 120, itemId: "i1" }), planned({ durationMin: 40, itemId: "i2" })], maxDurationMin: 60 });
    expect(plannedSessionFor(f, constraintsForDay("high", f, 90)).session?.itemId).toBe("i2");
  });
});

describe("limitsText", () => {
  it("is empty when nothing is limited and lists every limit otherwise", () => {
    expect(limitsText(constraintsForDay("high", fx(), 90))).toEqual([]);
    expect(limitsText(constraintsForDay("rest", fx(), 90))).toContain("REST ONLY — no training today");
    const lines = limitsText(constraintsForDay("low", fx({ maxDurationMin: 45, avoidSports: ["swim"], sportRestrictions: { run: ["moderate", "hard"] } }), 90));
    expect(lines).toEqual(expect.arrayContaining(["Maximum duration: 45 min", "No hard intensity", "Avoid: swim", "run: no moderate/hard intensity"]));
  });
});

describe("appliedItems / composeDayContext", () => {
  it("lists the notebook items that contributed, with short summaries and effect text", () => {
    const knee = item({ kind: "health", subtype: "pain", severity: 6, sport: "run", summary: "Left knee pain", startsOn: "2026-12-01", endsOn: null, updatedAt: "2026-12-02T08:00:00Z" });
    const ctx = composeDayContext([knee], th, "2026-12-02", "high", 90);
    expect(ctx.constraints.sportRestrictions).toEqual({ run: ["moderate", "hard"] });
    expect(ctx.applied).toEqual([{ ref: "abcd1234", summary: "Left knee pain", effects: [] }]);
    expect(appliedItems([knee], ctx.effects)).toEqual(ctx.applied);
  });
  it("skips a planned hard run that the pain restriction forbids and says why", () => {
    const knee = item({ kind: "health", subtype: "pain", severity: 6, sport: "run", summary: "Left knee pain", startsOn: "2026-12-01", endsOn: null });
    const plan = item({ id: "bbbb2222-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "intent", summary: "Hard run", startsOn: "2026-12-02", endsOn: "2026-12-02", effects: [{ type: "planned_session", sport: "run", durationMin: 40, intensity: "hard" }] });
    const ctx = composeDayContext([knee, plan], th, "2026-12-02", "high", 90);
    expect(ctx.planned).toBeNull();
    expect(ctx.skippedPlanned[0].reasons).toEqual(["hard run is not allowed"]);
  });
});
```
Run `pnpm vitest run agents/prescriptions/dayContext.test.ts` → FAIL (module missing).

- [ ] **Step 2: Implement `dayContext.ts`**

```ts
// apps/backend/agents/prescriptions/dayContext.ts
// Pure: compose the day's hard constraints from readiness + active notebook effects, and pick a planned session only if it fits.
import { resolveDayEffects, type DayEffects, type EffectThresholds } from "../notebook/effects.js";
import { describeEffect, refFor } from "../notebook/render.js";
import type { NotebookItem } from "../notebook/types.js";
import { constraintsFromReadiness, violations, type DayConstraints, type Level, type Readiness } from "./constraints.js";

export interface PlannedSession {
  sport: string;
  durationMin: number;
  intensity: "easy" | "moderate" | "hard";
  itemId: string;
}

export function constraintsForDay(readiness: Readiness, fx: DayEffects, todayMaxMin: number): DayConstraints {
  const base = constraintsFromReadiness(readiness);
  const caps: number[] = [];
  if (fx.maxDurationMin !== null) caps.push(fx.maxDurationMin);
  if (fx.durationFractionCap !== null) caps.push(Math.floor(todayMaxMin * fx.durationFractionCap));
  const sportRestrictions: Record<string, Level[]> = {};
  for (const [sport, levels] of Object.entries(fx.sportRestrictions)) sportRestrictions[sport] = [...new Set(levels)];
  return {
    restOnly: base.restOnly || fx.unavailable,
    maxDurationMin: caps.length ? Math.min(...caps) : null,
    noIntensity: [...new Set([...base.noIntensity, ...fx.noIntensity])] as Level[],
    sportRestrictions,
    avoidSports: [...new Set(fx.avoidSports)],
    reasons: [...base.reasons, ...fx.reasons.map((r) => `notebook: ${r.summary}`)],
  };
}

export function plannedSessionFor(fx: DayEffects, c: DayConstraints): { session: PlannedSession | null; skipped: { itemId: string; reasons: string[] }[] } {
  const skipped: { itemId: string; reasons: string[] }[] = [];
  for (const p of fx.plannedSessions) {
    const v = violations({ sport: p.sport, durationMin: p.durationMin, intensity: p.intensity }, c);
    if (v.length === 0) return { session: { ...p }, skipped };
    skipped.push({ itemId: p.itemId, reasons: v });
  }
  return { session: null, skipped };
}

/** Lines for the coach's "HARD LIMITS TODAY" block. Empty when nothing is limited. */
export function limitsText(c: DayConstraints): string[] {
  const out: string[] = [];
  if (c.restOnly) out.push("REST ONLY — no training today");
  if (c.maxDurationMin !== null) out.push(`Maximum duration: ${c.maxDurationMin} min`);
  if (c.noIntensity.length) out.push(`No ${c.noIntensity.join("/")} intensity`);
  if (c.avoidSports.length) out.push(`Avoid: ${c.avoidSports.join(", ")}`);
  for (const [sport, levels] of Object.entries(c.sportRestrictions)) out.push(`${sport}: no ${levels.join("/")} intensity`);
  return out;
}

export function appliedItems(items: NotebookItem[], fx: DayEffects): { ref: string; summary: string; effects: string[] }[] {
  return fx.reasons.map((r) => {
    const it = items.find((i) => i.id === r.itemId);
    return { ref: refFor(r.itemId), summary: r.summary.slice(0, 80), effects: (it?.effects ?? []).map(describeEffect) };
  });
}

export interface DayContext {
  constraints: DayConstraints;
  planned: PlannedSession | null;
  skippedPlanned: { itemId: string; reasons: string[] }[];
  limits: string[];
  applied: { ref: string; summary: string; effects: string[] }[];
  effects: DayEffects;
}

export function composeDayContext(items: NotebookItem[], th: EffectThresholds, date: string, readiness: Readiness, todayMaxMin: number): DayContext {
  const effects = resolveDayEffects(items, date, th);
  const constraints = constraintsForDay(readiness, effects, todayMaxMin);
  const { session, skipped } = plannedSessionFor(effects, constraints);
  return { constraints, planned: session, skippedPlanned: skipped, limits: limitsText(constraints), applied: appliedItems(items, effects), effects };
}
```
Check against the tests: in the last composeDayContext test the pain item has `severity 6`, `sport "run"`, `updatedAt` default `2026-12-01T10:00:00Z`; `cleared` requires severity ≤ 2 so it stays restricted ✓; the knee item contributes a reason via `note(i)` (pain branch) with `effects: []` so `describeEffect` list is empty ✓. In the planned-session test the planned item also contributes a reason, so `applied` includes it too — that test only asserts `planned` and `skippedPlanned`.

- [ ] **Step 3: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green.

```bash
git add apps/backend/agents/prescriptions
git commit -m "feat(planner): compose day constraints from readiness and notebook effects (pure)"
```

---

### Task 3: Effects and threshold hardening, `system` actor

Closes the Phase 1 review items: a "worse" pain item must not be lifted by the clear rule, tightening threshold overrides must stay in a sane range, and deterministic writers need their own actor.

**Files:**
- Modify: `agents/notebook/effects.ts`, `agents/notebook/effects.test.ts`, `settings/thresholds.ts`, `settings/thresholds.test.ts`, `agents/notebook/ops.ts`, `agents/notebook/ops.test.ts`

**Interfaces:**
- Produces: pain-clear requires `trend !== "worse"`; safety thresholds carry `bounds: [min, max]` and `thresholdValue` clamps to them; `Actor = "athlete_ui" | "llm" | "system"`.

- [ ] **Step 1: Failing tests**

`effects.test.ts` — add in the pain describe (reuse that file's `item`/`th` helpers; if names differ, adapt):

```ts
it("does not lift a worsening pain item even if its severity is low and it has been untouched", () => {
  const worse = item({ kind: "health", subtype: "pain", severity: 1, trend: "worse", sport: "run", startsOn: "2026-11-20", endsOn: null, updatedAt: "2026-11-25T10:00:00Z" });
  expect(resolveDayEffects([worse], "2026-12-02", th).sportRestrictions).toEqual({ run: ["moderate", "hard"] });
});
```

`thresholds.test.ts` — add (adapt to the file's imports; `thresholdValue(key, settings)` and the `AthleteSettings` shape `{ level, overrides, calibration }` exist):

```ts
it("clamps tightening overrides to the key's sane bounds", () => {
  const s = (v: number) => ({ level: "intermediate" as const, overrides: { "notebook.pain_stop_severity": v }, calibration: {} });
  expect(thresholdValue("notebook.pain_stop_severity", s(0))).toBe(1);   // 0 would restrict everything
  expect(thresholdValue("notebook.pain_stop_severity", s(2))).toBe(2);   // a valid tightening is kept
  expect(thresholdValue("notebook.pain_stop_severity", s(9))).toBe(4);   // loosening is still ignored
});
it("bounds the illness return fraction and days", () => {
  const f = (v: number) => ({ level: "intermediate" as const, overrides: { "notebook.illness_return_cap_fraction": v }, calibration: {} });
  expect(thresholdValue("notebook.illness_return_cap_fraction", f(0))).toBeGreaterThanOrEqual(0.2);
  const d = (v: number) => ({ level: "intermediate" as const, overrides: { "notebook.illness_return_days": v }, calibration: {} });
  expect(thresholdValue("notebook.illness_return_days", d(99))).toBeLessThanOrEqual(14);
});
```
`ops.test.ts` — add: an `actor: "system"` add of a health item with no severity is stored as given (no LLM default) and a `system` resolve of a protected item without evidence is accepted:

```ts
it("treats the system actor like the athlete UI (no LLM-only gates)", () => {
  const sys = { ...ctx, actor: "system" as const };
  const add = planNotebookOps([], [{ op: "add", item: { kind: "health", subtype: "other", summary: "Auto red flag", tags: ["red_flag"], source: "system", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] } }], sys);
  expect(add.rejected).toEqual([]);
  const inserted = add.changes[0].change as { type: "insert"; item: { severity?: number | null; source: string } };
  expect(inserted.item.severity ?? null).toBeNull();
  expect(inserted.item.source).toBe("system");
});
```
Run the three test files → FAIL (clamp/trend/actor type).

- [ ] **Step 2: Implement**
  - `effects.ts` (pain rule): change `const cleared = i.severity !== null && i.severity <= th.painClearSeverity && …` to also require `i.trend !== "worse"`.
  - `settings/thresholds.ts`: read the file first. Add an optional `bounds?: [number, number]` to the registry entry type and set, for the safety keys: `notebook.pain_stop_severity [1, 10]`, `notebook.pain_clear_severity [0, 5]`, `notebook.pain_clear_days [1, 14]`, `notebook.illness_return_days [1, 14]`, `notebook.illness_return_cap_fraction [0.2, 1]`, `notebook.health_evidence_min_severity [1, 10]`. After `resolveThreshold`/`thresholdValue` computes the value, clamp it to `bounds` when present. Clamping happens after the tighten-only logic, so loosening overrides are still ignored.
  - `ops.ts`: `export type Actor = "athlete_ui" | "llm" | "system";` — every existing check is `ctx.actor === "llm"`, so no other change is needed; confirm by reading each use.

- [ ] **Step 3: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green.

```bash
git add apps/backend
git commit -m "fix(notebook): worsening pain is never lifted, bound safety thresholds, add the system actor"
```

---

### Task 4: Symptom keywords and physiological red-flag tiers (pure)

**Files:**
- Create: `apps/backend/agents/safety/symptoms.ts`, `symptoms.test.ts`, `redFlags.ts`, `redFlags.test.ts`
- Modify: `apps/backend/settings/thresholds.ts`, `settings/thresholds.test.ts`

**Interfaces:**
- Produces: `detectSymptoms(text: string): { level: "stop" | "checkin" | null; matched: string | null }`; `WellnessPoint = { date: string; hrv: number | null; rhr: number | null }`; `RedFlagThresholds`; `evaluatePhysio(points, today, th): { tier: "none" | "soft" | "hard"; reasons: string[] }`; `planRedFlagItem(existing: NotebookItem[], tier, today, reasons): NewNotebookItem | null`; new threshold keys (all safety-tightening: lower is safer) `redflag.rhr_soft_delta_bpm` 5, `redflag.rhr_soft_days` 2, `redflag.rhr_hard_delta_bpm` 10, `redflag.rhr_hard_days` 3, `redflag.hrv_soft_sd` 1.5, `redflag.hrv_soft_days` 5, `redflag.soft_to_hard_days` 7, each with sane `bounds` (deltas [2, 20], days [1, 14], sd [0.5, 3]).

- [ ] **Step 1: Failing tests**

`symptoms.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { detectSymptoms } from "./symptoms.js";

describe("detectSymptoms", () => {
  it("stops on an unambiguous current symptom (English and German)", () => {
    for (const t of ["I have chest pain when I run", "I almost fainted this morning", "my heart is racing at rest, palpitations", "Brustschmerzen beim Laufen", "Herzrasen in Ruhe", "ich bin fast ohnmächtig geworden"]) {
      expect(detectSymptoms(t).level).toBe("stop");
    }
  });
  it("only checks in for ambiguous symptoms", () => {
    for (const t of ["feeling a bit dizzy today", "I'm short of breath after stairs", "mir ist schwindelig"]) expect(detectSymptoms(t).level).toBe("checkin");
  });
  it("downgrades past-tense mentions and ignores negations", () => {
    expect(detectSymptoms("I had chest pain years ago, it was a pulled muscle").level).toBe("checkin");
    expect(detectSymptoms("no chest pain, just sore legs").level).toBeNull();
    expect(detectSymptoms("I never had chest pain").level).toBeNull();
    expect(detectSymptoms("kein Herzrasen, alles gut").level).toBeNull();
  });
  it("is quiet otherwise", () => {
    expect(detectSymptoms("great run today, legs felt strong").level).toBeNull();
    expect(detectSymptoms("").level).toBeNull();
  });
});
```

`redFlags.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import type { NotebookItem } from "../notebook/types.js";
import { evaluatePhysio, planRedFlagItem, type RedFlagThresholds, type WellnessPoint } from "./redFlags.js";

const th: RedFlagThresholds = { rhrSoftDelta: 5, rhrSoftDays: 2, rhrHardDelta: 10, rhrHardDays: 3, hrvSoftSd: 1.5, hrvSoftDays: 5, softToHardDays: 7 };
const TODAY = "2026-12-20";
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

/** 43 days of calm baseline (rhr 50, hrv alternating 70/74 => mean 72, sd 2), then overrides for the last days. */
function series(over: (daysAgo: number) => Partial<WellnessPoint> | null = () => ({})): WellnessPoint[] {
  const out: WellnessPoint[] = [];
  for (let ago = 42; ago >= 0; ago--) {
    const o = over(ago);
    if (o === null) continue; // missing day
    out.push({ date: addDays(TODAY, -ago), rhr: 50, hrv: ago % 2 === 0 ? 70 : 74, ...o });
  }
  return out;
}

describe("evaluatePhysio", () => {
  it("is none with too little history or a calm series", () => {
    expect(evaluatePhysio(series().slice(-10), TODAY, th).tier).toBe("none");
    expect(evaluatePhysio(series(), TODAY, th).tier).toBe("none");
  });
  it("soft: resting HR >= +5 bpm for 2 days; a single day is not enough", () => {
    expect(evaluatePhysio(series((a) => (a <= 1 ? { rhr: 56 } : {})), TODAY, th).tier).toBe("soft");
    expect(evaluatePhysio(series((a) => (a === 0 ? { rhr: 56 } : {})), TODAY, th).tier).toBe("none");
  });
  it("soft: HRV below baseline - 1.5 SD for 5 consecutive days, not 4", () => {
    expect(evaluatePhysio(series((a) => (a <= 4 ? { hrv: 60 } : {})), TODAY, th).tier).toBe("soft");
    expect(evaluatePhysio(series((a) => (a <= 3 ? { hrv: 60 } : {})), TODAY, th).tier).toBe("none");
  });
  it("hard: resting HR >= +10 bpm for 3 days", () => {
    const r = evaluatePhysio(series((a) => (a <= 2 ? { rhr: 61 } : {})), TODAY, th);
    expect(r.tier).toBe("hard");
    expect(r.reasons.join(" ")).toContain("resting HR");
  });
  it("hard: a soft signal that persists 7 days", () => {
    expect(evaluatePhysio(series((a) => (a <= 6 ? { rhr: 56 } : {})), TODAY, th).tier).toBe("hard");
  });
  it("a missing day breaks a run", () => {
    expect(evaluatePhysio(series((a) => (a === 1 ? null : a === 0 ? { rhr: 56 } : {})), TODAY, th).tier).toBe("none");
  });
});

describe("planRedFlagItem", () => {
  const item = (tags: string[], o: Partial<NotebookItem> = {}): NotebookItem => ({
    id: "11111111-1111-4111-8111-111111111111", athleteId: "a", kind: "health", summary: "x", startsOn: null, endsOn: null, status: "active", resolvedAt: null, priority: 0,
    effects: [], tags, subtype: null, severity: null, sport: null, trend: null, evidence: null, source: "system", sourceThreadId: null, sourceMessageAt: null,
    createdAt: "2026-12-19T00:00:00Z", updatedAt: "2026-12-19T00:00:00Z", ...o,
  });
  it("adds nothing for tier none", () => expect(planRedFlagItem([], "none", TODAY, [])).toBeNull());
  it("soft: a 2-day no-intensity item tagged red_flag_soft, and not again while one is active", () => {
    const it1 = planRedFlagItem([], "soft", TODAY, ["resting HR above baseline"]);
    expect(it1).toMatchObject({ kind: "health", source: "system", tags: ["red_flag_soft"], startsOn: TODAY, endsOn: "2026-12-21", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] });
    expect(planRedFlagItem([item(["red_flag_soft"])], "soft", TODAY, [])).toBeNull();
    expect(planRedFlagItem([item(["red_flag"])], "soft", TODAY, [])).toBeNull();
  });
  it("hard: an open-ended item tagged red_flag that the athlete must clear; added even if a soft one exists; not duplicated", () => {
    const it1 = planRedFlagItem([item(["red_flag_soft"])], "hard", TODAY, ["x"]);
    expect(it1).toMatchObject({ tags: ["red_flag"], endsOn: null, source: "system", priority: 10 });
    expect(it1?.summary).toMatch(/clinician|doctor|medical/i);
    expect(planRedFlagItem([item(["red_flag"])], "hard", TODAY, [])).toBeNull();
  });
  it("soft items never mention a doctor", () => {
    expect(planRedFlagItem([], "soft", TODAY, [])?.summary).not.toMatch(/clinician|doctor|medical/i);
  });
});
```
Add to `settings/thresholds.test.ts`: for each new `redflag.*` key, `thresholdValue(key, defaultSettings)` equals its default, and a loosening override (e.g. `redflag.rhr_soft_delta_bpm: 12`) is ignored (stays 5) while a tightening one (3) is kept.
Run → FAIL.

- [ ] **Step 2: Implement `symptoms.ts`**

```ts
// apps/backend/agents/safety/symptoms.ts
// Pure, deterministic symptom keywords (EN/DE) for the pre-LLM safety check in chat. Not a diagnosis.
export type SymptomLevel = "stop" | "checkin" | null;

const STOP = [
  /chest (pain|pressure|tightness)/i, /pain in (my )?chest/i, /\b(faint(ed|ing)?|passed out|blacked out)\b/i, /palpitations?/i, /heart (is )?(racing|pounding)( at rest)?/i,
  /(can'?t|cannot|struggl\w+ to) breathe/i, /short(ness)? of breath (at rest|while resting|when resting)/i,
  /brustschmerz\w*/i, /schmerzen in der brust/i, /ohnm[aä]cht\w*/i, /herzrasen/i, /herzstolpern/i, /atemnot/i,
];
const CHECKIN = [/\bdizz(y|iness)\b/i, /short of breath/i, /breathless/i, /light-?headed/i, /schwindel\w*/i, /schwindlig/i, /atemlos/i];
const NEGATION = /\b(no|not|never|without|don'?t|didn'?t|haven'?t|hasn'?t|kein|keine|keinen|nie|ohne)\b[^.!?]{0,25}$/i;
const PAST = /\b(last (week|month|year)|years? ago|months? ago|weeks? ago|used to|once|in the past|before|damals|vor \w+ (jahren|monaten))\b|\b(had|was|were|hatte|war)\b/i;

function firstMatch(text: string, patterns: RegExp[]): { phrase: string; before: string; sentence: string } | null {
  for (const re of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const start = text.lastIndexOf(".", m.index) + 1;
    const end = text.indexOf(".", m.index);
    return { phrase: m[0], before: text.slice(Math.max(start, m.index - 40), m.index), sentence: text.slice(start, end === -1 ? text.length : end) };
  }
  return null;
}

export function detectSymptoms(text: string): { level: SymptomLevel; matched: string | null } {
  const t = (text ?? "").trim();
  if (!t) return { level: null, matched: null };
  const stop = firstMatch(t, STOP);
  if (stop) {
    if (NEGATION.test(stop.before)) return { level: null, matched: null };
    return { level: PAST.test(stop.sentence) ? "checkin" : "stop", matched: stop.phrase.toLowerCase() };
  }
  const soft = firstMatch(t, CHECKIN);
  if (soft && !NEGATION.test(soft.before)) return { level: "checkin", matched: soft.phrase.toLowerCase() };
  return { level: null, matched: null };
}
```
Check the cases: "I had chest pain years ago…" → STOP match, sentence contains "had"/"years ago" → checkin ✓; "I never had chest pain" → `before` = "I never had " matches NEGATION (`never` within 25 chars before end) → null ✓ ("had" would also be PAST but the negation check comes first); "no chest pain, just sore legs" → before "no " ✓ null; "kein Herzrasen" ✓; "I have chest pain when I run" → sentence has no past marker ("have") ✓ stop; "I almost fainted this morning" → "fainted" matches; PAST regex includes `\b(had|was|were…)` — "I almost fainted this morning" contains none ✓ stop. If a test unexpectedly fails because `PAST` matches an unrelated word (e.g. "was" in a present-tense sentence), fix the pattern, not the expectation, and report it.

- [ ] **Step 3: Implement `redFlags.ts`**

```ts
// apps/backend/agents/safety/redFlags.ts
// Pure physiological red-flag tiers (spec 3.11). Soft = caution (no intensity 1-2 days); hard = stop intensity until the athlete clears it.
import { addDays } from "../../utils/dates.js";
import type { NewNotebookItem, NotebookItem } from "../notebook/types.js";

export interface WellnessPoint {
  date: string;
  hrv: number | null;
  rhr: number | null;
}
export interface RedFlagThresholds {
  rhrSoftDelta: number;
  rhrSoftDays: number;
  rhrHardDelta: number;
  rhrHardDays: number;
  hrvSoftSd: number;
  hrvSoftDays: number;
  softToHardDays: number;
}
export type Tier = "none" | "soft" | "hard";

const MIN_BASELINE = 14;
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v: number[]) => {
  const m = mean(v);
  return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
};
const nonNull = (v: (number | null)[]): number[] => v.filter((x): x is number => x !== null);

/**
 * Baseline = the days [today-42, today-8] (the last 7 days are excluded so a developing problem cannot hide in its own baseline).
 * A run counts consecutive CALENDAR days ending today that have data; a missing day ends the run.
 */
export function evaluatePhysio(points: WellnessPoint[], today: string, th: RedFlagThresholds): { tier: Tier; reasons: string[] } {
  const byDate = new Map(points.map((p) => [p.date, p]));
  const base = points.filter((p) => p.date >= addDays(today, -42) && p.date <= addDays(today, -8));
  const rhrVals = nonNull(base.map((p) => p.rhr));
  const hrvVals = nonNull(base.map((p) => p.hrv));
  const rhrOk = rhrVals.length >= MIN_BASELINE;
  const hrvOk = hrvVals.length >= MIN_BASELINE;
  if (!rhrOk && !hrvOk) return { tier: "none", reasons: [] };
  const rhrMean = rhrOk ? mean(rhrVals) : 0;
  const hrvMean = hrvOk ? mean(hrvVals) : 0;
  const hrvSd = hrvOk ? sd(hrvVals) : 0;

  const flags = (date: string) => {
    const p = byDate.get(date);
    const rhrDelta = rhrOk && p?.rhr != null ? p.rhr - rhrMean : null;
    return {
      rhrSoft: rhrDelta !== null && rhrDelta >= th.rhrSoftDelta,
      rhrHard: rhrDelta !== null && rhrDelta >= th.rhrHardDelta,
      hrvLow: hrvOk && hrvSd > 0 && p?.hrv != null && p.hrv < hrvMean - th.hrvSoftSd * hrvSd,
    };
  };
  const run = (pred: (f: ReturnType<typeof flags>) => boolean): number => {
    let n = 0;
    for (let d = today; n < 60 && pred(flags(d)); d = addDays(d, -1)) n++;
    return n;
  };
  const rhrSoftRun = run((f) => f.rhrSoft);
  const rhrHardRun = run((f) => f.rhrHard);
  const hrvRun = run((f) => f.hrvLow);
  const anyRun = run((f) => f.rhrSoft || f.hrvLow);

  const reasons: string[] = [];
  const hard = rhrHardRun >= th.rhrHardDays || anyRun >= th.softToHardDays;
  const soft = rhrSoftRun >= th.rhrSoftDays || hrvRun >= th.hrvSoftDays;
  if (rhrHardRun >= th.rhrHardDays) reasons.push(`resting HR at least ${th.rhrHardDelta} bpm above your baseline for ${rhrHardRun} days`);
  else if (rhrSoftRun >= th.rhrSoftDays) reasons.push(`resting HR at least ${th.rhrSoftDelta} bpm above your baseline for ${rhrSoftRun} days`);
  if (hrvRun >= th.hrvSoftDays) reasons.push(`HRV well below your baseline for ${hrvRun} days`);
  if (anyRun >= th.softToHardDays) reasons.push(`these signals have lasted ${anyRun} days`);
  return { tier: hard ? "hard" : soft ? "soft" : "none", reasons };
}

const NO_INTENSITY = [{ type: "no_intensity" as const, levels: ["moderate" as const, "hard" as const] }];

/** The notebook item for a tier, or null when none is needed (tier none, or an equal/stronger flag is already active). */
export function planRedFlagItem(existing: NotebookItem[], tier: Tier, today: string, reasons: string[]): NewNotebookItem | null {
  if (tier === "none") return null;
  const active = existing.filter((i) => i.status === "active");
  const hasHard = active.some((i) => i.tags.includes("red_flag"));
  const hasSoft = active.some((i) => i.tags.includes("red_flag_soft"));
  const why = reasons.length ? ` (${reasons.join("; ")})` : "";
  if (tier === "soft") {
    if (hasHard || hasSoft) return null;
    return {
      kind: "health", subtype: "other", summary: `Recovery markers are off baseline${why} — no moderate/hard intensity for 2 days (automatic check)`.slice(0, 280),
      startsOn: today, endsOn: addDays(today, 1), priority: 9, effects: NO_INTENSITY, tags: ["red_flag_soft"], source: "system",
    };
  }
  if (hasHard) return null;
  return {
    kind: "health", subtype: "other", summary: `Recovery markers stayed off baseline${why} — intensity paused until you clear it. Consider talking to a clinician.`.slice(0, 280),
    startsOn: today, endsOn: null, priority: 10, effects: NO_INTENSITY, tags: ["red_flag"], source: "system",
  };
}
```
The soft summary must not contain "clinician/doctor/medical": it doesn't ("Recovery markers are off baseline…"). If `NewNotebookItem` rejects an omitted field (e.g. `severity`), add the field as `null`.

- [ ] **Step 4: Thresholds** — in `settings/thresholds.ts` add the seven `redflag.*` keys (defaults above; `safety: "lower_is_safer"`; bounds as listed in Interfaces).

- [ ] **Step 5: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green. Add `agents/safety` to the `TARGETS` of `agents/notebook/noOwnerLiterals.test.ts`.

```bash
git add apps/backend
git commit -m "feat(safety): symptom keyword detector and physiological red-flag tiers (pure)"
```

---

### Task 5: Red-flag integration (daily step and chat)

**Files:**
- Modify: `agents/daily.ts`, `api/routes/chat.ts`, `agents/chat/agent.ts`
- Create: `agents/safety/redFlagRunner.ts` (glue)

**Interfaces:**
- Consumes: `evaluatePhysio`, `planRedFlagItem`, `detectSymptoms`, thresholds `redflag.*`, `applyNotebookOps` (`actor: "system"`), `loadNotebook`, `loadAthleteSettings`/`thresholdValue`.
- Produces: `runPhysioRedFlags(athleteId, logs: WellnessLog[], today: string): Promise<{ tier: Tier; added: boolean }>` (glue; best-effort, never throws into the daily step); chat pre-LLM check; `runChatAgentStreaming` accepts an optional `safetyNote?: string` rendered as one extra system message.

- [ ] **Step 1: `redFlagRunner.ts`**

```ts
// apps/backend/agents/safety/redFlagRunner.ts
// Glue: evaluate the physiological tiers for today and persist the red-flag notebook item through the single write path.
import type { WellnessLog } from "@intervals/shared/types";
import { loadAthleteSettings } from "../../settings/loadSettings.js";
import { thresholdValue } from "../../settings/thresholds.js";
import { loadNotebook, applyNotebookOps } from "../notebook/store.js";
import { evaluatePhysio, planRedFlagItem, type RedFlagThresholds, type Tier } from "./redFlags.js";

export async function loadRedFlagThresholds(athleteId: string): Promise<RedFlagThresholds> {
  const s = await loadAthleteSettings(athleteId);
  return {
    rhrSoftDelta: thresholdValue("redflag.rhr_soft_delta_bpm", s), rhrSoftDays: thresholdValue("redflag.rhr_soft_days", s),
    rhrHardDelta: thresholdValue("redflag.rhr_hard_delta_bpm", s), rhrHardDays: thresholdValue("redflag.rhr_hard_days", s),
    hrvSoftSd: thresholdValue("redflag.hrv_soft_sd", s), hrvSoftDays: thresholdValue("redflag.hrv_soft_days", s),
    softToHardDays: thresholdValue("redflag.soft_to_hard_days", s),
  };
}

export async function runPhysioRedFlags(athleteId: string, logs: WellnessLog[], today: string): Promise<{ tier: Tier; added: boolean }> {
  try {
    const th = await loadRedFlagThresholds(athleteId);
    const { tier, reasons } = evaluatePhysio(logs.map((l) => ({ date: l.logDate, hrv: l.hrv, rhr: l.rhr })), today, th);
    if (tier === "none") return { tier, added: false };
    const item = planRedFlagItem(await loadNotebook(athleteId), tier, today, reasons);
    if (!item) return { tier, added: false };
    const r = await applyNotebookOps(athleteId, [{ op: "add", item }], { actor: "system", today });
    console.log(`[redflag] tier ${tier}: ${r.applied.length} item(s) added`); // no notebook text in logs
    return { tier, added: r.applied.length > 0 };
  } catch (err) {
    console.warn("[redflag] skipped:", err instanceof Error ? err.name : "error"); // never blocks the daily step
    return { tier: "none", added: false };
  }
}
```
Check the real import path/type name of `WellnessLog` (it is exported from `packages/shared`; `data/intervals/mapper.ts` or `db/loaders.ts` show how other backend files import it) and the exact `logDate`/`hrv`/`rhr` field names, and adapt.

- [ ] **Step 2: Daily step** — in `runDailyAnalysis`, after the recovery analysis exists and before constraints are computed (Task 6 replaces that computation; here just call it so the notebook already holds the item), add `const redFlag = await runPhysioRedFlags(athleteId, logs, today);` using the `logs` already loaded in that function. Keep `redFlag.tier` in a local for Task 7's trace. This must not throw.

- [ ] **Step 3: Chat route** — in `api/routes/chat.ts`, inside the `streamSSE` callback **before** `runChatAgentStreaming`, add:

```ts
      const symptom = detectSymptoms(body.message);
      if (symptom.level === "stop") {
        // Deterministic stop: pause intensity, tell the athlete plainly, and do not call the LLM.
        await applyNotebookOps(athleteId, [{ op: "add", item: stopItem(todayFor(profileTz, new Date())) }], { actor: "system" }).catch(() => undefined);
        const notice = SYMPTOM_NOTICE;
        await stream.writeSSE({ data: JSON.stringify({ type: "chunk", text: notice }) });
        await db.from("chat_messages").insert([
          { thread_id: threadId, role: "user", content: body.message },
          { thread_id: threadId, role: "assistant", content: notice },
        ]);
        await stream.writeSSE({ data: JSON.stringify({ type: "done" }) });
        return;
      }
```
where `SYMPTOM_NOTICE` is a fixed string constant: "What you describe can be a sign of something that needs medical attention. Please stop training for now and talk to a doctor or emergency services, especially if it is happening now. I have paused all intense workouts until you tell me you are cleared. I am not a medical service." and `stopItem(today)` is a small helper in `agents/safety/redFlags.ts` (add it there with a test) returning a hard-tier item (`tags: ["red_flag", "symptom"]`, `endsOn: null`, summary "Symptom reported in chat — intensity paused until you clear it. Seek medical advice.", `source: "system"`, `effects: NO_INTENSITY`, `priority: 10`). Compute the athlete's timezone from the profile already loaded in the route (`loadProfile` if not available) for `todayFor`. For `symptom.level === "checkin"` pass `safetyNote` to `runChatAgentStreaming`: "The athlete may have mentioned a possible symptom. Ask one brief, calm check-in question about it. Do not diagnose and do not alarm." In `agents/chat/agent.ts` add the optional `safetyNote?: string` param and, when present, push `{ role: "system", content: safetyNote }` into `messages` immediately before the user message. Add the test for `stopItem` to `redFlags.test.ts`:

```ts
it("stopItem is an open-ended red_flag item with symptom provenance", () => {
  expect(stopItem(TODAY)).toMatchObject({ kind: "health", tags: ["red_flag", "symptom"], endsOn: null, source: "system", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] });
});
```

- [ ] **Step 4: Verify and commit** — `pnpm test && npx tsc --noEmit` green. Do **not** run the route or the daily step. Read the final chat route once end to end: the early `return` must not skip persistence of the two messages and must not leave the stream open without `done`.

```bash
git add apps/backend
git commit -m "feat(safety): daily physiological red flags and a pre-LLM symptom stop in chat"
```

---

### Task 6: Planner wiring — notebook effects drive the day

**Files:**
- Create: `agents/planning/athleteContext.ts`, `agents/planning/chatTail.ts`
- Modify: `agents/daily.ts`, `agents/tools/regenerateWorkout.ts`, `api/routes/workout.ts` (generate), `agents/coach/agent.ts`
- Delete: `agents/chat/conversationContext.ts`

**Interfaces:**
- Consumes: `composeDayContext` (Task 2), `loadNotebook`, `loadEffectThresholds`, `renderNotebookBlock`, `loadChatTail`.
- Produces: `buildAthleteContext(athleteId: string, date: string, readiness: Readiness, todayMaxMin: number): Promise<AthleteDayContext>` where `AthleteDayContext = DayContext & { contextText: string; plannedRequest: { sport: string; durationMin: number; notes: string } | null }`; `loadChatTail(athleteId: string): Promise<string | null>` (the chat summary + last 16 messages part of the old `loadConversationContext`, unchanged behaviour); `runCoachAgent` gains an optional `onFallback?: () => void` called when the safe fallback is used.

- [ ] **Step 1: `chatTail.ts`** — move sections (a) and (b) of `agents/chat/conversationContext.ts` (rolling summary of the active thread, last 16 user/assistant messages truncated to 600 chars) into `loadChatTail`, same queries and wording; drop the legacy-notes section and the notebook section (the notebook now comes from `buildAthleteContext`).

- [ ] **Step 2: `athleteContext.ts`**

```ts
// apps/backend/agents/planning/athleteContext.ts
// Glue: everything the planner needs about the athlete for one date — hard limits, the notebook, the planned session, the chat tail.
import { renderNotebookBlock } from "../chat/notebookContext.js";
import { composeDayContext, type DayContext } from "../prescriptions/dayContext.js";
import type { Readiness } from "../prescriptions/constraints.js";
import { loadEffectThresholds, loadNotebook } from "../notebook/store.js";
import { loadChatTail } from "./chatTail.js";

export interface AthleteDayContext extends DayContext {
  contextText: string;
  plannedRequest: { sport: string; durationMin: number; notes: string } | null;
}

export async function buildAthleteContext(athleteId: string, date: string, readiness: Readiness, todayMaxMin: number): Promise<AthleteDayContext> {
  const [items, th, tail] = await Promise.all([
    loadNotebook(athleteId).catch(() => []),
    loadEffectThresholds(athleteId),
    loadChatTail(athleteId).catch(() => null),
  ]);
  const day = composeDayContext(items, th, date, readiness, todayMaxMin);
  const sections: string[] = [];
  if (day.limits.length) sections.push(`HARD LIMITS TODAY (a workout that breaks any of these is rejected and replaced):\n${day.limits.map((l) => `- ${l}`).join("\n")}`);
  if (day.planned) sections.push(`THE ATHLETE PLANNED THIS SESSION FOR TODAY: ${day.planned.durationMin} min ${day.planned.intensity} ${day.planned.sport}. Use it as the session unless it conflicts with a hard limit.`);
  if (items.length) sections.push(renderNotebookBlock(items, "ATHLETE NOTEBOOK (current facts the athlete has shared — respect them when prescribing):"));
  if (tail) sections.push(tail);
  return {
    ...day,
    contextText: sections.join("\n\n"),
    plannedRequest: day.planned
      ? { sport: day.planned.sport, durationMin: day.planned.durationMin, notes: `Planned by the athlete: ${day.planned.intensity} intensity. Do not exceed it.` }
      : null,
  };
}
```

- [ ] **Step 3: `runCoachAgent`** — add `onFallback?: () => void` to its params and call it in the existing `StructuredValidationError` catch just before returning the fallback.

- [ ] **Step 4: Call sites** — read each function first, then:
  - **`runDailyAnalysis`:** replace `const constraints = constraintsFromReadiness(recovery.readiness);` with `const ctx = await buildAthleteContext(athleteId, today, recovery.readiness, metrics.todayMaxHours * 60); const constraints = ctx.constraints;` (computed before `planDailyWrite`, which already takes `constraints`). In the `runCoachAgent` call replace `conversationContext: await loadConversationContext(athleteId)` with `conversationContext: ctx.contextText || null`, add `userRequest: ctx.plannedRequest ?? undefined`, and `onFallback: () => { fallbackUsed = true; }` (declare `let fallbackUsed = false;` above; Task 7 reads it).
  - **`replanWeekWorkouts`:** the per-date `constraintsFor(date)` becomes `const ctx = await buildAthleteContext(athleteId, date, date === analysisDate ? recoveryContext.readiness : "moderate", metrics.todayMaxHours * 60)` computed after `metrics` for that date; pass `constraints: ctx.constraints`, `conversationContext: ctx.contextText || null`, and `userRequest: notes ? { notes } : (ctx.plannedRequest ?? undefined)` (an explicit request wins over a planned session). Remove the `constraintsFor` helper.
  - **`applyRegenerateWorkout`:** same, with the date being regenerated; `userRequest` keeps the athlete's explicit `notes` (R3), falling back to `ctx.plannedRequest` only when there are no notes.
  - **`POST /workout/:athleteId/generate`:** pass `conversationContext` from `buildAthleteContext(...).contextText` and the day's `constraints` (it does not save anything); keep the request body's `sport/durationMin/notes` as `userRequest`.
  - Delete `agents/chat/conversationContext.ts`; `grep -rn "loadConversationContext" apps/backend --include="*.ts"` must return nothing but doc comments (update those: `chat/agent.ts` comment, `ARCHITECTURE.md`).
- [ ] **Step 5: Verify and commit** — `pnpm test && npx tsc --noEmit` green; read each edited function once for unused imports (`constraintsFromReadiness` may now be unused in call sites). Nothing is run live.

```bash
git add -A apps/backend
git commit -m "feat(planner): notebook effects, red flags and planned sessions drive the day's constraints; replace loadConversationContext"
```

---

### Task 7: Decision trace — build, store, explain (pure) and wire

**Files:**
- Create: `agents/prescriptions/trace.ts`, `trace.test.ts`
- Modify: `agents/daily.ts`, `agents/tools/regenerateWorkout.ts`

**Interfaces:**
- Produces: `DecisionTrace`, `buildTrace(i: TraceInput): DecisionTrace`, `explainTrace(t: DecisionTrace): string[]`; call sites pass `decisionTrace` in `PrescriptionContent` and call `rxDeps.recordTrace` for "kept" decisions.

- [ ] **Step 1: Failing tests** — `trace.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { buildTrace, explainTrace, type TraceInput } from "./trace.js";

const base: TraceInput = {
  at: "2026-12-02T06:00:00.000Z", source: "daily", intent: "system", outcome: "updated", committed: false, confirmed: false, readiness: "high",
  limits: [], applied: [], plannedSession: false, fallbackUsed: false, adaptedReason: null, redFlag: "none", model: "m1",
};

describe("buildTrace", () => {
  it("derives the lock state and truncates notebook summaries", () => {
    expect(buildTrace({ ...base, committed: true, confirmed: true }).lock).toBe("both");
    expect(buildTrace({ ...base, committed: true }).lock).toBe("pushed");
    expect(buildTrace({ ...base, confirmed: true }).lock).toBe("confirmed");
    expect(buildTrace(base).lock).toBe("none");
    const t = buildTrace({ ...base, applied: [{ ref: "abcd1234", summary: "x".repeat(200), effects: [] }] });
    expect(t.notebook[0].summary.length).toBe(80);
    expect(t.v).toBe(1);
  });
});

describe("explainTrace", () => {
  it("explains a kept locked workout", () => {
    expect(explainTrace(buildTrace({ ...base, outcome: "kept", committed: true }))).toEqual([
      "Kept your workout as it was: it is already pushed to Intervals and today's readiness does not require a change.",
    ]);
    expect(explainTrace(buildTrace({ ...base, outcome: "kept", confirmed: true }))[0]).toContain("confirmed in chat");
  });
  it("explains the source, limits, notebook items, planned session and fallback", () => {
    const lines = explainTrace(buildTrace({
      ...base, source: "regenerate", intent: "athlete", limits: ["No hard intensity", "Maximum duration: 45 min"],
      applied: [{ ref: "abcd1234", summary: "Left knee pain", effects: ["no moderate/hard intensity"] }], plannedSession: true, fallbackUsed: true,
    }));
    expect(lines).toEqual(expect.arrayContaining([
      "Regenerated at your request.",
      "Limits applied: No hard intensity; Maximum duration: 45 min.",
      "Based on your notebook: Left knee pain.",
      "It uses the session you said you wanted.",
      "The coach could not produce a workout within these limits, so a simple, safe session was used instead.",
    ]));
  });
  it("explains a safety replacement and a red flag", () => {
    const lines = explainTrace(buildTrace({ ...base, intent: "safety", adaptedReason: "hard intensity is not allowed", redFlag: "soft" }));
    expect(lines).toEqual(expect.arrayContaining([
      "Replaced for safety: hard intensity is not allowed.",
      "Your recovery markers are off baseline, so intensity is paused for a couple of days.",
    ]));
  });
  it("always has at least one line", () => {
    expect(explainTrace(buildTrace(base)).length).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Implement `trace.ts`**

```ts
// apps/backend/agents/prescriptions/trace.ts
// Pure: a small structured record of why a prescription is what it is (facts, not model reasoning), and its plain-language explanation.
export interface TraceInput {
  at: string;
  source: string;
  intent: string;
  outcome: "inserted" | "updated" | "kept" | "skipped";
  committed: boolean;
  confirmed: boolean;
  readiness: string | null;
  limits: string[];
  applied: { ref: string; summary: string; effects: string[] }[];
  plannedSession: boolean;
  fallbackUsed: boolean;
  adaptedReason: string | null;
  redFlag: "none" | "soft" | "hard";
  model: string | null;
}

export interface DecisionTrace {
  v: 1;
  at: string;
  source: string;
  intent: string;
  outcome: TraceInput["outcome"];
  lock: "none" | "pushed" | "confirmed" | "both";
  readiness: string | null;
  limits: string[];
  notebook: { ref: string; summary: string; effects: string[] }[];
  plannedSession: boolean;
  fallbackUsed: boolean;
  adaptedReason: string | null;
  redFlag: TraceInput["redFlag"];
  model: string | null;
}

export function buildTrace(i: TraceInput): DecisionTrace {
  return {
    v: 1, at: i.at, source: i.source, intent: i.intent, outcome: i.outcome,
    lock: i.committed && i.confirmed ? "both" : i.committed ? "pushed" : i.confirmed ? "confirmed" : "none",
    readiness: i.readiness, limits: i.limits,
    notebook: i.applied.map((a) => ({ ref: a.ref, summary: a.summary.slice(0, 80), effects: a.effects })),
    plannedSession: i.plannedSession, fallbackUsed: i.fallbackUsed, adaptedReason: i.adaptedReason, redFlag: i.redFlag, model: i.model,
  };
}

const SOURCE_TEXT: Record<string, string> = {
  daily: "Planned by the daily run.",
  force: "Re-planned by a forced daily run.",
  run: "Re-planned by a manual analysis run.",
  replan: "Planned when your week was re-planned.",
  regenerate: "Regenerated at your request.",
  push: "Saved when you pushed it to Intervals.",
};

export function explainTrace(t: DecisionTrace): string[] {
  const out: string[] = [];
  if (t.outcome === "kept") {
    const why = t.lock === "confirmed" ? "you confirmed it in chat" : "it is already pushed to Intervals";
    const why2 = t.lock === "both" ? "it is already pushed to Intervals and you confirmed it in chat" : why;
    out.push(`Kept your workout as it was: ${why2}${t.lock === "confirmed" ? "" : " and today's readiness does not require a change"}.`.replace("confirmed in chat and today", "confirmed in chat and today"));
  } else if (t.intent === "safety" && t.adaptedReason) {
    out.push(`Replaced for safety: ${t.adaptedReason}.`);
  } else if (SOURCE_TEXT[t.source]) {
    out.push(SOURCE_TEXT[t.source]);
  }
  if (t.limits.length) out.push(`Limits applied: ${t.limits.join("; ")}.`);
  if (t.notebook.length) out.push(`Based on your notebook: ${t.notebook.map((n) => n.summary).join("; ")}.`);
  if (t.plannedSession) out.push("It uses the session you said you wanted.");
  if (t.fallbackUsed) out.push("The coach could not produce a workout within these limits, so a simple, safe session was used instead.");
  if (t.redFlag === "soft") out.push("Your recovery markers are off baseline, so intensity is paused for a couple of days.");
  if (t.redFlag === "hard") out.push("Your recovery markers have stayed off baseline, so intensity is paused until you clear it. Consider talking to a clinician.");
  if (!out.length) out.push("Planned from your readiness and training history.");
  return out;
}
```
The "kept" sentence construction above is deliberately plain; if the first kept test's exact string (`…pushed to Intervals and today's readiness does not require a change.`) or the confirmed test (`contains "confirmed in chat"`) fails because of the `.replace` noise, simplify the branch to: `const why = t.lock === "both" ? "it is already pushed to Intervals and you confirmed it in chat" : t.lock === "confirmed" ? "you confirmed it in chat" : "it is already pushed to Intervals"; out.push(\`Kept your workout as it was: ${why} and today's readiness does not require a change.\`);` and keep the tests as written (for the confirmed case the line then contains "confirmed in chat"). Remove the `.replace`.

- [ ] **Step 3: Wire the call sites**
  - `runDailyAnalysis`: build the trace after generation: `buildTrace({ at: now.toISOString(), source: force ? "force" : "daily", intent: plan.intent, outcome: "updated", committed: !!current?.committedAt, confirmed: !!current?.athleteConfirmedAt, readiness: recovery.readiness, limits: ctx.limits, applied: ctx.applied, plannedSession: !!ctx.plannedRequest, fallbackUsed, adaptedReason: plan.reason, redFlag: redFlag.tier, model: MODEL })` and pass it as `decisionTrace` in the `savePrescription` content (outcome is refined: use `"inserted"` when `current` was null). When `!plan.generate`, call `await rxDeps.recordTrace?.(athleteId, today, buildTrace({ ..., outcome: "kept", ... }))` with the same inputs (best-effort `.catch(() => undefined)`).
  - `replanWeekWorkouts`: pass a trace with `source: "replan"`, `intent: "system"`, `outcome: "updated"`/`"inserted"`; for a locked, kept day call `recordTrace` with `outcome: "kept"`.
  - `applyRegenerateWorkout`: trace with `source: "regenerate"`, `intent: "athlete"`.
  Use `ctx` (Task 6) for `limits`/`applied`; `redFlag` is `"none"` where the tier is not computed (replan/regenerate may read it from the active notebook tags: `items.some(tags.includes("red_flag"))` → `"hard"`, `red_flag_soft` → `"soft"`; compute that with a tiny pure helper `redFlagFromItems(items)` exported from `agents/safety/redFlags.ts` and tested there).
- [ ] **Step 4: Verify and commit** — `pnpm test && npx tsc --noEmit` green.

```bash
git add apps/backend
git commit -m "feat(trace): structured decision trace and plain-language explanation, recorded at every prescription decision"
```

---

### Task 8: Expose the explanation and show "Why this workout" (frontend)

**Files:**
- Modify: `api/routes/analysis.ts` (`/today`), `apps/frontend/app/[locale]/(protected)/dashboard/page.tsx`, `apps/frontend/messages/en.json`

**Interfaces:**
- Backend `GET /analysis/:athleteId/today` additionally returns `explanation: string[]` (empty when there is no trace) computed with `explainTrace(workout.decision_trace)`.

> First read `apps/frontend/AGENTS.md` (this Next.js version has breaking changes; check `apps/frontend/node_modules/next/dist/docs/` if it exists) and copy the existing patterns of the dashboard page.

- [ ] **Step 1: Route** — in the `/today` handler, after the workout row is loaded: `const explanation = workout?.decision_trace ? explainTrace(workout.decision_trace as DecisionTrace) : [];` and include `explanation` in the JSON next to `analysis` and `workout`. Guard against a malformed stored trace with a `try/catch` returning `[]`.
- [ ] **Step 2: Strings** — in `messages/en.json`, under `dashboard.workout`, add `"why": "Why this workout"` (do not reorder existing keys).
- [ ] **Step 3: UI** — in the dashboard page: extend the SWR type for `/today` with `explanation?: string[]`; in the workout card, directly after the rationale / "Today's prescription context" block, add (native `<details>` like the notebook page):

```tsx
{data?.explanation && data.explanation.length > 0 && (
  <details className="mt-3">
    <summary className="cursor-pointer text-xs font-semibold uppercase tracking-widest text-muted">{t("workout.why")}</summary>
    <ul className="mt-2 space-y-1">
      {data.explanation.map((line, i) => (
        <li key={i} className="text-sm text-text">{line}</li>
      ))}
    </ul>
  </details>
)}
```
Use the exact local variable/translator names of that component (read it first; the page uses `useTranslations("dashboard")` in the page component and `"dashboard.workout"` in subcomponents — pick the right key path).
- [ ] **Step 4: Verify and commit** — `cd apps/frontend && npx tsc --noEmit` clean; `cd ../backend && pnpm test && npx tsc --noEmit` green. No dev server, no live calls.

```bash
git add -A apps
git commit -m "feat(dashboard): 'Why this workout' explanation from the decision trace"
```

---

### Task 9: Docs and final verification

- [ ] **Step 1:** `apps/backend/ARCHITECTURE.md` — add "Phase 3b — the notebook drives the day": `composeDayContext` and its constraint merge (readiness + effects + illness ramp as `floor(todayMaxHours×60×fraction)`), the HARD LIMITS block, planned sessions (R3), red-flag layer (symptoms before the chat LLM, physiological tiers in the daily step, R5 items), the `system` actor, the decision trace and `explainTrace`, `recordTrace` for kept decisions, removal of `loadConversationContext`; update every line that says the planner does not read the notebook.
- [ ] **Step 2:** `docs/superpowers/next-steps.md` — mark 3b built; list what the owner must apply/verify: apply `phase3b_decision_trace.sql`; check the "Why this workout" expander after the next daily run; try the chat checks ("no hard efforts until Friday because of my knee" then regenerate today's workout → no hard; "chest pain when I run" → fixed notice, intensity paused item on `/notebook`, clear it there); the red-flag thresholds and symptom list are generic defaults awaiting the clinician review; Phase 3c remains.
- [ ] **Step 3:** From `apps/backend`: `pnpm test && npx tsc --noEmit && pnpm test:tz`; from `apps/frontend`: `npx tsc --noEmit`; `grep -rn "loadConversationContext" apps/backend --include="*.ts"` → none. Report the numbers.
- [ ] **Step 4: Commit**

```bash
git add -A apps/backend/ARCHITECTURE.md docs
git commit -m "docs: phase 3b architecture notes and next steps"
```

---

## Self-review (plan author)

**Spec coverage (Phase 3b, §3.3/3.4/3.11/3.14):** effects → caps with strictest-wins, illness return ramp (R2) → Tasks 2, 6; `planned_session` (R3) → Tasks 2, 6; `buildAthleteContext` replacing `loadConversationContext` (R6) → Task 6; red-flag layer: symptom keywords before the chat LLM, soft/hard physiological tiers, never "see a doctor" on HRV/RHR alone, athlete-cleared open-ended item (R5), deterministic code → Tasks 4, 5; carried-over safety items: pain-clear lifting "worse" items, bounded thresholds, `planned_session` must not override health restrictions, `EffectThresholds` mapping (already via `loadEffectThresholds`) → Tasks 2, 3; decision trace (§3.14) with plain-language explanation and the "kept" non-events (R7, R8) → Tasks 1, 7, 8. Done-criteria: "no hard until Friday (knee)" cannot yield hard (constraints validated and given to the coach; fallback is easy/rest); "easy 45 Z2 tomorrow" becomes the prescription for that date when it is planned; health item reaches the Recovery prompt — **not done here**: the Recovery Agent still sees only metrics; the spec's "health item reaches Recovery prompt" is deliberately deferred (the coach receives the limits and the notebook; passing the notebook to the Recovery agent is a follow-up).
**Not in 3b:** Recovery Agent prompt changes, per-day readiness beyond today, daily feel UI, cycle tracking, proactive messages (Phase 5/6), progression (3c).
**Placeholder scan:** none; Tasks 5-8 describe edits in large existing functions by exact replacement snippets and explicit read-first instructions.
**Type consistency:** `DayConstraints` (3a) is produced by `constraintsForDay` (Task 2) and consumed unchanged by `planDailyWrite`, `validatePrescription`, `safeFallbackPrescription`; `composeDayContext` → `buildAthleteContext` (Task 6) → trace inputs (Task 7); `Tier` (Task 4) → `TraceInput.redFlag` (Task 7); `Actor "system"` (Task 3) used by Task 5.

## Execution Handoff

Plan saved to `docs/superpowers/plans/2026-12-02-phase-3b-notebook-drives-planner.md`. Execute with superpowers:subagent-driven-development. The owner applies `phase3b_decision_trace.sql` before the trace is exercised live.
