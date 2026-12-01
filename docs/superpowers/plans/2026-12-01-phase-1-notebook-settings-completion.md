# Phase 1 — Notebook Foundation, Threshold Settings (S1), Completion Join — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the system a durable, typed, validated "athlete notebook" (dated facts with closed-vocabulary effects) with one write path and pure day-effect resolution; add the per-athlete threshold-resolution seam (`getThreshold`) so no number is a code constant; add the pushed-workout completion join (committed → done paired / done unpaired / not done) with commit and completion rates.

**Architecture:** Pure, unit-tested modules (types/zod, `planNotebookOps`, `resolveDayEffects`, `resolveThreshold`, `classifyCompletion`) plus thin DB glue (`store.ts`, `loadSettings.ts`, a CRUD route, a report script). One migration file the owner applies in the Supabase SQL editor. Nothing here changes what the athlete sees in the daily workout yet: the notebook is not read by the coach until Phase 3b, and the extractor/chat tool arrive in Phase 2.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), Hono, Supabase, zod 4, vitest, tsx, pnpm workspace.

**Spec:** `docs/superpowers/specs/2026-11-30-athlete-notebook-and-proactive-coaching.md` — sections 3.2 (Ph1 data model), 3.3, 3.11, 3.16, 3.12 (completion), Phase S1, Phase 1. Memory notes on pairing semantics: `reference_intervals-pairing-semantics` (done_paired / done_unpaired / not_done).

## Global Constraints

- Branch: `feat/coaching-loop`. Commit after each task. Commit messages end with: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Before every commit: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run` pass. Baseline at plan time: 17 test files / 93 tests; `tsc` clean.
- **UUIDs in tests must be valid RFC 4122 (zod 4 `.uuid()` is strict), e.g. `11111111-1111-4111-8111-111111111111`.**
- **Test-importability rule:** `apps/backend/db/client.ts` throws at import without `SUPABASE_URL`/`SUPABASE_SERVICE_KEY`. A module under unit test must NOT import `db/client.ts` (directly or transitively). Logic lives in pure files; db access lives in separate glue files (`store.ts`, `loadSettings.ts`, routes, scripts).
- **No owner-specific hardcoding (spec principle 14):** no FTP, athlete ids, place names, cycle dates or thresholds derived from the owner's data. Numbers are defaults in the `THRESHOLDS` registry resolved through `resolveThreshold`. Task 9 adds an automated check.
- **Safety numbers are placeholders** (spec 3.16): every default added in `THRESHOLDS` is a starting value awaiting professional review; mark each with that comment.
- All "today" logic takes an injected `today`/`now` (no hidden `new Date()` in pure functions).
- Schema changes: only in `apps/backend/db/migrations/*.sql` (mirrored as comments in `db/schema.sql`). The implementer cannot run DDL — Task 1 has an owner action; until the owner applies it, only unit tests and `tsc` can run. **Do not run any live DB write.**
- Auth (Phase 0-SEC) is out of scope. The new notebook route is unauthenticated like every other route; note this in `ARCHITECTURE.md` (Task 10).
- Do not push to a remote.
- Sport vocabulary: `bike | run | swim | strength | other` (`SPORT_TYPES` from `@intervals/shared/validators`). Intensity vocabulary for prescriptions: `easy | moderate | hard | rest`.

---

## File Structure

| File | Responsibility |
|---|---|
| `apps/backend/db/migrations/phase1_notebook_and_settings.sql` | `athlete_notebook`, `athlete_settings`, `chat_messages.seq/kind/meta`, `chat_threads.extracted_seq` |
| `apps/backend/scripts/checkPhase1Schema.ts` | Verifies the Phase 1 migration (read-only) |
| `apps/backend/settings/thresholds.ts` (+test) | Pure `THRESHOLDS` registry + `resolveThreshold` (override → calibration → level → default; safety keys tighten-only) |
| `apps/backend/settings/loadSettings.ts` | Glue: `loadAthleteSettings`, `getThreshold(athleteId, key)` |
| `apps/backend/agents/notebook/types.ts` (+test) | zod schemas, `NotebookItem`, `Effect`, `NotebookOp`, vocab constants |
| `apps/backend/agents/notebook/mapper.ts` (+test) | `toNotebookRow` / `fromNotebookRow` |
| `apps/backend/agents/notebook/ops.ts` (+test) | Pure `planNotebookOps` (validation, dedupe, date sanity, health-resolve evidence rule), `expiredItemIds` |
| `apps/backend/agents/notebook/effects.ts` (+test) | Pure `applicableItems`, `resolveDayEffects`, `excusedDates` |
| `apps/backend/agents/notebook/store.ts` | Glue: `loadNotebook`, `applyNotebookOps` (the single write path), `expireNotebook` |
| `apps/backend/api/routes/notebook.ts` | CRUD API (athlete-UI actor); mounted in `api/index.ts` |
| `apps/backend/data/processors/completion.ts` (+test) | Pure `classifyCompletion`, `completionRates` |
| `apps/backend/scripts/completionReport.ts` | Read-only report: states + commit/completion rates for the stored history |
| `apps/backend/agents/notebook/noOwnerLiterals.test.ts` | Automated guard: new Phase 1 code contains no owner-specific literals |
| `apps/backend/agents/dailyCycle.ts` | Calls `expireNotebook` (best-effort) after sync |
| `apps/backend/ARCHITECTURE.md` | Document the notebook, settings and completion modules |

---

### Task 1: Phase 1 migration + schema check script

**Files:**
- Create: `apps/backend/db/migrations/phase1_notebook_and_settings.sql`
- Create: `apps/backend/scripts/checkPhase1Schema.ts`
- Modify: `apps/backend/db/schema.sql` (append a comment mirror block), `apps/backend/package.json` (add script `check:schema:p1`)

**Interfaces:**
- Produces (DB, consumed by Tasks 5, 6, 7): table `athlete_notebook` (columns below), table `athlete_settings(athlete_id TEXT PK, level TEXT, overrides JSONB, calibration JSONB, updated_at)`, `chat_messages.seq BIGINT`, `chat_messages.kind TEXT`, `chat_messages.meta JSONB`, `chat_threads.extracted_seq BIGINT`.

- [ ] **Step 1: Write the migration**

```sql
-- Phase 1: athlete notebook, per-athlete settings, chat sequencing columns.
-- Run ONCE in the Supabase SQL editor. Safe to re-run (IF NOT EXISTS everywhere).
-- Take a pg_dump of chat_messages first (the seq backfill rewrites a column).

CREATE TABLE IF NOT EXISTS athlete_notebook (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id         TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  kind               TEXT NOT NULL CHECK (kind IN ('constraint','health','event','intent','preference')),
  summary            TEXT NOT NULL,
  starts_on          DATE,
  ends_on            DATE,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','resolved','expired')),
  resolved_at        TIMESTAMPTZ,
  priority           INTEGER NOT NULL DEFAULT 0,
  effects            JSONB NOT NULL DEFAULT '[]',
  tags               TEXT[] NOT NULL DEFAULT '{}',
  subtype            TEXT CHECK (subtype IN ('pain','illness','travel','work_family','equipment_weather','cycle','other')),
  severity           INTEGER CHECK (severity BETWEEN 0 AND 10),
  sport              TEXT,
  trend              TEXT CHECK (trend IN ('better','same','worse')),
  evidence           TEXT,
  source             TEXT NOT NULL DEFAULT 'chat' CHECK (source IN ('chat','ui','extractor','intervals_calendar','system')),
  source_thread_id   UUID,
  source_message_at  TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS athlete_notebook_athlete_status_idx
  ON athlete_notebook (athlete_id, status, ends_on);

-- Per-athlete settings: level + threshold overrides + learned calibration.
CREATE TABLE IF NOT EXISTS athlete_settings (
  athlete_id  TEXT PRIMARY KEY REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  level       TEXT NOT NULL DEFAULT 'intermediate' CHECK (level IN ('beginner','intermediate','advanced')),
  overrides   JSONB NOT NULL DEFAULT '{}',   -- { "<threshold key>": number }
  calibration JSONB NOT NULL DEFAULT '{}',   -- { "<threshold key>": { "value": number, "n": number } }
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Chat sequencing (used by the Phase 2 extractor watermark).
CREATE SEQUENCE IF NOT EXISTS chat_messages_seq;
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS seq  BIGINT,
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'chat' CHECK (kind IN ('chat','proactive')),
  ADD COLUMN IF NOT EXISTS meta JSONB NOT NULL DEFAULT '{}';

-- Deterministic backfill: order existing rows by (created_at, role, id), continuing after any existing seq.
WITH base AS (SELECT COALESCE(MAX(seq), 0) AS n FROM chat_messages),
ordered AS (
  SELECT id,
         ROW_NUMBER() OVER (
           ORDER BY created_at, CASE role WHEN 'user' THEN 0 WHEN 'assistant' THEN 1 ELSE 2 END, id
         ) AS rn
  FROM chat_messages
  WHERE seq IS NULL
)
UPDATE chat_messages m
SET seq = (SELECT n FROM base) + o.rn
FROM ordered o
WHERE m.id = o.id;

SELECT setval('chat_messages_seq', COALESCE((SELECT MAX(seq) FROM chat_messages), 0) + 1, false);
ALTER TABLE chat_messages ALTER COLUMN seq SET DEFAULT nextval('chat_messages_seq');
ALTER TABLE chat_messages ALTER COLUMN seq SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_seq_idx ON chat_messages (seq);

ALTER TABLE chat_threads
  ADD COLUMN IF NOT EXISTS extracted_seq BIGINT NOT NULL DEFAULT 0;
```

- [ ] **Step 2: Write the check script** (mirror `scripts/checkPhase0Schema.ts`)

```ts
// apps/backend/scripts/checkPhase1Schema.ts
// Verifies the Phase 1 migration was applied. Read-only: selects one row per column.
import "dotenv/config";
import { db } from "../db/client.js";

const CHECKS: [string, string][] = [
  ["athlete_notebook", "id"],
  ["athlete_notebook", "kind"],
  ["athlete_notebook", "effects"],
  ["athlete_notebook", "subtype"],
  ["athlete_notebook", "severity"],
  ["athlete_notebook", "source_thread_id"],
  ["athlete_settings", "level"],
  ["athlete_settings", "overrides"],
  ["athlete_settings", "calibration"],
  ["chat_messages", "seq"],
  ["chat_messages", "kind"],
  ["chat_messages", "meta"],
  ["chat_threads", "extracted_seq"],
];

let missing = 0;
for (const [table, column] of CHECKS) {
  const { error } = await db.from(table).select(column).limit(1);
  if (error) {
    missing++;
    console.log(`MISSING ${table}.${column}: ${error.message}`);
  } else {
    console.log(`ok      ${table}.${column}`);
  }
}
console.log(missing ? `\n${missing} column(s) missing — apply the migration.` : "\nAll Phase 1 columns present.");
process.exit(missing ? 1 : 0);
```

- [ ] **Step 3: Wire the script and mirror the schema**

In `apps/backend/package.json` add after `"check:schema"`: `"check:schema:p1": "tsx scripts/checkPhase1Schema.ts",`.
Append to `apps/backend/db/schema.sql` a comment block (same style as the Phase 0 mirror already there) that says: Phase 1 tables/columns live in `db/migrations/phase1_notebook_and_settings.sql` — `athlete_notebook`, `athlete_settings`, `chat_messages.seq/kind/meta`, `chat_threads.extracted_seq`.

- [ ] **Step 4: Verify (the check must report MISSING until the owner applies the migration)**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run && pnpm check:schema:p1`
Expected: tsc clean; 93 tests pass; `check:schema:p1` prints `MISSING …` lines and exits 1 (expected before the owner applies the migration — record the output, do not "fix" it).

- [ ] **Step 5: Commit**

```bash
git add apps/backend/db/migrations/phase1_notebook_and_settings.sql apps/backend/scripts/checkPhase1Schema.ts apps/backend/db/schema.sql apps/backend/package.json
git commit -m "$(cat <<'EOF'
feat(db): phase 1 migration (athlete_notebook, athlete_settings, chat seq/kind/meta, extracted_seq)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

**OWNER ACTION (after the task): apply `phase1_notebook_and_settings.sql` in the Supabase SQL editor, then run `pnpm check:schema:p1`.** Later tasks do not need it for unit tests.

---

### Task 2: Threshold registry and resolver (S1)

**Files:**
- Create: `apps/backend/settings/thresholds.ts`
- Test: `apps/backend/settings/thresholds.test.ts`

**Interfaces:**
- Produces:
  - `type Level = "beginner" | "intermediate" | "advanced"`
  - `interface AthleteSettings { level: Level; overrides: Record<string, number>; calibration: Record<string, { value: number; n: number }> }`
  - `const DEFAULT_SETTINGS: AthleteSettings` (`level: "intermediate"`, empty maps)
  - `type ThresholdKey = keyof typeof THRESHOLDS`
  - `function resolveThreshold(key: ThresholdKey, settings?: Partial<AthleteSettings>): { value: number; source: "override" | "calibration" | "level" | "default" }`
  - `function thresholdValue(key: ThresholdKey, settings?: Partial<AthleteSettings>): number`
- Registry keys added now (all used by Task 6/Task 7 code): `notebook.pain_stop_severity` (4, lower_is_safer), `notebook.pain_clear_severity` (2, lower_is_safer), `notebook.pain_clear_days` (2, higher_is_safer), `notebook.illness_return_days` (3, higher_is_safer; beginner 4), `notebook.illness_return_cap_fraction` (0.6, lower_is_safer), `notebook.health_evidence_min_severity` (4, lower_is_safer), `notebook.excused_days_checkin` (7; beginner 5).

- [ ] **Step 1: Write the failing test**

```ts
// apps/backend/settings/thresholds.test.ts
import { describe, it, expect } from "vitest";
import { resolveThreshold, thresholdValue, DEFAULT_SETTINGS } from "./thresholds.js";

describe("resolveThreshold", () => {
  it("falls back to the global default", () => {
    expect(resolveThreshold("notebook.excused_days_checkin", DEFAULT_SETTINGS)).toEqual({ value: 7, source: "default" });
  });

  it("uses the level default when the level defines one", () => {
    const beginner = resolveThreshold("notebook.excused_days_checkin", { level: "beginner" });
    const advanced = resolveThreshold("notebook.excused_days_checkin", { level: "advanced" });
    expect(beginner).toEqual({ value: 5, source: "level" });
    expect(advanced).toEqual({ value: 7, source: "default" });
  });

  it("applies precedence override > calibration > level > default for non-safety keys", () => {
    const base = { level: "beginner" as const };
    expect(thresholdValue("notebook.excused_days_checkin", { ...base, calibration: { "notebook.excused_days_checkin": { value: 9, n: 20 } } })).toBe(9);
    expect(
      resolveThreshold("notebook.excused_days_checkin", {
        ...base,
        overrides: { "notebook.excused_days_checkin": 11 },
        calibration: { "notebook.excused_days_checkin": { value: 9, n: 20 } },
      }),
    ).toEqual({ value: 11, source: "override" });
  });

  it("safety keys can only be tightened, never loosened (lower_is_safer)", () => {
    // default pain stop severity is 4; an override of 7 would loosen → ignored (stays at the level default)
    expect(resolveThreshold("notebook.pain_stop_severity", { overrides: { "notebook.pain_stop_severity": 7 } })).toEqual({
      value: 4,
      source: "default",
    });
    // an override of 3 tightens → accepted
    expect(resolveThreshold("notebook.pain_stop_severity", { overrides: { "notebook.pain_stop_severity": 3 } })).toEqual({
      value: 3,
      source: "override",
    });
  });

  it("safety keys can only be tightened (higher_is_safer)", () => {
    expect(thresholdValue("notebook.illness_return_days", { calibration: { "notebook.illness_return_days": { value: 1, n: 50 } } })).toBe(3);
    expect(thresholdValue("notebook.illness_return_days", { calibration: { "notebook.illness_return_days": { value: 5, n: 50 } } })).toBe(5);
  });

  it("tightening is measured against the level default, not the global default", () => {
    // beginner illness_return_days default is 4; an override of 3 would loosen relative to 4 → ignored
    expect(thresholdValue("notebook.illness_return_days", { level: "beginner", overrides: { "notebook.illness_return_days": 3 } })).toBe(4);
  });

  it("ignores non-finite overrides", () => {
    expect(thresholdValue("notebook.excused_days_checkin", { overrides: { "notebook.excused_days_checkin": Number.NaN } })).toBe(7);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/backend && npx vitest run settings/thresholds.test.ts`
Expected: FAIL (module not found: `./thresholds.js`).

- [ ] **Step 3: Implement**

```ts
// apps/backend/settings/thresholds.ts
// Pure. Every tunable number in the coaching system is a registry entry resolved per athlete:
// override → calibration → level default → global default. Code never reads a literal.
// Safety keys can only be tightened (never loosened) relative to the athlete's level default.
// NOTE: every safety default below is a PLACEHOLDER awaiting professional review (spec 3.16).

export type Level = "beginner" | "intermediate" | "advanced";

export interface AthleteSettings {
  level: Level;
  overrides: Record<string, number>;
  calibration: Record<string, { value: number; n: number }>;
}

export const DEFAULT_SETTINGS: AthleteSettings = { level: "intermediate", overrides: {}, calibration: {} };

interface ThresholdDef {
  default: number;
  levels?: Partial<Record<Level, number>>;
  /** Present on safety keys: which direction is the more conservative one. */
  safety?: "lower_is_safer" | "higher_is_safer";
}

export const THRESHOLDS = {
  // Pain: stop intensity at/above this 0–10 severity (or when worsening) for the affected sport.
  "notebook.pain_stop_severity": { default: 4, safety: "lower_is_safer" },
  // Pain: restriction lifts only once severity is at/below this…
  "notebook.pain_clear_severity": { default: 2, safety: "lower_is_safer" },
  // …and has stayed there this many days.
  "notebook.pain_clear_days": { default: 2, safety: "higher_is_safer" },
  // Illness: days after the illness ends/resolves with no intensity and a capped duration.
  "notebook.illness_return_days": { default: 3, levels: { beginner: 4 }, safety: "higher_is_safer" },
  // Illness return: duration cap as a fraction of what would otherwise be prescribed.
  "notebook.illness_return_cap_fraction": { default: 0.6, safety: "lower_is_safer" },
  // Health items at/above this severity need athlete-quoted evidence to be resolved by the LLM.
  "notebook.health_evidence_min_severity": { default: 4, safety: "lower_is_safer" },
  // More than this many excused days in a 4-week block prompts a check-in.
  "notebook.excused_days_checkin": { default: 7, levels: { beginner: 5 } },
} as const satisfies Record<string, ThresholdDef>;

export type ThresholdKey = keyof typeof THRESHOLDS;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function resolveThreshold(
  key: ThresholdKey,
  settings: Partial<AthleteSettings> = DEFAULT_SETTINGS,
): { value: number; source: "override" | "calibration" | "level" | "default" } {
  const def = THRESHOLDS[key] as ThresholdDef;
  const level = settings.level ?? "intermediate";
  const levelValue = def.levels?.[level];
  const base = levelValue ?? def.default;
  const baseSource: "level" | "default" = levelValue !== undefined ? "level" : "default";

  const candidates: { value: unknown; source: "override" | "calibration" }[] = [
    { value: settings.overrides?.[key], source: "override" },
    { value: settings.calibration?.[key]?.value, source: "calibration" },
  ];
  for (const c of candidates) {
    if (!isNum(c.value)) continue;
    if (def.safety === "lower_is_safer" && c.value > base) continue; // would loosen → ignore
    if (def.safety === "higher_is_safer" && c.value < base) continue; // would loosen → ignore
    return { value: c.value, source: c.source };
  }
  return { value: base, source: baseSource };
}

export function thresholdValue(key: ThresholdKey, settings?: Partial<AthleteSettings>): number {
  return resolveThreshold(key, settings).value;
}
```

- [ ] **Step 4: Run tests**

Run: `cd apps/backend && npx vitest run settings/thresholds.test.ts && npx tsc --noEmit -p .`
Expected: all pass, tsc clean. (If `satisfies` rejects the registry shape, fix the registry typing — do not weaken the tests.)

- [ ] **Step 5: Commit**

```bash
git add apps/backend/settings/thresholds.ts apps/backend/settings/thresholds.test.ts
git commit -m "$(cat <<'EOF'
feat(settings): per-athlete threshold registry with level defaults and tighten-only safety keys

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Settings loader glue

**Files:**
- Create: `apps/backend/settings/loadSettings.ts`

**Interfaces:**
- Consumes: `AthleteSettings`, `DEFAULT_SETTINGS`, `ThresholdKey`, `thresholdValue` (Task 2); table `athlete_settings` (Task 1).
- Produces: `loadAthleteSettings(athleteId: string): Promise<AthleteSettings>` (returns `DEFAULT_SETTINGS` when no row or the table is missing), `getThreshold(athleteId: string, key: ThresholdKey): Promise<number>`.

- [ ] **Step 1: Implement** (glue — imports `db`; no unit test; typecheck is the gate)

```ts
// apps/backend/settings/loadSettings.ts
import { db } from "../db/client.js";
import { DEFAULT_SETTINGS, thresholdValue, type AthleteSettings, type Level, type ThresholdKey } from "./thresholds.js";

const LEVELS: Level[] = ["beginner", "intermediate", "advanced"];

export async function loadAthleteSettings(athleteId: string): Promise<AthleteSettings> {
  const { data, error } = await db.from("athlete_settings").select("level, overrides, calibration").eq("athlete_id", athleteId).maybeSingle();
  // Missing row or missing table (migration not applied yet): behave as defaults.
  if (error || !data) return DEFAULT_SETTINGS;
  return {
    level: LEVELS.includes(data.level as Level) ? (data.level as Level) : "intermediate",
    overrides: (data.overrides ?? {}) as AthleteSettings["overrides"],
    calibration: (data.calibration ?? {}) as AthleteSettings["calibration"],
  };
}

export async function getThreshold(athleteId: string, key: ThresholdKey): Promise<number> {
  return thresholdValue(key, await loadAthleteSettings(athleteId));
}
```

- [ ] **Step 2: Verify**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run`
Expected: tsc clean; all tests pass (no new tests).

- [ ] **Step 3: Commit**

```bash
git add apps/backend/settings/loadSettings.ts
git commit -m "$(cat <<'EOF'
feat(settings): loadAthleteSettings and getThreshold glue

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Notebook types, zod schemas and row mapper

**Files:**
- Create: `apps/backend/agents/notebook/types.ts`, `apps/backend/agents/notebook/mapper.ts`
- Test: `apps/backend/agents/notebook/types.test.ts`, `apps/backend/agents/notebook/mapper.test.ts`

**Interfaces:**
- Consumes: `isIsoDate` from `../../utils/dates.js`; `SPORT_TYPES` from `@intervals/shared/validators`.
- Produces (used by Tasks 5, 6, 7):
  - constants `NOTEBOOK_KINDS`, `INTERRUPTION_SUBTYPES`, `NOTEBOOK_STATUSES`, `NOTEBOOK_SOURCES`, `RESTRICTABLE_INTENSITIES = ["moderate","hard"]`, `PRESCRIPTION_INTENSITIES = ["easy","moderate","hard"]`
  - `EffectSchema` (zod discriminated union on `type`: `unavailable` | `max_duration{minutes}` | `no_intensity{levels}` | `avoid_sport{sports}` | `planned_session{sport,durationMin,intensity}`), `type Effect`
  - `NewItemSchema` (zod) → `type NewNotebookItem`; `ItemPatchSchema` → `type NotebookItemPatch`; `NotebookOpSchema` → `type NotebookOp` (`add` | `update` | `resolve`)
  - `interface NotebookItem` (camelCase of the table: `id, athleteId, kind, summary, startsOn, endsOn, status, resolvedAt, priority, effects, tags, subtype, severity, sport, trend, evidence, source, sourceThreadId, sourceMessageAt, createdAt, updatedAt`)
  - `toNotebookRow(athleteId: string, item: NewNotebookItem): Record<string, unknown>`, `fromNotebookRow(r: Record<string, unknown>): NotebookItem`, `toNotebookPatchRow(patch: NotebookItemPatch): Record<string, unknown>`

- [ ] **Step 1: Write the failing tests**

```ts
// apps/backend/agents/notebook/types.test.ts
import { describe, it, expect } from "vitest";
import { EffectSchema, NewItemSchema, NotebookOpSchema } from "./types.js";

describe("EffectSchema", () => {
  it("accepts the five closed effects", () => {
    expect(EffectSchema.safeParse({ type: "unavailable" }).success).toBe(true);
    expect(EffectSchema.safeParse({ type: "max_duration", minutes: 45 }).success).toBe(true);
    expect(EffectSchema.safeParse({ type: "no_intensity", levels: ["hard"] }).success).toBe(true);
    expect(EffectSchema.safeParse({ type: "avoid_sport", sports: ["run"] }).success).toBe(true);
    expect(
      EffectSchema.safeParse({ type: "planned_session", sport: "bike", durationMin: 45, intensity: "easy" }).success,
    ).toBe(true);
  });
  it("rejects unknown effect types and out-of-range values", () => {
    expect(EffectSchema.safeParse({ type: "volume_scale", factor: 2 }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "max_duration", minutes: -1 }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "max_duration", minutes: 9999 }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "no_intensity", levels: [] }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "no_intensity", levels: ["easy"] }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "avoid_sport", sports: ["curling"] }).success).toBe(false);
  });
});

describe("NewItemSchema", () => {
  const base = { kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05" };
  it("accepts a minimal item and fills defaults", () => {
    const r = NewItemSchema.parse(base);
    expect(r.effects).toEqual([]);
    expect(r.tags).toEqual([]);
    expect(r.priority).toBe(0);
    expect(r.source).toBe("chat");
  });
  it("rejects bad dates, empty or oversized text, and bad severity", () => {
    expect(NewItemSchema.safeParse({ ...base, startsOn: "2026-02-30" }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, summary: "  " }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, summary: "x".repeat(281) }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, severity: 11 }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, kind: "memory" }).success).toBe(false);
  });
});

describe("NotebookOpSchema", () => {
  it("parses add / update / resolve", () => {
    expect(NotebookOpSchema.safeParse({ op: "add", item: { kind: "health", summary: "Sore knee", subtype: "pain", severity: 5 } }).success).toBe(true);
    expect(NotebookOpSchema.safeParse({ op: "update", id: "11111111-1111-4111-8111-111111111111", patch: { severity: 3 } }).success).toBe(true);
    expect(NotebookOpSchema.safeParse({ op: "resolve", id: "11111111-1111-4111-8111-111111111111", evidence: "knee is fine now" }).success).toBe(true);
  });
  it("rejects an update with an empty patch and a non-uuid id", () => {
    expect(NotebookOpSchema.safeParse({ op: "update", id: "11111111-1111-4111-8111-111111111111", patch: {} }).success).toBe(false);
    expect(NotebookOpSchema.safeParse({ op: "resolve", id: "abc" }).success).toBe(false);
  });
});
```

```ts
// apps/backend/agents/notebook/mapper.test.ts
import { describe, it, expect } from "vitest";
import { NewItemSchema } from "./types.js";
import { fromNotebookRow, toNotebookRow, toNotebookPatchRow } from "./mapper.js";

describe("notebook mapper", () => {
  const item = NewItemSchema.parse({
    kind: "health",
    summary: "Sore knee",
    subtype: "pain",
    severity: 5,
    sport: "run",
    startsOn: "2026-12-01",
    effects: [{ type: "no_intensity", levels: ["hard"] }],
    tags: ["knee"],
  });

  it("maps a new item to a snake_case row without id/timestamps", () => {
    const row = toNotebookRow("ath1", item);
    expect(row).toMatchObject({
      athlete_id: "ath1",
      kind: "health",
      summary: "Sore knee",
      subtype: "pain",
      severity: 5,
      sport: "run",
      starts_on: "2026-12-01",
      ends_on: null,
      status: "active",
      source: "chat",
      tags: ["knee"],
    });
    expect(row).not.toHaveProperty("id");
    expect(row).not.toHaveProperty("created_at");
  });

  it("round-trips a stored row to the camelCase item", () => {
    const stored = { ...toNotebookRow("ath1", item), id: "id1", created_at: "2026-12-01T08:00:00Z", updated_at: "2026-12-01T08:00:00Z", resolved_at: null };
    const back = fromNotebookRow(stored);
    expect(back).toMatchObject({ id: "id1", athleteId: "ath1", kind: "health", severity: 5, sport: "run", startsOn: "2026-12-01", endsOn: null, status: "active" });
    expect(back.effects).toEqual([{ type: "no_intensity", levels: ["hard"] }]);
  });

  it("tolerates nulls and missing arrays from the database", () => {
    const back = fromNotebookRow({ id: "x", athlete_id: "a", kind: "intent", summary: "s", status: "active", created_at: "t", updated_at: "t" });
    expect(back.effects).toEqual([]);
    expect(back.tags).toEqual([]);
    expect(back.severity).toBeNull();
  });

  it("maps only the provided patch fields", () => {
    expect(toNotebookPatchRow({ severity: 3, endsOn: "2026-12-10" })).toEqual({ severity: 3, ends_on: "2026-12-10" });
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/backend && npx vitest run agents/notebook/types.test.ts agents/notebook/mapper.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `types.ts`**

```ts
// apps/backend/agents/notebook/types.ts
import { z } from "zod";
import { isIsoDate } from "../../utils/dates.js";

export const NOTEBOOK_KINDS = ["constraint", "health", "event", "intent", "preference"] as const;
export const INTERRUPTION_SUBTYPES = ["pain", "illness", "travel", "work_family", "equipment_weather", "cycle", "other"] as const;
export const NOTEBOOK_STATUSES = ["active", "resolved", "expired"] as const;
export const NOTEBOOK_SOURCES = ["chat", "ui", "extractor", "intervals_calendar", "system"] as const;
export const RESTRICTABLE_INTENSITIES = ["moderate", "hard"] as const;
export const PRESCRIPTION_INTENSITIES = ["easy", "moderate", "hard"] as const;
const SPORTS = ["bike", "run", "swim", "strength", "other"] as const;

export const EffectSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("unavailable") }),
  z.object({ type: z.literal("max_duration"), minutes: z.number().int().min(0).max(600) }),
  z.object({ type: z.literal("no_intensity"), levels: z.array(z.enum(RESTRICTABLE_INTENSITIES)).min(1) }),
  z.object({ type: z.literal("avoid_sport"), sports: z.array(z.enum(SPORTS)).min(1) }),
  z.object({
    type: z.literal("planned_session"),
    sport: z.enum(SPORTS),
    durationMin: z.number().int().min(1).max(600),
    intensity: z.enum(PRESCRIPTION_INTENSITIES),
  }),
]);
export type Effect = z.infer<typeof EffectSchema>;

const isoDate = z.string().refine(isIsoDate, "must be a real YYYY-MM-DD date");
const summary = z.string().trim().min(1).max(280);

const itemFields = {
  kind: z.enum(NOTEBOOK_KINDS),
  summary,
  startsOn: isoDate.nullable().optional(),
  endsOn: isoDate.nullable().optional(),
  priority: z.number().int().min(0).max(10).default(0),
  effects: z.array(EffectSchema).max(8).default([]),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  subtype: z.enum(INTERRUPTION_SUBTYPES).nullable().optional(),
  severity: z.number().int().min(0).max(10).nullable().optional(),
  sport: z.enum(SPORTS).nullable().optional(),
  trend: z.enum(["better", "same", "worse"]).nullable().optional(),
  evidence: z.string().trim().max(500).nullable().optional(),
  source: z.enum(NOTEBOOK_SOURCES).default("chat"),
  sourceThreadId: z.string().uuid().nullable().optional(),
  sourceMessageAt: z.string().nullable().optional(),
};
export const NewItemSchema = z.object(itemFields);
export type NewNotebookItem = z.infer<typeof NewItemSchema>;

export const ItemPatchSchema = z
  .object({
    summary,
    startsOn: isoDate.nullable(),
    endsOn: isoDate.nullable(),
    priority: itemFields.priority,
    effects: itemFields.effects,
    tags: itemFields.tags,
    severity: z.number().int().min(0).max(10).nullable(),
    trend: z.enum(["better", "same", "worse"]).nullable(),
    evidence: itemFields.evidence,
  })
  .partial();
export type NotebookItemPatch = z.infer<typeof ItemPatchSchema>;

export const NotebookOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), item: NewItemSchema }),
  z.object({
    op: z.literal("update"),
    id: z.string().uuid(),
    patch: ItemPatchSchema.refine((p) => Object.keys(p).length > 0, "patch must change something"),
  }),
  z.object({ op: z.literal("resolve"), id: z.string().uuid(), evidence: z.string().trim().max(500).optional() }),
]);
export type NotebookOp = z.infer<typeof NotebookOpSchema>;

export interface NotebookItem {
  id: string;
  athleteId: string;
  kind: (typeof NOTEBOOK_KINDS)[number];
  summary: string;
  startsOn: string | null;
  endsOn: string | null;
  status: (typeof NOTEBOOK_STATUSES)[number];
  resolvedAt: string | null;
  priority: number;
  effects: Effect[];
  tags: string[];
  subtype: (typeof INTERRUPTION_SUBTYPES)[number] | null;
  severity: number | null;
  sport: (typeof SPORTS)[number] | null;
  trend: "better" | "same" | "worse" | null;
  evidence: string | null;
  source: (typeof NOTEBOOK_SOURCES)[number];
  sourceThreadId: string | null;
  sourceMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
}
```

- [ ] **Step 4: Implement `mapper.ts`**

```ts
// apps/backend/agents/notebook/mapper.ts
import type { NewNotebookItem, NotebookItem, NotebookItemPatch } from "./types.js";

export function toNotebookRow(athleteId: string, item: NewNotebookItem): Record<string, unknown> {
  return {
    athlete_id: athleteId,
    kind: item.kind,
    summary: item.summary,
    starts_on: item.startsOn ?? null,
    ends_on: item.endsOn ?? null,
    status: "active",
    priority: item.priority,
    effects: item.effects,
    tags: item.tags,
    subtype: item.subtype ?? null,
    severity: item.severity ?? null,
    sport: item.sport ?? null,
    trend: item.trend ?? null,
    evidence: item.evidence ?? null,
    source: item.source,
    source_thread_id: item.sourceThreadId ?? null,
    source_message_at: item.sourceMessageAt ?? null,
  };
}

const PATCH_COLUMNS: Record<keyof NotebookItemPatch, string> = {
  summary: "summary",
  startsOn: "starts_on",
  endsOn: "ends_on",
  priority: "priority",
  effects: "effects",
  tags: "tags",
  severity: "severity",
  trend: "trend",
  evidence: "evidence",
};

export function toNotebookPatchRow(patch: NotebookItemPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, col] of Object.entries(PATCH_COLUMNS) as [keyof NotebookItemPatch, string][]) {
    if (patch[k] !== undefined) out[col] = patch[k];
  }
  return out;
}

export function fromNotebookRow(r: Record<string, unknown>): NotebookItem {
  return {
    id: r.id as string,
    athleteId: r.athlete_id as string,
    kind: r.kind as NotebookItem["kind"],
    summary: r.summary as string,
    startsOn: (r.starts_on as string | null) ?? null,
    endsOn: (r.ends_on as string | null) ?? null,
    status: r.status as NotebookItem["status"],
    resolvedAt: (r.resolved_at as string | null) ?? null,
    priority: (r.priority as number | null) ?? 0,
    effects: (r.effects as NotebookItem["effects"] | null) ?? [],
    tags: (r.tags as string[] | null) ?? [],
    subtype: (r.subtype as NotebookItem["subtype"]) ?? null,
    severity: (r.severity as number | null) ?? null,
    sport: (r.sport as NotebookItem["sport"]) ?? null,
    trend: (r.trend as NotebookItem["trend"]) ?? null,
    evidence: (r.evidence as string | null) ?? null,
    source: ((r.source as NotebookItem["source"] | undefined) ?? "chat"),
    sourceThreadId: (r.source_thread_id as string | null) ?? null,
    sourceMessageAt: (r.source_message_at as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}
```

- [ ] **Step 5: Run tests, typecheck, commit**

Run: `cd apps/backend && npx vitest run agents/notebook && npx tsc --noEmit -p .`
Expected: pass; tsc clean.

```bash
git add apps/backend/agents/notebook/types.ts apps/backend/agents/notebook/mapper.ts apps/backend/agents/notebook/types.test.ts apps/backend/agents/notebook/mapper.test.ts
git commit -m "$(cat <<'EOF'
feat(notebook): zod schemas (closed effects vocabulary), item types and row mapper

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: `planNotebookOps` — pure validation, dedupe, evidence rule, expiry

**Files:**
- Create: `apps/backend/agents/notebook/ops.ts`
- Test: `apps/backend/agents/notebook/ops.test.ts`

**Interfaces:**
- Consumes: `NotebookItem`, `NotebookOp`, `NotebookOpSchema`, `NewNotebookItem`, `NotebookItemPatch` (Task 4); `isIsoDate`, `addDays` from `../../utils/dates.js`.
- Produces (Task 7 uses these):
  ```ts
  export type Actor = "athlete_ui" | "llm";
  export interface OpsContext {
    today: string;                    // athlete-local YYYY-MM-DD
    actor: Actor;
    athleteMessages: string[];        // verbatim athlete-authored messages available as evidence sources
    evidenceMinSeverity: number;      // from getThreshold("notebook.health_evidence_min_severity")
  }
  export type PlannedChange =
    | { type: "insert"; item: NewNotebookItem }
    | { type: "update"; id: string; patch: NotebookItemPatch }
    | { type: "resolve"; id: string; evidence: string | null };
  export interface RejectedOp { index: number; reason: "invalid" | "unknown_id" | "not_active" | "duplicate" | "bad_dates" | "evidence_required"; detail?: string; existingId?: string }
  export function planNotebookOps(existing: NotebookItem[], ops: unknown[], ctx: OpsContext): { changes: { index: number; change: PlannedChange }[]; rejected: RejectedOp[] }
  export function expiredItemIds(items: NotebookItem[], today: string): string[]
  ```
- Rules (binding, from spec 3.3):
  1. Each op is parsed with `NotebookOpSchema`; failure → `invalid`.
  2. `add`: dates sane — `startsOn <= endsOn` when both set, both within `[today − 400 days, today + 800 days]`, else `bad_dates`. Dedupe against **active** items of the same kind: same normalised summary (lowercase, collapsed whitespace, punctuation stripped) **and** overlapping date ranges (null end = open-ended, null start = unbounded) → `duplicate` with `existingId`.
  3. `update`: id must exist (`unknown_id`) and be active (`not_active`); resulting dates must still be sane (`bad_dates`). For a **health** item whose current severity ≥ `evidenceMinSeverity`, an actor `llm` may not change `effects`, `endsOn`, or lower `severity` unless it supplies `patch.evidence` that passes the evidence check (`evidence_required` otherwise). The actor `athlete_ui` is exempt.
  4. `resolve`: id must exist (`unknown_id`) and be active (`not_active`). For a **health** item with severity ≥ `evidenceMinSeverity` (null severity counts as 0), actor `llm` requires `evidence` that is a **verbatim (case/whitespace-insensitive) substring of one of `ctx.athleteMessages`**; else `evidence_required`. `athlete_ui` is exempt.
  5. Ops in the same batch see the effects of earlier ops in the batch for the dedupe check only (two identical adds in one batch → second is `duplicate`).
  6. `expiredItemIds`: active items with `endsOn < today`, **excluding** health items (they are cleared only by the athlete).

- [ ] **Step 1: Write the failing test**

```ts
// apps/backend/agents/notebook/ops.test.ts
import { describe, it, expect } from "vitest";
import { planNotebookOps, expiredItemIds, type OpsContext } from "./ops.js";
import type { NotebookItem } from "./types.js";

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const ctx: OpsContext = { today: "2026-12-01", actor: "llm", athleteMessages: ["my knee is fine now, no pain at all"], evidenceMinSeverity: 4 };

const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: ID1, athleteId: "a", kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05",
  status: "active", resolvedAt: null, priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null,
  trend: null, evidence: null, source: "chat", sourceThreadId: null, sourceMessageAt: null, createdAt: "t", updatedAt: "t", ...o,
});
const add = (o: Record<string, unknown>) => ({ op: "add", item: { kind: "constraint", summary: "Dentist", startsOn: "2026-12-02", endsOn: "2026-12-02", ...o } });

describe("planNotebookOps: add", () => {
  it("plans an insert for a valid item", () => {
    const r = planNotebookOps([], [add({})], ctx);
    expect(r.rejected).toEqual([]);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0].change).toMatchObject({ type: "insert", item: { summary: "Dentist" } });
  });
  it("rejects invalid ops and bad dates", () => {
    expect(planNotebookOps([], [{ op: "add", item: { kind: "nope" } }], ctx).rejected[0].reason).toBe("invalid");
    expect(planNotebookOps([], [add({ startsOn: "2026-12-10", endsOn: "2026-12-05" })], ctx).rejected[0].reason).toBe("bad_dates");
    expect(planNotebookOps([], [add({ endsOn: "2031-01-01" })], ctx).rejected[0].reason).toBe("bad_dates");
    expect(planNotebookOps([], [add({ startsOn: "2020-01-01", endsOn: null })], ctx).rejected[0].reason).toBe("bad_dates");
  });
  it("rejects a duplicate of an active item with the same normalised text and overlapping dates", () => {
    const existing = [item({ summary: "Away for work!" })];
    const r = planNotebookOps(existing, [add({ summary: "  away FOR work ", startsOn: "2026-12-04", endsOn: "2026-12-06" })], ctx);
    expect(r.rejected[0]).toMatchObject({ reason: "duplicate", existingId: ID1 });
  });
  it("does not dedupe against non-overlapping, different-kind, or inactive items", () => {
    const sameText = { summary: "Away for work", startsOn: "2026-12-20", endsOn: "2026-12-22" };
    expect(planNotebookOps([item({})], [add(sameText)], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([item({})], [add({ ...sameText, startsOn: "2026-12-04", endsOn: "2026-12-04", kind: "event" })], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([item({ status: "resolved" })], [add({ summary: "Away for work", startsOn: "2026-12-04", endsOn: "2026-12-04" })], ctx).changes).toHaveLength(1);
  });
  it("dedupes within the same batch", () => {
    const r = planNotebookOps([], [add({}), add({})], ctx);
    expect(r.changes).toHaveLength(1);
    expect(r.rejected[0]).toMatchObject({ index: 1, reason: "duplicate" });
  });
});

describe("planNotebookOps: update", () => {
  it("rejects unknown and inactive ids", () => {
    expect(planNotebookOps([], [{ op: "update", id: ID1, patch: { priority: 2 } }], ctx).rejected[0].reason).toBe("unknown_id");
    expect(planNotebookOps([item({ status: "resolved" })], [{ op: "update", id: ID1, patch: { priority: 2 } }], ctx).rejected[0].reason).toBe("not_active");
  });
  it("plans a patch and re-checks date sanity on the merged dates", () => {
    expect(planNotebookOps([item({})], [{ op: "update", id: ID1, patch: { endsOn: "2026-12-09" } }], ctx).changes[0].change).toEqual({ type: "update", id: ID1, patch: { endsOn: "2026-12-09" } });
    expect(planNotebookOps([item({})], [{ op: "update", id: ID1, patch: { endsOn: "2026-12-01" } }], ctx).rejected[0].reason).toBe("bad_dates");
  });
  it("blocks an LLM from loosening a significant health item without evidence, but allows the athlete UI", () => {
    const knee = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null, effects: [{ type: "no_intensity", levels: ["hard"] }] });
    const loosen = { op: "update", id: ID1, patch: { effects: [], severity: 1 } };
    expect(planNotebookOps([knee], [loosen], ctx).rejected[0].reason).toBe("evidence_required");
    expect(planNotebookOps([knee], [loosen], { ...ctx, actor: "athlete_ui" }).changes).toHaveLength(1);
    // tightening or unrelated edits are fine for the LLM
    expect(planNotebookOps([knee], [{ op: "update", id: ID1, patch: { priority: 3 } }], ctx).changes).toHaveLength(1);
    expect(
      planNotebookOps([knee], [{ op: "update", id: ID1, patch: { effects: [{ type: "avoid_sport", sports: ["run"] }, { type: "no_intensity", levels: ["hard"] }] } }], ctx),
    ).toMatchObject({ rejected: [{ reason: "evidence_required" }] }); // changing effects at all needs evidence for a significant health item
  });
});

describe("planNotebookOps: resolve", () => {
  const knee = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null });
  it("requires verbatim athlete evidence to resolve a significant health item (LLM)", () => {
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1 }], ctx).rejected[0].reason).toBe("evidence_required");
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: "feeling great" }], ctx).rejected[0].reason).toBe("evidence_required");
    const ok = planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: "My knee is   FINE now" }], ctx);
    expect(ok.rejected).toEqual([]);
    expect(ok.changes[0].change).toEqual({ type: "resolve", id: ID1, evidence: "My knee is   FINE now" });
  });
  it("lets the athlete UI resolve without evidence, and non-health or mild items resolve freely", () => {
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1 }], { ...ctx, actor: "athlete_ui" }).changes).toHaveLength(1);
    expect(planNotebookOps([item({})], [{ op: "resolve", id: ID1 }], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([item({ kind: "health", severity: 2 })], [{ op: "resolve", id: ID1 }], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([item({ kind: "health", severity: null })], [{ op: "resolve", id: ID1 }], ctx).changes).toHaveLength(1);
  });
  it("rejects unknown and already-resolved ids; respects a lower evidence threshold", () => {
    expect(planNotebookOps([], [{ op: "resolve", id: ID2 }], ctx).rejected[0].reason).toBe("unknown_id");
    expect(planNotebookOps([item({ status: "resolved" })], [{ op: "resolve", id: ID1 }], ctx).rejected[0].reason).toBe("not_active");
    const mild = item({ kind: "health", severity: 3 });
    expect(planNotebookOps([mild], [{ op: "resolve", id: ID1 }], { ...ctx, evidenceMinSeverity: 3 }).rejected[0].reason).toBe("evidence_required");
  });
});

describe("expiredItemIds", () => {
  it("expires active non-health items whose end date has passed, never health items", () => {
    const items = [
      item({ id: "a", endsOn: "2026-11-30" }),
      item({ id: "b", endsOn: "2026-12-01" }),
      item({ id: "c", endsOn: null }),
      item({ id: "d", kind: "health", endsOn: "2026-11-01" }),
      item({ id: "e", endsOn: "2026-11-01", status: "resolved" }),
    ];
    expect(expiredItemIds(items, "2026-12-01")).toEqual(["a"]);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/backend && npx vitest run agents/notebook/ops.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement**

```ts
// apps/backend/agents/notebook/ops.ts
// Pure planning of notebook writes. The glue (store.ts) applies the returned changes; nothing else writes the notebook.
import { addDays } from "../../utils/dates.js";
import { NotebookOpSchema, type NewNotebookItem, type NotebookItem, type NotebookItemPatch } from "./types.js";

export type Actor = "athlete_ui" | "llm";

export interface OpsContext {
  today: string;
  actor: Actor;
  athleteMessages: string[];
  evidenceMinSeverity: number;
}

export type PlannedChange =
  | { type: "insert"; item: NewNotebookItem }
  | { type: "update"; id: string; patch: NotebookItemPatch }
  | { type: "resolve"; id: string; evidence: string | null };

export interface RejectedOp {
  index: number;
  reason: "invalid" | "unknown_id" | "not_active" | "duplicate" | "bad_dates" | "evidence_required";
  detail?: string;
  existingId?: string;
}

const PAST_LIMIT_DAYS = 400;
const FUTURE_LIMIT_DAYS = 800;

const normText = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();

function datesSane(startsOn: string | null | undefined, endsOn: string | null | undefined, today: string): boolean {
  const lo = addDays(today, -PAST_LIMIT_DAYS);
  const hi = addDays(today, FUTURE_LIMIT_DAYS);
  for (const d of [startsOn, endsOn]) if (d && (d < lo || d > hi)) return false;
  if (startsOn && endsOn && startsOn > endsOn) return false;
  return true;
}

/** Inclusive range overlap; null start = unbounded past, null end = open-ended. */
function overlaps(aS: string | null | undefined, aE: string | null | undefined, bS: string | null | undefined, bE: string | null | undefined): boolean {
  const aEnd = aE ?? "9999-12-31";
  const bEnd = bE ?? "9999-12-31";
  const aStart = aS ?? "0000-01-01";
  const bStart = bS ?? "0000-01-01";
  return aStart <= bEnd && bStart <= aEnd;
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

function evidenceQuoted(evidence: string | null | undefined, messages: string[]): boolean {
  if (!evidence || !squash(evidence)) return false;
  const needle = squash(evidence);
  return messages.some((m) => squash(m).includes(needle));
}

const significantHealth = (it: NotebookItem, minSeverity: number) => it.kind === "health" && (it.severity ?? 0) >= minSeverity;

export function planNotebookOps(
  existing: NotebookItem[],
  ops: unknown[],
  ctx: OpsContext,
): { changes: { index: number; change: PlannedChange }[]; rejected: RejectedOp[] } {
  const changes: { index: number; change: PlannedChange }[] = [];
  const rejected: RejectedOp[] = [];
  const byId = new Map(existing.map((i) => [i.id, i]));
  // Items added earlier in this batch participate in dedupe only.
  const batchAdds: NewNotebookItem[] = [];

  ops.forEach((raw, index) => {
    const parsed = NotebookOpSchema.safeParse(raw);
    if (!parsed.success) {
      rejected.push({ index, reason: "invalid", detail: parsed.error.issues[0]?.message });
      return;
    }
    const op = parsed.data;

    if (op.op === "add") {
      const it = op.item;
      if (!datesSane(it.startsOn, it.endsOn, ctx.today)) {
        rejected.push({ index, reason: "bad_dates" });
        return;
      }
      const text = normText(it.summary);
      const dupExisting = existing.find(
        (e) => e.status === "active" && e.kind === it.kind && normText(e.summary) === text && overlaps(e.startsOn, e.endsOn, it.startsOn, it.endsOn),
      );
      if (dupExisting) {
        rejected.push({ index, reason: "duplicate", existingId: dupExisting.id });
        return;
      }
      if (batchAdds.some((b) => b.kind === it.kind && normText(b.summary) === text && overlaps(b.startsOn, b.endsOn, it.startsOn, it.endsOn))) {
        rejected.push({ index, reason: "duplicate" });
        return;
      }
      batchAdds.push(it);
      changes.push({ index, change: { type: "insert", item: it } });
      return;
    }

    const target = byId.get(op.id);
    if (!target) {
      rejected.push({ index, reason: "unknown_id" });
      return;
    }
    if (target.status !== "active") {
      rejected.push({ index, reason: "not_active" });
      return;
    }

    if (op.op === "update") {
      const patch = op.patch;
      const startsOn = patch.startsOn !== undefined ? patch.startsOn : target.startsOn;
      const endsOn = patch.endsOn !== undefined ? patch.endsOn : target.endsOn;
      if (!datesSane(startsOn, endsOn, ctx.today)) {
        rejected.push({ index, reason: "bad_dates" });
        return;
      }
      if (ctx.actor === "llm" && significantHealth(target, ctx.evidenceMinSeverity)) {
        const touchesSafety =
          patch.effects !== undefined ||
          patch.endsOn !== undefined ||
          (patch.severity !== undefined && (patch.severity ?? 0) < (target.severity ?? 0));
        if (touchesSafety && !evidenceQuoted(patch.evidence, ctx.athleteMessages)) {
          rejected.push({ index, reason: "evidence_required" });
          return;
        }
      }
      changes.push({ index, change: { type: "update", id: target.id, patch } });
      return;
    }

    // resolve
    if (ctx.actor === "llm" && significantHealth(target, ctx.evidenceMinSeverity) && !evidenceQuoted(op.evidence, ctx.athleteMessages)) {
      rejected.push({ index, reason: "evidence_required" });
      return;
    }
    changes.push({ index, change: { type: "resolve", id: target.id, evidence: op.evidence ?? null } });
  });

  return { changes, rejected };
}

/** Active, non-health items whose end date is before `today`. Health items are cleared only by the athlete. */
export function expiredItemIds(items: NotebookItem[], today: string): string[] {
  return items.filter((i) => i.status === "active" && i.kind !== "health" && i.endsOn !== null && i.endsOn < today).map((i) => i.id);
}
```

- [ ] **Step 4: Run tests, typecheck, commit**

Run: `cd apps/backend && npx vitest run agents/notebook/ops.test.ts && npx tsc --noEmit -p .`
Expected: pass; tsc clean. (If a test in Step 1 contradicts a binding rule above, fix the code to follow the rules, not the other way round; report any contradiction.)

```bash
git add apps/backend/agents/notebook/ops.ts apps/backend/agents/notebook/ops.test.ts
git commit -m "$(cat <<'EOF'
feat(notebook): planNotebookOps (validation, dedupe, date sanity, health evidence rule) and expiry

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: `resolveDayEffects` — applicable items, pain/illness rules, excused days

**Files:**
- Create: `apps/backend/agents/notebook/effects.ts`
- Test: `apps/backend/agents/notebook/effects.test.ts`

**Interfaces:**
- Consumes: `NotebookItem`, `Effect`, `RESTRICTABLE_INTENSITIES`, `INTERRUPTION_SUBTYPES` (Task 4); `addDays` (utils/dates).
- Produces (Phase 3b consumes `resolveDayEffects`; Task 8 consumes `excusedDates`):
  ```ts
  export interface EffectThresholds { painStopSeverity: number; painClearSeverity: number; painClearDays: number; illnessReturnDays: number; illnessReturnCapFraction: number }
  export interface DayEffects {
    unavailable: boolean;
    maxDurationMin: number | null;        // strictest explicit cap
    durationFractionCap: number | null;   // fraction of the otherwise-prescribed duration (illness return)
    noIntensity: ("moderate" | "hard")[]; // applies to every sport
    sportRestrictions: Record<string, ("moderate" | "hard")[]>; // intensity bans for one sport (e.g. pain)
    avoidSports: string[];
    plannedSessions: { sport: string; durationMin: number; intensity: "easy"|"moderate"|"hard"; itemId: string }[];
    reasons: { itemId: string; summary: string }[];
  }
  export function applicableItems(items: NotebookItem[], date: string): NotebookItem[]
  export function resolveDayEffects(items: NotebookItem[], date: string, th: EffectThresholds): DayEffects
  export function excusedDates(items: NotebookItem[], from: string, to: string): Set<string>
  ```
- Rules (binding, spec 3.3 / 3.11):
  1. **Applicable** on `date`: `status === "active"`, `startsOn` null or ≤ date, `endsOn` null or ≥ date.
  2. Explicit effects of applicable items combine strictest-wins: `unavailable` OR; `maxDurationMin` = min of all `max_duration`; `noIntensity` = union of `no_intensity.levels`; `avoidSports` = union; `plannedSessions` collected (with `itemId`). `reasons` lists each item that contributed (once per item).
  3. **Pain** (`subtype === "pain"`, applicable): restricts intensity (`["moderate","hard"]`) for the item's `sport` when set (into `sportRestrictions[sport]`), else globally (`noIntensity`), when `(severity ?? 0) >= painStopSeverity` OR `trend === "worse"`. It keeps restricting unless severity is `<= painClearSeverity` AND the item's `updatedAt` date is at least `painClearDays` before `date` (i.e. it has been at the clear level and unchanged for that long — proxy for "≤2/10 for N consecutive days", documented in the code comment). Soreness is not pain: a pain item with `severity` below `painStopSeverity`, not worsening, restricts nothing.
  4. **Illness return ramp:** an item with `subtype === "illness"` or tag `"illness"` that is **not applicable** because it ended/resolved, restricts the day if the end day (`endsOn`, or the date part of `resolvedAt`) is before `date` and `date <= addDays(end, illnessReturnDays)`: `noIntensity = ["moderate","hard"]` and `durationFractionCap = illnessReturnCapFraction` (min across items). Items still applicable and tagged illness are covered by their own effects (the ramp applies only after they end). Status `resolved` or `expired` items are considered for the ramp; `active` items past their `endsOn` are too.
  5. **Excused dates:** `excusedDates(items, from, to)` returns dates in `[from, to]` covered by an item (any status except `expired`-by-error is irrelevant — use status `active` or `resolved` whose range covers the date and, for resolved items, only up to `resolvedAt`'s date) with `subtype` in `INTERRUPTION_SUBTYPES` **excluding `cycle`**. Items with a null `startsOn` use `createdAt`'s date as start; null `endsOn` with status `active` run through `to`, with status `resolved` end at the resolved date.

- [ ] **Step 1: Write the failing test**

```ts
// apps/backend/agents/notebook/effects.test.ts
import { describe, it, expect } from "vitest";
import { applicableItems, resolveDayEffects, excusedDates, type EffectThresholds } from "./effects.js";
import type { NotebookItem } from "./types.js";

const th: EffectThresholds = { painStopSeverity: 4, painClearSeverity: 2, painClearDays: 2, illnessReturnDays: 3, illnessReturnCapFraction: 0.6 };
const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: "i1", athleteId: "a", kind: "constraint", summary: "s", startsOn: null, endsOn: null, status: "active", resolvedAt: null,
  priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null, source: "chat",
  sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-11-01T08:00:00Z", updatedAt: "2026-11-01T08:00:00Z", ...o,
});

describe("applicableItems", () => {
  it("filters by status and date window (null bounds are open)", () => {
    const items = [
      item({ id: "a", startsOn: "2026-12-01", endsOn: "2026-12-03" }),
      item({ id: "b", startsOn: "2026-12-04" }),
      item({ id: "c", endsOn: "2026-11-30" }),
      item({ id: "d" }),
      item({ id: "e", status: "resolved" }),
    ];
    expect(applicableItems(items, "2026-12-02").map((i) => i.id)).toEqual(["a", "d"]);
  });
});

describe("resolveDayEffects: explicit effects", () => {
  it("combines strictest-wins", () => {
    const items = [
      item({ id: "a", summary: "travel", effects: [{ type: "max_duration", minutes: 60 }, { type: "avoid_sport", sports: ["swim"] }] }),
      item({ id: "b", summary: "tired", effects: [{ type: "max_duration", minutes: 45 }, { type: "no_intensity", levels: ["hard"] }] }),
      item({ id: "c", summary: "plan", effects: [{ type: "planned_session", sport: "bike", durationMin: 45, intensity: "easy" }] }),
      item({ id: "d", summary: "off", effects: [{ type: "unavailable" }], startsOn: "2026-12-09" }),
    ];
    const r = resolveDayEffects(items, "2026-12-02", th);
    expect(r.unavailable).toBe(false);
    expect(r.maxDurationMin).toBe(45);
    expect(r.noIntensity).toEqual(["hard"]);
    expect(r.avoidSports).toEqual(["swim"]);
    expect(r.plannedSessions).toEqual([{ sport: "bike", durationMin: 45, intensity: "easy", itemId: "c" }]);
    expect(r.reasons.map((x) => x.itemId).sort()).toEqual(["a", "b", "c"]);
    expect(resolveDayEffects(items, "2026-12-09", th).unavailable).toBe(true);
  });
  it("returns an empty result with no items", () => {
    expect(resolveDayEffects([], "2026-12-02", th)).toEqual({
      unavailable: false, maxDurationMin: null, durationFractionCap: null, noIntensity: [], sportRestrictions: {}, avoidSports: [], plannedSessions: [], reasons: [],
    });
  });
});

describe("resolveDayEffects: pain", () => {
  const pain = (o: Partial<NotebookItem>) => item({ kind: "health", subtype: "pain", summary: "knee", sport: "run", ...o });
  it("bans intensity for the affected sport at/above the stop severity, or when worsening", () => {
    expect(resolveDayEffects([pain({ severity: 4 })], "2026-12-02", th).sportRestrictions).toEqual({ run: ["moderate", "hard"] });
    expect(resolveDayEffects([pain({ severity: 2, trend: "worse" })], "2026-12-02", th).sportRestrictions).toEqual({ run: ["moderate", "hard"] });
  });
  it("applies globally when the pain item has no sport", () => {
    expect(resolveDayEffects([pain({ severity: 5, sport: null })], "2026-12-02", th).noIntensity).toEqual(["moderate", "hard"]);
  });
  it("soreness (below stop severity, not worsening) restricts nothing", () => {
    const r = resolveDayEffects([pain({ severity: 3, trend: "same" })], "2026-12-02", th);
    expect(r.sportRestrictions).toEqual({});
    expect(r.noIntensity).toEqual([]);
  });
  it("lifts only after being at the clear level and unchanged for painClearDays", () => {
    const base = { severity: 2, trend: "better" as const, updatedAt: "2026-11-30T09:00:00Z" };
    // updated 2 days before 2026-12-02 → clear
    expect(resolveDayEffects([pain({ ...base })], "2026-12-02", th).sportRestrictions).toEqual({});
    // updated yesterday → still restricting only if it also meets a stop condition; severity 2 does not → nothing anyway
    // but a previously-high item updated to 2 yesterday must still hold: model that with worse trend flag removed and severity at the stop level
    expect(resolveDayEffects([pain({ severity: 4, updatedAt: "2026-12-01T09:00:00Z" })], "2026-12-02", th).sportRestrictions).toEqual({ run: ["moderate", "hard"] });
  });
});

describe("resolveDayEffects: illness return ramp", () => {
  const ill = (o: Partial<NotebookItem>) => item({ kind: "health", subtype: "illness", summary: "flu", ...o });
  it("applies for illnessReturnDays after the illness ends", () => {
    const flu = ill({ startsOn: "2026-11-25", endsOn: "2026-11-28", status: "expired" });
    for (const d of ["2026-11-29", "2026-12-01"]) {
      const r = resolveDayEffects([flu], d, th);
      expect(r.noIntensity).toEqual(["moderate", "hard"]);
      expect(r.durationFractionCap).toBe(0.6);
      expect(r.reasons.map((x) => x.itemId)).toEqual(["i1"]);
    }
    expect(resolveDayEffects([flu], "2026-12-02", th).durationFractionCap).toBeNull();
  });
  it("uses the resolved date when there is no end date, and also reads the illness tag", () => {
    const flu = item({ kind: "health", tags: ["illness"], status: "resolved", resolvedAt: "2026-11-30T10:00:00Z" });
    expect(resolveDayEffects([flu], "2026-12-02", th).durationFractionCap).toBe(0.6);
    expect(resolveDayEffects([flu], "2026-12-04", th).durationFractionCap).toBeNull();
  });
  it("does not apply the ramp while the illness is still applicable (its own effects govern)", () => {
    const flu = ill({ startsOn: "2026-11-25", endsOn: "2026-12-05" });
    expect(resolveDayEffects([flu], "2026-12-02", th).durationFractionCap).toBeNull();
  });
});

describe("excusedDates", () => {
  it("returns dates covered by interruption items, excluding cycle", () => {
    const items = [
      item({ id: "t", subtype: "travel", startsOn: "2026-12-03", endsOn: "2026-12-05" }),
      item({ id: "c", subtype: "cycle", startsOn: "2026-12-01", endsOn: "2026-12-07" }),
      item({ id: "p", kind: "constraint", subtype: null, startsOn: "2026-12-06", endsOn: "2026-12-06" }),
      item({ id: "ill", kind: "health", subtype: "illness", status: "resolved", startsOn: "2026-12-08", endsOn: null, resolvedAt: "2026-12-09T08:00:00Z" }),
    ];
    expect([...excusedDates(items, "2026-12-01", "2026-12-12")].sort()).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-08", "2026-12-09"]);
  });
  it("runs an open-ended active item through the end of the range", () => {
    const items = [item({ kind: "health", subtype: "pain", startsOn: "2026-12-10", endsOn: null })];
    expect([...excusedDates(items, "2026-12-09", "2026-12-12")].sort()).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/backend && npx vitest run agents/notebook/effects.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement**

```ts
// apps/backend/agents/notebook/effects.ts
// Pure: turn active notebook items into the day's constraints. Effects can only tighten.
import { addDays } from "../../utils/dates.js";
import { INTERRUPTION_SUBTYPES, type NotebookItem } from "./types.js";

type Level = "moderate" | "hard";
const BOTH: Level[] = ["moderate", "hard"];

export interface EffectThresholds {
  painStopSeverity: number;
  painClearSeverity: number;
  painClearDays: number;
  illnessReturnDays: number;
  illnessReturnCapFraction: number;
}

export interface DayEffects {
  unavailable: boolean;
  maxDurationMin: number | null;
  durationFractionCap: number | null;
  noIntensity: Level[];
  sportRestrictions: Record<string, Level[]>;
  avoidSports: string[];
  plannedSessions: { sport: string; durationMin: number; intensity: "easy" | "moderate" | "hard"; itemId: string }[];
  reasons: { itemId: string; summary: string }[];
}

const datePart = (ts: string) => ts.slice(0, 10);

export function applicableItems(items: NotebookItem[], date: string): NotebookItem[] {
  return items.filter((i) => i.status === "active" && (!i.startsOn || i.startsOn <= date) && (!i.endsOn || i.endsOn >= date));
}

const union = <T>(a: T[], b: T[]): T[] => [...new Set([...a, ...b])];

function isIllness(i: NotebookItem): boolean {
  return i.subtype === "illness" || i.tags.includes("illness");
}

/** Day the item stopped applying, or null if it has not ended. */
function endedOn(i: NotebookItem): string | null {
  if (i.status === "resolved" && i.resolvedAt) return i.endsOn && i.endsOn < datePart(i.resolvedAt) ? i.endsOn : datePart(i.resolvedAt);
  return i.endsOn;
}

export function resolveDayEffects(items: NotebookItem[], date: string, th: EffectThresholds): DayEffects {
  const out: DayEffects = {
    unavailable: false, maxDurationMin: null, durationFractionCap: null, noIntensity: [], sportRestrictions: {},
    avoidSports: [], plannedSessions: [], reasons: [],
  };
  const contributed = new Set<string>();
  const note = (i: NotebookItem) => {
    if (!contributed.has(i.id)) {
      contributed.add(i.id);
      out.reasons.push({ itemId: i.id, summary: i.summary });
    }
  };

  for (const i of applicableItems(items, date)) {
    for (const e of i.effects) {
      if (e.type === "unavailable") out.unavailable = true;
      else if (e.type === "max_duration") out.maxDurationMin = out.maxDurationMin === null ? e.minutes : Math.min(out.maxDurationMin, e.minutes);
      else if (e.type === "no_intensity") out.noIntensity = union(out.noIntensity, e.levels);
      else if (e.type === "avoid_sport") out.avoidSports = union(out.avoidSports, e.sports);
      else if (e.type === "planned_session") out.plannedSessions.push({ sport: e.sport, durationMin: e.durationMin, intensity: e.intensity, itemId: i.id });
      note(i);
    }

    if (i.subtype === "pain") {
      const stop = (i.severity ?? 0) >= th.painStopSeverity || i.trend === "worse";
      // Proxy for "at the clear level for N consecutive days": severity is at/below the clear level and the item has
      // not been touched for painClearDays. Any update (e.g. a new, worse reading) restarts the clock.
      const cleared = i.severity !== null && i.severity <= th.painClearSeverity && datePart(i.updatedAt) <= addDays(date, -th.painClearDays);
      if (stop && !cleared) {
        if (i.sport) out.sportRestrictions[i.sport] = union(out.sportRestrictions[i.sport] ?? [], BOTH);
        else out.noIntensity = union(out.noIntensity, BOTH);
        note(i);
      }
    }
  }

  // Illness return ramp: items that ended/resolved within the last illnessReturnDays days.
  for (const i of items) {
    if (!isIllness(i) || i.status === "active" && (!i.endsOn || i.endsOn >= date)) continue;
    const end = endedOn(i);
    if (!end || end >= date || date > addDays(end, th.illnessReturnDays)) continue;
    out.noIntensity = union(out.noIntensity, BOTH);
    out.durationFractionCap = out.durationFractionCap === null ? th.illnessReturnCapFraction : Math.min(out.durationFractionCap, th.illnessReturnCapFraction);
    note(i);
  }
  return out;
}

/** Dates in [from, to] covered by an interruption item (cycle tracking excluded). */
export function excusedDates(items: NotebookItem[], from: string, to: string): Set<string> {
  const out = new Set<string>();
  for (const i of items) {
    if (!i.subtype || i.subtype === "cycle" || !INTERRUPTION_SUBTYPES.includes(i.subtype) || i.status === "expired" && !i.endsOn) continue;
    const start = i.startsOn ?? datePart(i.createdAt);
    let end: string;
    if (i.status === "resolved") end = i.resolvedAt ? datePart(i.resolvedAt) : (i.endsOn ?? start);
    else end = i.endsOn ?? to;
    if (i.status === "resolved" && i.endsOn && i.endsOn < end) end = i.endsOn;
    for (let d = start < from ? from : start; d <= end && d <= to; d = addDays(d, 1)) out.add(d);
  }
  return out;
}
```

- [ ] **Step 4: Run tests, typecheck**

Run: `cd apps/backend && npx vitest run agents/notebook/effects.test.ts && npx tsc --noEmit -p .`
Expected: pass; tsc clean. If the "lifts only after…" test's expectations contradict rule 3 as written, treat rule 3 as binding and fix the test (the intent: clear level + unchanged for N days lifts the restriction; a recent update to a still-stopping severity keeps restricting).

- [ ] **Step 5: Commit**

```bash
git add apps/backend/agents/notebook/effects.ts apps/backend/agents/notebook/effects.test.ts
git commit -m "$(cat <<'EOF'
feat(notebook): resolveDayEffects (strictest-wins effects, pain rule, illness return ramp) and excusedDates

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Notebook store (single write path) + CRUD route + daily expiry

**Files:**
- Create: `apps/backend/agents/notebook/store.ts`, `apps/backend/api/routes/notebook.ts`
- Modify: `apps/backend/api/index.ts` (mount `/notebook`), `apps/backend/agents/dailyCycle.ts` (best-effort expiry)

**Interfaces:**
- Consumes: `planNotebookOps`, `expiredItemIds`, `OpsContext`, `Actor` (Task 5); `toNotebookRow`, `fromNotebookRow`, `toNotebookPatchRow` (Task 4); `getThreshold` (Task 3); `todayFor` (`utils/dates.ts`); `loadProfile` (`db/loaders.ts`, has `timezone`).
- Produces:
  - `loadNotebook(athleteId: string, opts?: { includeInactiveSince?: string }): Promise<NotebookItem[]>` — active items plus (optionally) resolved/expired items updated on/after `includeInactiveSince`, ordered by `priority desc, created_at desc`.
  - `applyNotebookOps(athleteId: string, ops: unknown[], opts: { actor: Actor; athleteMessages?: string[]; today?: string }): Promise<{ applied: { index: number; type: string; id: string }[]; rejected: RejectedOp[] }>` — **the only code allowed to write `athlete_notebook`** (besides `expireNotebook`).
  - `expireNotebook(athleteId: string, today: string): Promise<number>` — marks expired items, returns the count.
  - Routes (athlete-UI actor, unauthenticated like all routes): `GET /notebook/:athleteId` (`?all=1` includes inactive from the last 30 days) → `{ items }`; `POST /notebook/:athleteId` body `{ ops: NotebookOp[] }` → `{ applied, rejected }`.

- [ ] **Step 1: Implement `store.ts`** (glue; typecheck is the gate)

```ts
// apps/backend/agents/notebook/store.ts
// The ONLY writer of athlete_notebook. All validation lives in the pure planNotebookOps.
import { db } from "../../db/client.js";
import { loadProfile } from "../../db/loaders.js";
import { getThreshold } from "../../settings/loadSettings.js";
import { todayFor } from "../../utils/dates.js";
import { fromNotebookRow, toNotebookPatchRow, toNotebookRow } from "./mapper.js";
import { expiredItemIds, planNotebookOps, type Actor, type RejectedOp } from "./ops.js";
import type { NotebookItem } from "./types.js";

export async function loadNotebook(athleteId: string, opts: { includeInactiveSince?: string } = {}): Promise<NotebookItem[]> {
  let q = db.from("athlete_notebook").select("*").eq("athlete_id", athleteId);
  q = opts.includeInactiveSince
    ? q.or(`status.eq.active,updated_at.gte.${opts.includeInactiveSince}`)
    : q.eq("status", "active");
  const { data, error } = await q.order("priority", { ascending: false }).order("created_at", { ascending: false });
  if (error) throw new Error(`loadNotebook: ${error.message}`);
  return (data ?? []).map(fromNotebookRow);
}

export async function applyNotebookOps(
  athleteId: string,
  ops: unknown[],
  opts: { actor: Actor; athleteMessages?: string[]; today?: string },
): Promise<{ applied: { index: number; type: string; id: string }[]; rejected: RejectedOp[] }> {
  const profile = await loadProfile(athleteId);
  const today = opts.today ?? todayFor(profile.timezone ?? "UTC", new Date());
  const existing = await loadNotebook(athleteId);
  const evidenceMinSeverity = await getThreshold(athleteId, "notebook.health_evidence_min_severity");
  const { changes, rejected } = planNotebookOps(existing, ops, {
    today,
    actor: opts.actor,
    athleteMessages: opts.athleteMessages ?? [],
    evidenceMinSeverity,
  });

  const applied: { index: number; type: string; id: string }[] = [];
  for (const { index, change } of changes) {
    if (change.type === "insert") {
      const { data, error } = await db.from("athlete_notebook").insert(toNotebookRow(athleteId, change.item)).select("id").single();
      if (error) throw new Error(`notebook insert: ${error.message}`);
      applied.push({ index, type: "insert", id: data.id as string });
    } else if (change.type === "update") {
      const { error } = await db
        .from("athlete_notebook")
        .update({ ...toNotebookPatchRow(change.patch), updated_at: new Date().toISOString() })
        .eq("id", change.id)
        .eq("athlete_id", athleteId);
      if (error) throw new Error(`notebook update: ${error.message}`);
      applied.push({ index, type: "update", id: change.id });
    } else {
      const now = new Date().toISOString();
      const { error } = await db
        .from("athlete_notebook")
        .update({ status: "resolved", resolved_at: now, updated_at: now, ...(change.evidence ? { evidence: change.evidence } : {}) })
        .eq("id", change.id)
        .eq("athlete_id", athleteId);
      if (error) throw new Error(`notebook resolve: ${error.message}`);
      applied.push({ index, type: "resolve", id: change.id });
    }
  }
  return { applied, rejected };
}

export async function expireNotebook(athleteId: string, today: string): Promise<number> {
  const items = await loadNotebook(athleteId);
  const ids = expiredItemIds(items, today);
  if (!ids.length) return 0;
  const now = new Date().toISOString();
  const { error } = await db.from("athlete_notebook").update({ status: "expired", updated_at: now }).in("id", ids).eq("athlete_id", athleteId);
  if (error) throw new Error(`notebook expire: ${error.message}`);
  return ids.length;
}
```

- [ ] **Step 2: Implement the route**

```ts
// apps/backend/api/routes/notebook.ts
import { Hono } from "hono";
import { z } from "zod";
import { applyNotebookOps, loadNotebook } from "../../agents/notebook/store.js";
import { addDays, todayFor } from "../../utils/dates.js";
import { loadProfile } from "../../db/loaders.js";

const notebook = new Hono();

const BodySchema = z.object({ ops: z.array(z.unknown()).min(1).max(20) });

/** GET /notebook/:athleteId[?all=1] — active items (plus items changed in the last 30 days with ?all=1). */
notebook.get("/:athleteId", async (c) => {
  const athleteId = c.req.param("athleteId");
  let includeInactiveSince: string | undefined;
  if (c.req.query("all") === "1") {
    const profile = await loadProfile(athleteId);
    includeInactiveSince = addDays(todayFor(profile.timezone ?? "UTC", new Date()), -30);
  }
  return c.json({ items: await loadNotebook(athleteId, { includeInactiveSince }) });
});

/** POST /notebook/:athleteId — body { ops: NotebookOp[] }; the athlete is the actor (UI). */
notebook.post("/:athleteId", async (c) => {
  const parsed = BodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "body must be { ops: [...] } with 1–20 ops" }, 400);
  const result = await applyNotebookOps(c.req.param("athleteId"), parsed.data.ops, { actor: "athlete_ui" });
  return c.json(result);
});

export default notebook;
```

In `apps/backend/api/index.ts` add `import notebookRoutes from "./routes/notebook.js";` and `app.route("/notebook", notebookRoutes);` next to the other routes.

- [ ] **Step 3: Best-effort daily expiry**

In `apps/backend/agents/dailyCycle.ts`, add imports `import { expireNotebook } from "./notebook/store.js";`, `import { loadProfile } from "../db/loaders.js";`, `import { todayFor } from "../utils/dates.js";`, and after the `Sync complete` log, before `runDailyAnalysis`:

```ts
  try {
    const profile = await loadProfile(athleteId);
    const expired = await expireNotebook(athleteId, todayFor(profile.timezone ?? "UTC", new Date()));
    if (expired) console.log(`[dailyCycle] Expired ${expired} notebook item(s)`);
  } catch (err) {
    // Best effort: the notebook table may not exist yet, and expiry must never block the daily analysis.
    console.warn("[dailyCycle] notebook expiry skipped:", err instanceof Error ? err.message : err);
  }
```

- [ ] **Step 4: Verify**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run`
Expected: tsc clean; all tests pass. (No live calls: the migration may not be applied.)

- [ ] **Step 5: Commit**

```bash
git add apps/backend/agents/notebook/store.ts apps/backend/api/routes/notebook.ts apps/backend/api/index.ts apps/backend/agents/dailyCycle.ts
git commit -m "$(cat <<'EOF'
feat(notebook): store (single write path), CRUD route, best-effort daily expiry

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: Completion join — pure classifier and rates

**Files:**
- Create: `apps/backend/data/processors/completion.ts`
- Test: `apps/backend/data/processors/completion.test.ts`

**Interfaces:**
- Consumes: `eventNameFor` from `../intervals/commit.js` (format: `"Run — easy 50min"`; pure, no db).
- Produces (used by Task 9 and by the Phase 4 review):
  ```ts
  export interface CompletionPrescription { workoutDate: string; sport: string | null; intensity: string | null; durationMin: number | null; providerEventId?: string | null; committedAt?: string | null }
  export interface CompletionActivity { name: string | null; pairedEventId?: string | null; durationSecs?: number | null }
  export type CompletionState = "uncommitted" | "pending" | "done_paired" | "done_unpaired" | "excused" | "not_done"
  export interface CompletionResult { state: CompletionState; activityName?: string; durationRatio?: number }
  export function classifyCompletion(p: CompletionPrescription, activitiesOnDate: CompletionActivity[], opts: { today: string; excused: boolean }): CompletionResult
  export interface CompletionRates { prescribed: number; committed: number; commitRate: number | null; done: number; donePaired: number; doneUnpaired: number; notDone: number; completionGivenCommit: number | null; excused: number; pending: number }
  export function completionRates(results: CompletionResult[]): CompletionRates
  ```
- Rules (binding; from memory note `reference_intervals-pairing-semantics` + spec 3.12/3.15):
  1. Rest prescriptions (`intensity === "rest"`) are not workouts: callers filter them out before classifying (`completionRates` does not see them).
  2. No `committedAt` (or no `providerEventId`) → `uncommitted`.
  3. Committed and `workoutDate > today` → `pending`; committed and `workoutDate === today` with no matching activity yet → `pending` (the day is not over).
  4. Committed: any activity with `pairedEventId === providerEventId` → `done_paired`.
  5. Else, an activity whose normalised name **contains** the normalised `eventNameFor(p)` (case-insensitive, `—`/`–` ≡ `-`, whitespace collapsed) → `done_unpaired`, with `durationRatio = activityMinutes / durationMin` (omit when either is missing/zero). Intervals does not pair a workout when execution diverges from plan, so this is "done, off target", not a miss.
  6. Else `excused` when `opts.excused`, else `not_done` (for dates before today).
  7. `completionRates`: `prescribed` = all results; `committed` = results not `uncommitted`; `commitRate = committed / prescribed` over results that are not `excused` (excused days are excluded from both numerator and denominator); `done` = `done_paired + done_unpaired`; `completionGivenCommit = done / (done + notDone)` (pending and excused excluded); each ratio is `null` when its denominator is 0.

- [ ] **Step 1: Write the failing test**

```ts
// apps/backend/data/processors/completion.test.ts
import { describe, it, expect } from "vitest";
import { classifyCompletion, completionRates, type CompletionPrescription } from "./completion.js";

const rx = (o: Partial<CompletionPrescription> = {}): CompletionPrescription => ({
  workoutDate: "2026-11-25", sport: "run", intensity: "easy", durationMin: 50, providerEventId: "E1", committedAt: "2026-11-25T06:00:00Z", ...o,
});
const opts = { today: "2026-12-01", excused: false };

describe("classifyCompletion", () => {
  it("uncommitted when never pushed", () => {
    expect(classifyCompletion(rx({ committedAt: null }), [], opts).state).toBe("uncommitted");
    expect(classifyCompletion(rx({ providerEventId: null }), [], opts).state).toBe("uncommitted");
  });
  it("done_paired when an activity is paired to the pushed event", () => {
    expect(classifyCompletion(rx(), [{ name: "Anything", pairedEventId: "E1" }], opts).state).toBe("done_paired");
  });
  it("done_unpaired when the activity carries the pushed workout name but Intervals did not pair it", () => {
    const r = classifyCompletion(rx(), [{ name: "Wolfratshausen - Run — easy 50min", pairedEventId: null, durationSecs: 2700 }], opts);
    expect(r).toMatchObject({ state: "done_unpaired", activityName: "Wolfratshausen - Run — easy 50min" });
    expect(r.durationRatio).toBeCloseTo(0.9);
  });
  it("matches names ignoring case, dash style and whitespace", () => {
    expect(classifyCompletion(rx(), [{ name: "run - EASY  50min" }], opts).state).toBe("done_unpaired");
  });
  it("paired beats name match; a different workout name does not match", () => {
    expect(classifyCompletion(rx(), [{ name: "Run — easy 50min" }, { name: "x", pairedEventId: "E1" }], opts).state).toBe("done_paired");
    expect(classifyCompletion(rx(), [{ name: "Indoor Cycling" }], opts).state).toBe("not_done");
  });
  it("pending for today without an activity and for future dates; done today still counts", () => {
    expect(classifyCompletion(rx({ workoutDate: "2026-12-01" }), [], opts).state).toBe("pending");
    expect(classifyCompletion(rx({ workoutDate: "2026-12-02" }), [], opts).state).toBe("pending");
    expect(classifyCompletion(rx({ workoutDate: "2026-12-01" }), [{ name: "x", pairedEventId: "E1" }], opts).state).toBe("done_paired");
  });
  it("excused when not done on an excused day, otherwise not_done", () => {
    expect(classifyCompletion(rx(), [], { ...opts, excused: true }).state).toBe("excused");
    expect(classifyCompletion(rx(), [], opts).state).toBe("not_done");
  });
  it("omits durationRatio when durations are unknown", () => {
    expect(classifyCompletion(rx({ durationMin: null }), [{ name: "Run — easy null" }], opts).durationRatio).toBeUndefined();
  });
});

describe("completionRates", () => {
  it("computes commit rate and completion-given-commit with excused/pending excluded", () => {
    const states = (["done_paired", "done_paired", "done_unpaired", "not_done", "uncommitted", "uncommitted", "excused", "pending"] as const).map((state) => ({ state }));
    const r = completionRates(states);
    expect(r).toMatchObject({ prescribed: 8, committed: 6, done: 3, donePaired: 2, doneUnpaired: 1, notDone: 1, excused: 1, pending: 1 });
    expect(r.commitRate).toBeCloseTo(5 / 7); // excused excluded from the denominator and numerator
    expect(r.completionGivenCommit).toBeCloseTo(3 / 4);
  });
  it("returns null ratios with no data", () => {
    expect(completionRates([])).toMatchObject({ prescribed: 0, commitRate: null, completionGivenCommit: null });
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/backend && npx vitest run data/processors/completion.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement**

```ts
// apps/backend/data/processors/completion.ts
// Pure: was a prescribed workout done? Trust Intervals pairing; fall back to the pushed workout's name.
import { eventNameFor } from "../intervals/commit.js";

export interface CompletionPrescription {
  workoutDate: string;
  sport: string | null;
  intensity: string | null;
  durationMin: number | null;
  providerEventId?: string | null;
  committedAt?: string | null;
}
export interface CompletionActivity {
  name: string | null;
  pairedEventId?: string | null;
  durationSecs?: number | null;
}
export type CompletionState = "uncommitted" | "pending" | "done_paired" | "done_unpaired" | "excused" | "not_done";
export interface CompletionResult {
  state: CompletionState;
  activityName?: string;
  durationRatio?: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[—–-]/g, "-").replace(/\s+/g, " ").trim();

export function classifyCompletion(
  p: CompletionPrescription,
  activitiesOnDate: CompletionActivity[],
  opts: { today: string; excused: boolean },
): CompletionResult {
  if (!p.committedAt || !p.providerEventId) return { state: "uncommitted" };

  if (activitiesOnDate.some((a) => a.pairedEventId != null && String(a.pairedEventId) === String(p.providerEventId))) {
    return { state: "done_paired" };
  }

  if (p.sport && p.intensity && p.durationMin != null) {
    const want = norm(eventNameFor({ sport: p.sport, intensity: p.intensity, durationMin: p.durationMin }));
    const hit = activitiesOnDate.find((a) => a.name && norm(a.name).includes(want));
    if (hit) {
      const minutes = hit.durationSecs ? hit.durationSecs / 60 : null;
      return {
        state: "done_unpaired",
        activityName: hit.name ?? undefined,
        ...(minutes && p.durationMin ? { durationRatio: minutes / p.durationMin } : {}),
      };
    }
  }

  if (p.workoutDate >= opts.today) return { state: "pending" };
  return { state: opts.excused ? "excused" : "not_done" };
}

export interface CompletionRates {
  prescribed: number;
  committed: number;
  commitRate: number | null;
  done: number;
  donePaired: number;
  doneUnpaired: number;
  notDone: number;
  completionGivenCommit: number | null;
  excused: number;
  pending: number;
}

const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

export function completionRates(results: { state: CompletionState }[]): CompletionRates {
  const count = (s: CompletionState) => results.filter((r) => r.state === s).length;
  const donePaired = count("done_paired");
  const doneUnpaired = count("done_unpaired");
  const notDone = count("not_done");
  const excused = count("excused");
  const pending = count("pending");
  const uncommitted = count("uncommitted");
  const prescribed = results.length;
  const committed = prescribed - uncommitted;
  const done = donePaired + doneUnpaired;
  // Excused days leave both sides of the commit rate (they are interruptions, not choices).
  return {
    prescribed,
    committed,
    commitRate: ratio(committed - excused, prescribed - excused),
    done,
    donePaired,
    doneUnpaired,
    notDone,
    completionGivenCommit: ratio(done, done + notDone),
    excused,
    pending,
  };
}
```

- [ ] **Step 4: Run tests, typecheck, commit**

Run: `cd apps/backend && npx vitest run data/processors/completion.test.ts && npx tsc --noEmit -p .`
Expected: pass; tsc clean. (Check the `commitRate` expectation: `committed` counts `excused` results as committed, because an excused result is always committed — only committed rows reach `excused`/`not_done` — so `(committed − excused) / (prescribed − excused)` = (6 − 1)/(8 − 1) = 5/7, which the test asserts.)

```bash
git add apps/backend/data/processors/completion.ts apps/backend/data/processors/completion.test.ts
git commit -m "$(cat <<'EOF'
feat(completion): classify pushed workouts as done-paired/done-unpaired/not-done and compute commit and completion rates

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: Completion report script + owner-literals guard

**Files:**
- Create: `apps/backend/scripts/completionReport.ts`, `apps/backend/agents/notebook/noOwnerLiterals.test.ts`
- Modify: `apps/backend/package.json` (script `report:completion`)

**Interfaces:**
- Consumes: `classifyCompletion`, `completionRates` (Task 8); `loadNotebook` + `excusedDates` (Tasks 6–7, optional: the script tolerates a missing notebook table); `db`; `todayFor`.
- Produces: read-only CLI `pnpm report:completion [--days N]` (default 90) printing per-state counts, `commitRate`, `completionGivenCommit`, and a list of `done_unpaired` rows (date, activity name, durationRatio). And a vitest guard that fails if new Phase 1 files contain owner-specific literals.

- [ ] **Step 1: Write the report script** (glue; typecheck is the gate)

```ts
// apps/backend/scripts/completionReport.ts
// Read-only: how many prescribed workouts were committed and done (paired / unpaired / not done).
// Usage: pnpm report:completion [--days N]
import "dotenv/config";
import { db } from "../db/client.js";
import { loadProfile } from "../db/loaders.js";
import { classifyCompletion, completionRates, type CompletionResult } from "../data/processors/completion.js";
import { excusedDates } from "../agents/notebook/effects.js";
import { loadNotebook } from "../agents/notebook/store.js";
import { addDays, todayFor } from "../utils/dates.js";

const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");
const daysArg = process.argv.indexOf("--days");
const days = daysArg > -1 ? Number(process.argv[daysArg + 1]) : 90;

const profile = await loadProfile(athleteId);
const today = todayFor(profile.timezone ?? "UTC", new Date());
const from = addDays(today, -days);

const { data: rx, error: rxErr } = await db
  .from("prescribed_workouts")
  .select("workout_date, sport, intensity, duration_min, provider_event_id, committed_at")
  .eq("athlete_id", athleteId)
  .gte("workout_date", from)
  .neq("intensity", "rest");
if (rxErr) throw new Error(rxErr.message);

const { data: acts, error: actErr } = await db
  .from("activities")
  .select("activity_date, name, paired_event_id, duration_secs")
  .eq("athlete_id", athleteId)
  .gte("activity_date", from);
if (actErr) throw new Error(actErr.message);

let excused = new Set<string>();
try {
  excused = excusedDates(await loadNotebook(athleteId, { includeInactiveSince: from }), from, today);
} catch {
  console.log("(notebook not available yet — no excused days applied)");
}

const byDate = new Map<string, { name: string | null; pairedEventId: string | null; durationSecs: number | null }[]>();
for (const a of acts ?? []) {
  const list = byDate.get(a.activity_date) ?? [];
  list.push({ name: a.name, pairedEventId: a.paired_event_id, durationSecs: a.duration_secs });
  byDate.set(a.activity_date, list);
}

const rows: { date: string; r: CompletionResult }[] = [];
for (const p of rx ?? []) {
  const r = classifyCompletion(
    { workoutDate: p.workout_date, sport: p.sport, intensity: p.intensity, durationMin: p.duration_min, providerEventId: p.provider_event_id, committedAt: p.committed_at },
    byDate.get(p.workout_date) ?? [],
    { today, excused: excused.has(p.workout_date) },
  );
  rows.push({ date: p.workout_date, r });
}

const rates = completionRates(rows.map((x) => x.r));
console.log(`${from} → ${today} (${days} days), non-rest prescriptions`);
console.log(rates);
console.log("commitRate:", rates.commitRate === null ? "n/a" : rates.commitRate.toFixed(2), "| completionGivenCommit:", rates.completionGivenCommit === null ? "n/a" : rates.completionGivenCommit.toFixed(2));
const unpaired = rows.filter((x) => x.r.state === "done_unpaired").sort((a, b) => a.date.localeCompare(b.date));
console.log(`\ndone_unpaired (done, but Intervals did not pair — off target): ${unpaired.length}`);
for (const u of unpaired) console.log(`  ${u.date}  ${u.r.activityName}  durationRatio=${u.r.durationRatio?.toFixed(2) ?? "n/a"}`);
process.exit(0);
```

In `apps/backend/package.json` add `"report:completion": "tsx scripts/completionReport.ts",`.

- [ ] **Step 2: Write the owner-literals guard test**

```ts
// apps/backend/agents/notebook/noOwnerLiterals.test.ts
// Guard for spec principle 14: new Phase 1 code must not contain values derived from one athlete's profile or history.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const TARGETS = ["agents/notebook", "settings", "data/processors/completion.ts", "scripts/completionReport.ts", "api/routes/notebook.ts"];
const SELF = "agents/notebook/noOwnerLiterals.test.ts";

// Patterns that betray owner-specific values: Intervals athlete ids, place names, the owner's cycle start,
// and the owner's FTP numbers. Extend this list (never shrink it) when new owner-specific values are found.
const FORBIDDEN: [string, RegExp][] = [
  ["Intervals athlete id", /\bi\d{5,}\b/],
  ["owner's place name", /wolfratshausen/i],
  ["owner's cycle start date", /2026-05-04/],
  ["owner's FTP values", /\b(241|237|260)\b/],
  ["owner's email/name", /andres|roget|finanzchef/i],
];

function files(path: string): string[] {
  const abs = join(ROOT, path);
  if (statSync(abs).isFile()) return [abs];
  return readdirSync(abs).flatMap((f) => files(join(path, f)));
}

describe("no owner-specific literals in Phase 1 code", () => {
  const all = TARGETS.flatMap(files).filter((f) => relative(ROOT, f) !== SELF && f.endsWith(".ts"));
  it("scans at least the known Phase 1 files", () => {
    expect(all.length).toBeGreaterThan(8);
  });
  for (const file of all) {
    it(relative(ROOT, file), () => {
      const text = readFileSync(file, "utf8");
      for (const [label, re] of FORBIDDEN) expect({ file: relative(ROOT, file), label, hit: re.test(text) }).toMatchObject({ hit: false });
    });
  }
});
```

Note: vitest resolves `__dirname` in ESM files via its transform; if `__dirname` is undefined in this setup, use `dirname(fileURLToPath(import.meta.url))` instead.

- [ ] **Step 3: Run and verify**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run agents/notebook/noOwnerLiterals.test.ts && npx vitest run`
Expected: tsc clean; the guard passes (each scanned file reports pass); full suite passes. Also run the report read-only against the live DB **only if the Phase 1 migration is already applied** (it works without the notebook table; it prints a note): `pnpm report:completion` — record the output (counts and rates) in the report. This is a read-only script; no writes.

- [ ] **Step 4: Commit**

```bash
git add apps/backend/scripts/completionReport.ts apps/backend/agents/notebook/noOwnerLiterals.test.ts apps/backend/package.json
git commit -m "$(cat <<'EOF'
feat: completion report script and no-owner-literals guard for Phase 1 code

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 10: Docs and full verification

**Files:** Modify: `apps/backend/ARCHITECTURE.md`

- [ ] **Step 1: Update `ARCHITECTURE.md`**

(a) In the table-ownership section add rows: `athlete_notebook` — "writer: `agents/notebook/store.ts` ONLY (via `applyNotebookOps` → pure `planNotebookOps`); readers: `loadNotebook` (Phase 3b wires it into the coach); not yet read by any agent"; `athlete_settings` — "reader: `settings/loadSettings.ts` (`getThreshold`); no writer yet (rows are created by hand/later settings UI); all tunable numbers live in `settings/thresholds.ts`". Add under `chat_messages`/`chat_threads`: "`seq`, `kind`, `meta`, `extracted_seq` added for the Phase 2 extractor; unused today".
(b) In the HTTP routes section add `/notebook` (GET list, POST ops; athlete-UI actor; **unauthenticated like every route — part of Phase 0-SEC**).
(c) In the entry-points section note `dailyCycle.ts` now runs a best-effort `expireNotebook` after sync.
(d) Add a short "Completion" note: `data/processors/completion.ts` classifies a committed prescription as done_paired / done_unpaired / not_done (trust Intervals pairing; fall back to the pushed workout's name, since Intervals does not pair a workout executed off-target) and `pnpm report:completion` prints the rates.
(e) Under "Known gaps" add: "the notebook is not read by any agent until Phase 3b; no extractor/chat tool until Phase 2".

- [ ] **Step 2: Full verification**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run && pnpm test:tz && pnpm check:schema:p1; pnpm check:schema`
Expected: tsc clean; all tests pass (baseline 93 + the new ones); `test:tz` passes; `check:schema` prints `All Phase 0 columns present.`; `check:schema:p1` prints `All Phase 1 columns present.` **only if the owner has applied the migration** — if not, record its `MISSING` output verbatim (expected) and do not treat it as a failure.

- [ ] **Step 3: Commit**

```bash
git add apps/backend/ARCHITECTURE.md
git commit -m "$(cat <<'EOF'
docs: architecture map for phase 1 (notebook, settings thresholds, completion join)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
git log --oneline 8549e17..HEAD
```

Report to the owner: what shipped; the live results (`report:completion` numbers once the migration is applied; whether `check:schema:p1` is green); open owner actions (apply `phase1_notebook_and_settings.sql`, then `pnpm check:schema:p1`; Phase 0-SEC still open, now covering `/notebook` as well). Next plan to write: Phase 2 (chat tool, extractor, summary changes, notebook-in-chat, "What your coach knows" panel, calendar ingest).

---

## Self-Review (done by the plan author)

**Spec coverage (Phase 1 + S1 + the committed completion join):** notebook table + `seq`/`extracted_seq`/`kind`/`meta` migration → T1; `agents/notebook/*` with tests (zod effects, `applyNotebookOps` write path, dedupe, date sanity, evidence rule, `expire`, `applicableItems`, `resolveDayEffects` incl. illness return ramp, pain rule) → T4–T7; notebook CRUD API → T7; S1 `athlete_settings` + registry + `getThreshold` with safety tighten-only and level defaults tested with two level profiles → T1–T3; owner-literal guard → T9; completion join (memory note's three states, excused days, commit/completion rates) → T8–T9; docs → T10. **Deliberately not in this plan:** the `recordAthleteFact` chat tool, extractor, summary changes, notebook-in-chat context, notebook panel and calendar ingest (Phase 2); `buildAthleteContext`, effects→caps in the coach, red-flag layer (Phase 3b); the `thresholdMetrics` registry, goal `type`, and capability flags from data coverage (needed first by Phase 3c — `getThreshold` is the seam they will use); settings UI; per-athlete scheduling and tenancy (Gate P). The daily workout is unchanged by this plan.

**Placeholder scan:** no TBD/TODO. Two explicit notes tell the implementer what to do if the environment differs (`satisfies` typing in T2, `__dirname` in T9). Safety defaults are marked as placeholders awaiting professional review by design.

**Type consistency:** `NotebookItem`/`NotebookOp`/`NewNotebookItem`/`NotebookItemPatch` (T4) are consumed unchanged by `planNotebookOps` (T5), `resolveDayEffects`/`excusedDates` (T6) and `store.ts` (T7). `OpsContext.evidenceMinSeverity` is fed from `getThreshold("notebook.health_evidence_min_severity")` (T2/T3 → T7). `EffectThresholds` field names (T6) are populated from the `notebook.*` keys in `THRESHOLDS` (T2) by Phase 3b callers; their mapping is: `painStopSeverity ← notebook.pain_stop_severity`, `painClearSeverity ← notebook.pain_clear_severity`, `painClearDays ← notebook.pain_clear_days`, `illnessReturnDays ← notebook.illness_return_days`, `illnessReturnCapFraction ← notebook.illness_return_cap_fraction`. `classifyCompletion` (T8) uses `eventNameFor` from Phase 0 (`data/intervals/commit.ts`). `completionRates` takes `{state}[]` so `CompletionResult[]` fits (T9).
