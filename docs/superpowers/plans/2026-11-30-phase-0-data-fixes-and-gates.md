# Phase 0 — Data Fixes, Commit Store, Gates — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the Intervals.icu data-mapping defects, give the system a real "commit" record (a workout pushed to Intervals.icu is stored and de-duplicated), and land the small correctness gates (timezone-safe cycle code, week-so-far context, chat-summary guard, pending-action expiry, usage logging) that every later phase depends on.

**Architecture:** Small pure functions with unit tests (vitest) for everything with logic; thin glue in routes/scripts. All schema changes live in ONE migration file the owner applies in the Supabase SQL editor (the repo has no automated migrations); a check script verifies it. No behaviour change for the athlete except: pushed workouts are now recorded and never duplicated, sleep hours/feel/pairing data are populated, and the daily coach prompt sees this week's sessions.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), Hono, Supabase (`@supabase/supabase-js`), vitest, tsx, pnpm workspace (`@intervals/shared` is built to `dist` — rebuild after editing it).

**Spec:** `docs/superpowers/specs/2026-11-30-athlete-notebook-and-proactive-coaching.md` (Phase 0a + 0b, sections 3.5, 3.12, G5/G7/G11/G12/G16/G17).

## Global Constraints

- Branch: `feat/coaching-loop`. Commit after each task. Commit messages end with: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Tests: `cd apps/backend && npx vitest run` and `npx tsc --noEmit -p .` must pass before every commit. Baseline at plan time: 6 test files / 38 tests pass; `tsc` clean.
- **Test-importability rule:** `apps/backend/db/client.ts` throws at import if `SUPABASE_URL`/`SUPABASE_SERVICE_KEY` are unset. Any module under unit test must NOT import `db/client.ts` (directly or transitively). Put logic in pure files; keep `db` access in separate glue files.
- **No owner-specific hardcoding:** no literals derived from the athlete's own profile/history (FTP, run+bike, Monday cycle, TSS levels). Use the athlete's stored profile/settings.
- All "today" logic in new code takes an injected date/`now` (no hidden `new Date()` inside pure functions).
- Schema changes: only in `apps/backend/db/migrations/*.sql` (+ mirrored in `db/schema.sql`). The implementer cannot run DDL — Task 1 has an owner action.
- Phase 0-SEC (backend authentication) is **out of scope for this plan** (owner deferred it); do not touch auth.
- Do not push to a remote. Do not change `apps/backend/agents/chat/conversationContext.ts` semantics (interim hookup is committed as-is in Task 0).

---

## File Structure

| File | Responsibility |
|---|---|
| `apps/backend/db/migrations/phase0_data_fixes_and_commit_store.sql` | All Phase 0 DDL (new columns, `pending_actions`, `timezone`) |
| `apps/backend/scripts/checkPhase0Schema.ts` | Verifies the migration was applied (select each new column) |
| `apps/backend/data/intervals/mapper.ts` (+`.test.ts`) | Wellness + activity row mapping fixes |
| `apps/backend/data/intervals/client.ts` (+`client.test.ts`) | Intervals API: `cols`, event create/update/delete/find/fetch, `IntervalsApiError` |
| `apps/backend/data/intervals/commit.ts` (+`.test.ts`) | Pure `commitPrescription` (create/update/adopt/recreate logic) |
| `apps/backend/data/intervals/commitDeps.ts` | Glue: real client + db implementations of `CommitDeps` |
| `apps/backend/data/intervals/eventLinker.ts` (+`.test.ts`) | Pure matcher linking historical events to prescriptions |
| `apps/backend/scripts/backfillSleep.ts`, `linkPushedEvents.ts` | One-off backfills (dry-run by default) |
| `apps/backend/api/routes/workout.ts` | Push route by date + ad hoc upsert |
| `apps/backend/data/processors/cycleTracker.ts` (+`.test.ts`) | tz-safe `getDayOfWeek`, new `cycleWeekBounds` |
| `apps/backend/utils/dates.ts` (+`.test.ts`) | `addDays`, `todayFor(tz, now)` |
| `apps/backend/data/processors/weekPlan.ts` (+`.test.ts`) | Pure `toPlannedWorkouts` mapping |
| `apps/backend/agents/weekContext.ts` | Glue: `loadWeekSoFar` (db) |
| `apps/backend/agents/chat/summaryPolicy.ts` (+`.test.ts`) | Pure `shouldRefreshThreadSummary` |
| `apps/backend/agents/tools/pendingExpiry.ts` (+`.test.ts`) | Pure `computeExpiry` |
| `apps/backend/agents/llm/usage.ts` (+`.test.ts`) | Pure `formatUsageLine` |
| `packages/shared/src/types/*.ts` | Optional new fields on `Activity`, `PrescribedWorkout`, `AthleteProfile` |
| `apps/frontend/.../dashboard/page.tsx` | PushButton sends `{ date }` |

---

### Task 0: Baseline + commit the interim chat-context hookup

**Files:** none modified (commit existing working-tree changes).

- [ ] **Step 1: Verify baseline is green**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run`
Expected: tsc prints nothing; vitest: `6 passed` files, `38 passed` tests.

- [ ] **Step 2: Commit the interim hookup as its own commit**

```bash
cd /Users/andres.roget/Documents/private/intervals
git add apps/backend/agents/chat/conversationContext.ts apps/backend/agents/coach/agent.ts apps/backend/agents/coach/prompt.ts apps/backend/agents/daily.ts apps/backend/agents/tools/regenerateWorkout.ts apps/backend/api/routes/workout.ts
git commit -m "$(cat <<'EOF'
feat: feed recent chat context to the coach agent (interim)

Read-only view of the active thread's summary, recent messages and notes is
passed to daily/regenerate/generate coach runs. Interim step: replaced by the
structured athlete notebook in a later phase.

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```
Expected: commit succeeds; `git status --short` shows only the plan file (if uncommitted) or nothing.

---

### Task 1: Phase 0 migration + schema check script

**Files:**
- Create: `apps/backend/db/migrations/phase0_data_fixes_and_commit_store.sql`
- Create: `apps/backend/scripts/checkPhase0Schema.ts`
- Modify: `apps/backend/db/schema.sql` (append mirror block), `apps/backend/package.json` (script)

**Interfaces:**
- Produces (DB columns later tasks write/read): `activities.feel INTEGER`, `activities.session_rpe NUMERIC`, `activities.icu_chat_id TEXT`, `activities.paired_event_id TEXT`; `prescribed_workouts.provider TEXT`, `.provider_event_id TEXT`, `.committed_at TIMESTAMPTZ`, `.provider_sync_pending BOOLEAN NOT NULL DEFAULT FALSE`; `athlete_profiles.timezone TEXT NOT NULL DEFAULT 'UTC'`; `pending_actions` table with `expires_at TIMESTAMPTZ`.

- [ ] **Step 1: Write the migration**

```sql
-- Phase 0: data fixes + commit store + timezone + pending_actions DDL.
-- Run ONCE in the Supabase SQL editor. Safe to re-run (IF NOT EXISTS everywhere).

-- Activities: fields Intervals.icu already sends but we never stored.
ALTER TABLE activities
  ADD COLUMN IF NOT EXISTS feel INTEGER,            -- 1–5 "feel"
  ADD COLUMN IF NOT EXISTS session_rpe NUMERIC,
  ADD COLUMN IF NOT EXISTS icu_chat_id TEXT,        -- set when the activity has a chat thread in Intervals.icu
  ADD COLUMN IF NOT EXISTS paired_event_id TEXT;    -- calendar event this activity was paired to

-- Prescribed workouts: commit record (pushed to the calendar provider).
ALTER TABLE prescribed_workouts
  ADD COLUMN IF NOT EXISTS provider TEXT,                       -- 'intervals'
  ADD COLUMN IF NOT EXISTS provider_event_id TEXT,
  ADD COLUMN IF NOT EXISTS committed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS provider_sync_pending BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS prescribed_workouts_provider_event_idx
  ON prescribed_workouts (athlete_id, provider_event_id);

-- Athlete timezone (used by todayFor()).
ALTER TABLE athlete_profiles
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'UTC';

-- pending_actions: the table exists in production but had no DDL in this repo.
-- CREATE IF NOT EXISTS keeps an existing table untouched; the ADD COLUMN below
-- makes sure expires_at exists either way.
CREATE TABLE IF NOT EXISTS pending_actions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id  TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  action_type TEXT NOT NULL,
  payload     JSONB NOT NULL DEFAULT '{}',
  description TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending | confirmed | expired (| declined, added later)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 minutes')
);
ALTER TABLE pending_actions
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 minutes');
```

- [ ] **Step 2: Mirror into `schema.sql`**

Append to the end of `apps/backend/db/schema.sql`:

```sql

-- ────────────────────────────────────────────────────────────────
-- Phase 0 additions (see db/migrations/phase0_data_fixes_and_commit_store.sql)
-- ────────────────────────────────────────────────────────────────
-- activities: feel, session_rpe, icu_chat_id, paired_event_id
-- prescribed_workouts: provider, provider_event_id, committed_at, provider_sync_pending
-- athlete_profiles: timezone
-- pending_actions: full table incl. expires_at (previously undocumented)
```

- [ ] **Step 3: Write the schema check script**

```ts
// apps/backend/scripts/checkPhase0Schema.ts
// Verifies the Phase 0 migration was applied. Read-only: selects one row per column.
import "dotenv/config";
import { db } from "../db/client.js";

const CHECKS: [string, string][] = [
  ["activities", "feel"],
  ["activities", "session_rpe"],
  ["activities", "icu_chat_id"],
  ["activities", "paired_event_id"],
  ["prescribed_workouts", "provider"],
  ["prescribed_workouts", "provider_event_id"],
  ["prescribed_workouts", "committed_at"],
  ["prescribed_workouts", "provider_sync_pending"],
  ["athlete_profiles", "timezone"],
  ["pending_actions", "expires_at"],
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
console.log(missing ? `\n${missing} column(s) missing — apply the migration.` : "\nAll Phase 0 columns present.");
process.exit(missing ? 1 : 0);
```

- [ ] **Step 4: Add the npm script**

In `apps/backend/package.json` `scripts`, add: `"check:schema": "tsx scripts/checkPhase0Schema.ts",`

- [ ] **Step 5: Run the check — expect it to fail before the migration is applied**

Run: `cd apps/backend && pnpm check:schema`
Expected: lines `MISSING …` for the new columns, exit code 1.

- [ ] **Step 6: OWNER ACTION — apply the migration**

Ask the owner to paste `phase0_data_fixes_and_commit_store.sql` into the Supabase SQL editor and run it. Then re-run `pnpm check:schema`.
Expected: `All Phase 0 columns present.` (Tasks 2–16 that only need unit tests can proceed in parallel; Tasks 3, 6 and the scripts need the columns applied before their *live* steps.)

- [ ] **Step 7: Commit**

```bash
git add apps/backend/db/migrations/phase0_data_fixes_and_commit_store.sql apps/backend/db/schema.sql apps/backend/scripts/checkPhase0Schema.ts apps/backend/package.json
git commit -m "$(cat <<'EOF'
feat(db): phase 0 migration (activity feel/pairing, commit store, timezone, pending_actions DDL)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Wellness mapper — sleep hours/quality (`sleepSecs`, not `sleepTime`)

**Files:**
- Modify: `apps/backend/data/intervals/client.ts` (`IntervalsWellness`), `apps/backend/data/intervals/mapper.ts`
- Create: `apps/backend/data/intervals/mapper.test.ts`, `apps/backend/scripts/backfillSleep.ts`

**Interfaces:**
- Produces: `sleepFromRaw(raw: { sleepSecs?: number | null; sleepQuality?: number | null }): { sleep_hours: number | null; sleep_quality: string | null }` exported from `mapper.ts`; `toWellnessRow` now uses it.

- [ ] **Step 1: Write the failing test**

```ts
// apps/backend/data/intervals/mapper.test.ts
import { describe, it, expect } from "vitest";
import { sleepFromRaw, toWellnessRow } from "./mapper.js";
import type { IntervalsWellness } from "./client.js";

describe("sleepFromRaw", () => {
  it("converts sleepSecs to hours (1 decimal) and stringifies quality", () => {
    expect(sleepFromRaw({ sleepSecs: 27000, sleepQuality: 2 })).toEqual({
      sleep_hours: 7.5,
      sleep_quality: "2",
    });
  });

  it("returns nulls when fields are absent", () => {
    expect(sleepFromRaw({})).toEqual({ sleep_hours: null, sleep_quality: null });
  });

  it("treats 0 seconds as no data", () => {
    expect(sleepFromRaw({ sleepSecs: 0 }).sleep_hours).toBeNull();
  });
});

describe("toWellnessRow", () => {
  it("populates sleep_hours / sleep_quality from the Intervals payload", () => {
    const row = toWellnessRow(
      {
        id: "2026-11-01",
        hrv: 50,
        hrvScore: null,
        restingHR: 48,
        sleepScore: 80,
        sleepSecs: 25200,
        sleepQuality: 1,
      } as unknown as IntervalsWellness,
      "a1",
    );
    expect(row.log_date).toBe("2026-11-01");
    expect(row.sleep_hours).toBe(7);
    expect(row.sleep_quality).toBe("1");
    expect(row.sleep_score).toBe(80);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/backend && npx vitest run data/intervals/mapper.test.ts`
Expected: FAIL — `sleepFromRaw is not a function` / not exported.

- [ ] **Step 3: Implement**

In `client.ts`, in `IntervalsWellness`, replace `sleepTime: number | null; // seconds` with:

```ts
  sleepSecs: number | null; // seconds (Intervals.icu field name; NOT sleepTime)
  sleepQuality: number | null;
```

In `mapper.ts`, add above `toWellnessRow`:

```ts
/** Sleep fields from an Intervals.icu wellness payload (also used by the backfill script). */
export function sleepFromRaw(raw: {
  sleepSecs?: number | null;
  sleepQuality?: number | null;
}): { sleep_hours: number | null; sleep_quality: string | null } {
  const secs = raw.sleepSecs;
  return {
    sleep_hours: secs ? Math.round((secs / 3600) * 10) / 10 : null,
    sleep_quality: raw.sleepQuality != null ? String(raw.sleepQuality) : null,
  };
}
```

and in `toWellnessRow` replace the `sleep_hours: e.sleepTime ? … : null,` expression with `...sleepFromRaw(e),` (keep `sleep_score: e.sleepScore,`).

- [ ] **Step 4: Run tests + typecheck**

Run: `cd apps/backend && npx vitest run && npx tsc --noEmit -p .`
Expected: all pass (new file adds 4 tests).

- [ ] **Step 5: Write the backfill script (dry-run by default)**

```ts
// apps/backend/scripts/backfillSleep.ts
// Fills wellness_logs.sleep_hours / sleep_quality from the stored raw_data (no re-sync needed).
// Usage: pnpm tsx scripts/backfillSleep.ts [--apply]
import "dotenv/config";
import { db } from "../db/client.js";
import { sleepFromRaw } from "../data/intervals/mapper.js";

const apply = process.argv.includes("--apply");
const { data, error } = await db
  .from("wellness_logs")
  .select("id, log_date, raw_data")
  .is("sleep_hours", null);
if (error) throw new Error(error.message);

let updated = 0;
let skipped = 0;
for (const row of data ?? []) {
  const s = sleepFromRaw((row.raw_data ?? {}) as Record<string, number | null>);
  if (s.sleep_hours == null && s.sleep_quality == null) {
    skipped++;
    continue;
  }
  if (apply) {
    const { error: upErr } = await db.from("wellness_logs").update(s).eq("id", row.id);
    if (upErr) throw new Error(upErr.message);
  }
  updated++;
}
console.log(`${apply ? "updated" : "would update"} ${updated} rows, skipped ${skipped} (no sleep data)`);
process.exit(0);
```

- [ ] **Step 6: Live check (dry run, then apply)**

Run: `cd apps/backend && pnpm tsx scripts/backfillSleep.ts`
Expected: `would update ~250 rows, skipped ~4`. Then `pnpm tsx scripts/backfillSleep.ts --apply` → `updated ~250 rows`. (Needs no migration: both columns already exist.)

- [ ] **Step 7: Commit**

```bash
git add apps/backend/data/intervals apps/backend/scripts/backfillSleep.ts
git commit -m "$(cat <<'EOF'
fix(sync): map sleepSecs/sleepQuality from Intervals wellness (sleep_hours was always null)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Activity ingest — `feel`, `session_rpe`, chat id, pairing; drop dead `athlete_comment`

**Files:**
- Modify: `apps/backend/data/intervals/client.ts` (`IntervalsActivity`, `fetchActivities` cols), `apps/backend/data/intervals/mapper.ts` (`toActivityRow`, `fromActivityRow`), `packages/shared/src/types/activity.ts`
- Test: `apps/backend/data/intervals/mapper.test.ts` (append)

**Interfaces:**
- Consumes: DB columns from Task 1.
- Produces: `Activity.feel?`, `.sessionRpe?`, `.icuChatId?`, `.pairedEventId?` (all `… | null`, optional) on the shared type.

- [ ] **Step 1: Check who else writes `activities.notes` / `athlete_comments`**

Run: `cd apps/backend && grep -rn "athlete_comments\|\"notes\"\|notes:" --include=*.ts . | grep -v node_modules | grep -i "activities\|activity" | head`
Expected: no writer other than the sync mapper. If another writer exists, do NOT map `description` into `notes` (skip that line in Step 3) and tell the owner.

- [ ] **Step 2: Write the failing test (append to `mapper.test.ts`)**

```ts
import { toActivityRow } from "./mapper.js";
import type { IntervalsActivity } from "./client.js";

describe("toActivityRow", () => {
  const raw = {
    id: "i123",
    start_date_local: "2026-11-02T07:00:00",
    name: "Morning Run",
    type: "Run",
    moving_time: 3600,
    icu_rpe: 3,
    feel: 2,
    session_rpe: 180,
    icu_chat_id: 9876,
    paired_event_id: 5544,
    description: "legs heavy",
  } as unknown as IntervalsActivity;

  it("maps feel, session_rpe, chat id and pairing", () => {
    const row = toActivityRow(raw, "a1");
    expect(row.rpe).toBe(3);
    expect(row.feel).toBe(2);
    expect(row.session_rpe).toBe(180);
    expect(row.icu_chat_id).toBe("9876");
    expect(row.paired_event_id).toBe("5544");
  });

  it("uses null when the optional fields are absent", () => {
    const row = toActivityRow({ ...raw, feel: undefined, icu_chat_id: undefined, paired_event_id: undefined } as unknown as IntervalsActivity, "a1");
    expect(row.feel).toBeNull();
    expect(row.icu_chat_id).toBeNull();
    expect(row.paired_event_id).toBeNull();
  });

  it("no longer maps the non-existent athlete_comment field", () => {
    expect("athlete_comments" in toActivityRow(raw, "a1")).toBe(false);
  });
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `cd apps/backend && npx vitest run data/intervals/mapper.test.ts`
Expected: FAIL (`row.feel` undefined etc.).

- [ ] **Step 4: Implement**

`client.ts` — in `IntervalsActivity` remove `athlete_comment: string | null; …` and add:

```ts
  feel: number | null; // Intervals.icu 1–5 "feel" (separate from icu_rpe)
  session_rpe: number | null;
  icu_chat_id: number | string | null; // present when the activity has a chat thread
  paired_event_id: number | string | null; // calendar event this activity was paired to
  description: string | null;
```

`fetchActivities` — append to the end of the `cols=` list (before the closing backtick): `,feel,session_rpe,icu_chat_id,paired_event_id,description`.

`mapper.ts` `toActivityRow` — replace `rpe: a.icu_rpe,\n    athlete_comments: a.athlete_comment,` with:

```ts
    rpe: a.icu_rpe,
    feel: a.feel ?? null,
    session_rpe: a.session_rpe ?? null,
    icu_chat_id: a.icu_chat_id != null ? String(a.icu_chat_id) : null,
    paired_event_id: a.paired_event_id != null ? String(a.paired_event_id) : null,
    notes: a.description ?? null, // omit this line if Step 1 found another writer of activities.notes
```

`fromActivityRow` — add after `rpe: r.rpe ?? null,`:

```ts
    feel: r.feel ?? null,
    sessionRpe: r.session_rpe ?? null,
    icuChatId: r.icu_chat_id ?? null,
    pairedEventId: r.paired_event_id ?? null,
```

`packages/shared/src/types/activity.ts` — add after `rpe`:

```ts
  feel?: number | null; // Intervals.icu 1–5 feel
  sessionRpe?: number | null;
  icuChatId?: string | null;
  pairedEventId?: string | null; // calendar event id this activity was paired to
```

- [ ] **Step 5: Rebuild shared, run tests + typecheck**

Run: `cd /Users/andres.roget/Documents/private/intervals && pnpm --filter @intervals/shared build && cd apps/backend && npx tsc --noEmit -p . && npx vitest run`
Expected: build ok, tsc clean, all tests pass.

- [ ] **Step 6: Live check (needs Task 1 migration applied)**

Run: `cd apps/backend && pnpm sync` then run the read-only probe: `pnpm tsx -e "import('dotenv/config').then(async()=>{const {db}=await import('./db/client.js');const {count}=await db.from('activities').select('*',{count:'exact',head:true}).not('feel','is',null);console.log('activities with feel:',count)})"`
Expected: a count near 88 (RPE/feel are logged on ~43% of sessions).

- [ ] **Step 7: Commit**

```bash
git add apps/backend/data/intervals packages/shared/src/types/activity.ts
git commit -m "$(cat <<'EOF'
feat(sync): ingest feel, session_rpe, chat id and event pairing; drop dead athlete_comment mapping

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Intervals client — event create (with `external_id`), update, delete, find, fetch; typed API errors

**Files:**
- Modify: `apps/backend/data/intervals/client.ts`
- Create: `apps/backend/data/intervals/client.test.ts`

**Interfaces:**
- Produces (all exported from `client.ts`):
  - `class IntervalsApiError extends Error { status: number; body: string }`
  - `interface WorkoutEventParams { name: string; sport: string; durationMin: number; description: string; date: string; externalId?: string }`
  - `buildWorkoutEventPayload(p: WorkoutEventParams): Record<string, unknown>`
  - `createWorkoutEvent(p: WorkoutEventParams): Promise<IntervalsEvent>` (signature changed: `date` now required)
  - `updateWorkoutEvent(eventId: string, p: WorkoutEventParams): Promise<IntervalsEvent>`
  - `deleteWorkoutEvent(eventId: string): Promise<void>`
  - `findEventByExternalId(date: string, externalId: string): Promise<IntervalsEvent | null>`
  - `interface IntervalsCalendarEvent { id: number | string; category: string; start_date_local: string; name: string; external_id?: string | null; paired_activity_id?: number | string | null }`
  - `fetchEvents(oldest: string, newest: string): Promise<IntervalsCalendarEvent[]>`

- [ ] **Step 1: Write the failing tests**

```ts
// apps/backend/data/intervals/client.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  IntervalsApiError,
  buildWorkoutEventPayload,
  createWorkoutEvent,
  updateWorkoutEvent,
  deleteWorkoutEvent,
  findEventByExternalId,
} from "./client.js";

const params = {
  name: "Run — easy 45min",
  sport: "run",
  durationMin: 45,
  description: "- 45m 60-70% LTHR",
  date: "2026-12-01",
  externalId: "coach:a1:2026-12-01",
};

function mockFetch(impl: (url: string, init?: RequestInit) => Response) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => impl(url, init));
  vi.stubGlobal("fetch", fn);
  return fn;
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  process.env.INTERVALS_ATHLETE_ID = "i1";
  process.env.INTERVALS_API_KEY = "k";
});
afterEach(() => vi.unstubAllGlobals());

describe("buildWorkoutEventPayload", () => {
  it("builds a WORKOUT event with external_id and mapped type", () => {
    const p = buildWorkoutEventPayload(params);
    expect(p.category).toBe("WORKOUT");
    expect(p.type).toBe("Run");
    expect(p.external_id).toBe("coach:a1:2026-12-01");
    expect(p.moving_time).toBe(45 * 60);
    expect(p.start_date_local).toBe("2026-12-01T07:00:00");
  });

  it("omits external_id when not provided", () => {
    expect("external_id" in buildWorkoutEventPayload({ ...params, externalId: undefined })).toBe(false);
  });
});

describe("event requests", () => {
  it("createWorkoutEvent POSTs the payload", async () => {
    const f = mockFetch(() => json({ id: 77, name: params.name }));
    const ev = await createWorkoutEvent(params);
    expect(ev.id).toBe(77);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/athlete/i1/events");
    expect(init.method).toBe("POST");
  });

  it("updateWorkoutEvent PUTs to the event id", async () => {
    const f = mockFetch(() => json({ id: 77 }));
    await updateWorkoutEvent("77", params);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/athlete/i1/events/77");
    expect(init.method).toBe("PUT");
  });

  it("deleteWorkoutEvent tolerates an empty response body", async () => {
    mockFetch(() => new Response("", { status: 200 }));
    await expect(deleteWorkoutEvent("77")).resolves.toBeUndefined();
  });

  it("throws IntervalsApiError carrying the HTTP status", async () => {
    mockFetch(() => new Response("not found", { status: 404 }));
    await expect(updateWorkoutEvent("99", params)).rejects.toMatchObject({
      name: "IntervalsApiError",
      status: 404,
    });
    await expect(updateWorkoutEvent("99", params)).rejects.toBeInstanceOf(IntervalsApiError);
  });

  it("findEventByExternalId returns the matching event or null", async () => {
    mockFetch(() =>
      json([
        { id: 1, external_id: "other" },
        { id: 2, external_id: "coach:a1:2026-12-01" },
      ]),
    );
    expect((await findEventByExternalId("2026-12-01", "coach:a1:2026-12-01"))?.id).toBe(2);
    expect(await findEventByExternalId("2026-12-01", "missing")).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/backend && npx vitest run data/intervals/client.test.ts`
Expected: FAIL — exports don't exist.

- [ ] **Step 3: Implement in `client.ts`**

Add after `getCredentials`/`authHeader`:

```ts
export class IntervalsApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
  ) {
    super(`Intervals.icu API error ${status}: ${body}`);
    this.name = "IntervalsApiError";
  }
}
```

In `request` and `postRequest`, replace the `throw new Error(\`Intervals.icu API error …\`)` with `throw new IntervalsApiError(response.status, await response.text());`.

Add below `postRequest`:

```ts
async function sendRequest<T>(
  method: "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T | null> {
  const { apiKey } = getCredentials();
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: authHeader(apiKey),
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw new IntervalsApiError(response.status, await response.text());
  }
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : null;
}
```

(Open the existing file and keep the exact existing `Authorization` header expression used by `request` — `authHeader(apiKey)`.)

Replace the existing `createWorkoutEvent` (and its doc comment) with:

```ts
export interface WorkoutEventParams {
  name: string;
  sport: string;
  durationMin: number;
  description: string;
  date: string; // YYYY-MM-DD
  /** Stable id used to de-duplicate pushes (e.g. `coach:{athlete}:{date}`). */
  externalId?: string;
}

export function buildWorkoutEventPayload(p: WorkoutEventParams): Record<string, unknown> {
  const type = SPORT_TYPE_MAP[p.sport] ?? "Workout";
  const startLocal = `${p.date}T07:00:00`;
  const endLocal = new Date(
    new Date(`${p.date}T07:00:00`).getTime() + p.durationMin * 60 * 1000,
  )
    .toISOString()
    .replace("Z", "");
  return {
    category: "WORKOUT",
    start_date_local: startLocal,
    end_date_local: endLocal,
    type,
    name: p.name,
    description: p.description,
    moving_time: p.durationMin * 60,
    ...(p.externalId ? { external_id: p.externalId } : {}),
  };
}

/** Create a planned workout event on the Intervals.icu calendar. */
export async function createWorkoutEvent(p: WorkoutEventParams): Promise<IntervalsEvent> {
  const { athleteId } = getCredentials();
  return postRequest<IntervalsEvent>(`/athlete/${athleteId}/events`, buildWorkoutEventPayload(p));
}

/** Update an existing calendar event in place. */
export async function updateWorkoutEvent(eventId: string, p: WorkoutEventParams): Promise<IntervalsEvent> {
  const { athleteId } = getCredentials();
  return (await sendRequest<IntervalsEvent>(
    "PUT",
    `/athlete/${athleteId}/events/${eventId}`,
    buildWorkoutEventPayload(p),
  )) as IntervalsEvent;
}

export async function deleteWorkoutEvent(eventId: string): Promise<void> {
  const { athleteId } = getCredentials();
  await sendRequest<unknown>("DELETE", `/athlete/${athleteId}/events/${eventId}`);
}

export interface IntervalsCalendarEvent {
  id: number | string;
  category: string;
  start_date_local: string;
  name: string;
  external_id?: string | null;
  paired_activity_id?: number | string | null;
}

/** Calendar events in a date range (all categories). */
export async function fetchEvents(oldest: string, newest: string): Promise<IntervalsCalendarEvent[]> {
  const { athleteId } = getCredentials();
  return request<IntervalsCalendarEvent[]>(
    `/athlete/${athleteId}/events?oldest=${oldest}&newest=${newest}`,
  );
}

/** Find a calendar event on `date` by our own external_id (de-duplication). */
export async function findEventByExternalId(date: string, externalId: string): Promise<IntervalsEvent | null> {
  const events = await fetchEvents(date, date);
  const hit = events.find((e) => e.external_id === externalId);
  return hit ? ({ id: String(hit.id), start_date_local: hit.start_date_local, name: hit.name, type: "" } as IntervalsEvent) : null;
}
```

- [ ] **Step 4: Run tests + typecheck**

Run: `cd apps/backend && npx vitest run && npx tsc --noEmit -p .`
Expected: all pass, EXCEPT `tsc` will flag the existing `createWorkoutEvent({ …, date })` call in `api/routes/workout.ts` because `date` is now required. Make the minimal compatibility fix in this same commit (the full route rewrite is Task 6): in that call change `date,` to `date: date ?? new Date().toISOString().slice(0, 10),`. Re-run `npx tsc --noEmit -p .` → clean.

- [ ] **Step 5: Commit**

```bash
git add apps/backend/data/intervals/client.ts apps/backend/data/intervals/client.test.ts apps/backend/api/routes/workout.ts
git commit -m "$(cat <<'EOF'
feat(intervals): event update/delete/find/fetch, external_id de-duplication, typed API errors

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Pure `commitPrescription`

**Files:**
- Create: `apps/backend/data/intervals/commit.ts`, `apps/backend/data/intervals/commit.test.ts`

**Interfaces:**
- Consumes: `WorkoutEventParams`, `IntervalsApiError` from `client.ts`.
- Produces:
  - `interface CommitRow { athleteId: string; workoutDate: string; sport: string; intensity: string; durationMin: number; structure: string; providerEventId: string | null; committedAt: string | null }`
  - `interface CommitDeps { findEvent(date: string, externalId: string): Promise<{ id: string | number } | null>; createEvent(p: WorkoutEventParams): Promise<{ id: string | number }>; updateEvent(eventId: string, p: WorkoutEventParams): Promise<unknown>; saveCommit(athleteId: string, date: string, c: { providerEventId: string; committedAt: string }): Promise<void> }`
  - `externalIdFor(athleteId: string, date: string): string`, `eventNameFor(row: Pick<CommitRow, "sport" | "intensity" | "durationMin">): string`
  - `commitPrescription(deps: CommitDeps, row: CommitRow, now: Date): Promise<{ eventId: string; created: boolean }>`

- [ ] **Step 1: Write the failing tests**

```ts
// apps/backend/data/intervals/commit.test.ts
import { describe, it, expect, vi } from "vitest";
import { commitPrescription, externalIdFor, eventNameFor, type CommitDeps, type CommitRow } from "./commit.js";
import { IntervalsApiError } from "./client.js";

const row: CommitRow = {
  athleteId: "a1",
  workoutDate: "2026-12-01",
  sport: "run",
  intensity: "easy",
  durationMin: 45,
  structure: "- 45m 60-70% LTHR",
  providerEventId: null,
  committedAt: null,
};
const NOW = new Date("2026-12-01T06:30:00Z");

function makeDeps(over: Partial<CommitDeps> = {}): CommitDeps & { saved: unknown[] } {
  const saved: unknown[] = [];
  return {
    saved,
    findEvent: vi.fn(async () => null),
    createEvent: vi.fn(async () => ({ id: 101 })),
    updateEvent: vi.fn(async () => ({})),
    saveCommit: vi.fn(async (_a, _d, c) => {
      saved.push(c);
    }),
    ...over,
  };
}

describe("helpers", () => {
  it("builds a stable external id and event name", () => {
    expect(externalIdFor("a1", "2026-12-01")).toBe("coach:a1:2026-12-01");
    expect(eventNameFor(row)).toBe("Run — easy 45min");
  });
});

describe("commitPrescription", () => {
  it("creates a new event when none exists and records the commit", async () => {
    const deps = makeDeps();
    const r = await commitPrescription(deps, row, NOW);
    expect(r).toEqual({ eventId: "101", created: true });
    expect(deps.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: "coach:a1:2026-12-01", date: "2026-12-01" }),
    );
    expect(deps.saved).toEqual([{ providerEventId: "101", committedAt: NOW.toISOString() }]);
  });

  it("updates in place when the row already has a provider event id (no duplicate)", async () => {
    const deps = makeDeps();
    const r = await commitPrescription(deps, { ...row, providerEventId: "55", committedAt: "2026-11-30T10:00:00.000Z" }, NOW);
    expect(r).toEqual({ eventId: "55", created: false });
    expect(deps.updateEvent).toHaveBeenCalledWith("55", expect.any(Object));
    expect(deps.createEvent).not.toHaveBeenCalled();
    expect(deps.saved).toEqual([{ providerEventId: "55", committedAt: "2026-11-30T10:00:00.000Z" }]);
  });

  it("adopts an existing event with the same external id instead of creating a duplicate", async () => {
    const deps = makeDeps({ findEvent: vi.fn(async () => ({ id: 88 })) });
    const r = await commitPrescription(deps, row, NOW);
    expect(r).toEqual({ eventId: "88", created: false });
    expect(deps.createEvent).not.toHaveBeenCalled();
    expect(deps.updateEvent).toHaveBeenCalledWith("88", expect.any(Object));
  });

  it("re-creates when the stored event was deleted in Intervals (404 on update)", async () => {
    const deps = makeDeps({
      updateEvent: vi.fn(async () => {
        throw new IntervalsApiError(404, "gone");
      }),
    });
    const r = await commitPrescription(deps, { ...row, providerEventId: "55" }, NOW);
    expect(r).toEqual({ eventId: "101", created: true });
  });

  it("rethrows non-404 errors and records nothing", async () => {
    const deps = makeDeps({
      updateEvent: vi.fn(async () => {
        throw new IntervalsApiError(500, "boom");
      }),
    });
    await expect(commitPrescription(deps, { ...row, providerEventId: "55" }, NOW)).rejects.toMatchObject({ status: 500 });
    expect(deps.saveCommit).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/backend && npx vitest run data/intervals/commit.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// apps/backend/data/intervals/commit.ts
/**
 * Pure commit logic: pushing a prescription to the calendar provider is the
 * athlete's "commit". Idempotent — re-pushing updates the same event.
 * No db/client access here (injected via CommitDeps) so it is unit-testable.
 */
import { IntervalsApiError, type WorkoutEventParams } from "./client.js";

export interface CommitRow {
  athleteId: string;
  workoutDate: string;
  sport: string;
  intensity: string;
  durationMin: number;
  structure: string;
  providerEventId: string | null;
  committedAt: string | null;
}

export interface CommitDeps {
  findEvent(date: string, externalId: string): Promise<{ id: string | number } | null>;
  createEvent(p: WorkoutEventParams): Promise<{ id: string | number }>;
  updateEvent(eventId: string, p: WorkoutEventParams): Promise<unknown>;
  saveCommit(
    athleteId: string,
    date: string,
    c: { providerEventId: string; committedAt: string },
  ): Promise<void>;
}

export function externalIdFor(athleteId: string, date: string): string {
  return `coach:${athleteId}:${date}`;
}

export function eventNameFor(row: Pick<CommitRow, "sport" | "intensity" | "durationMin">): string {
  return `${row.sport.charAt(0).toUpperCase() + row.sport.slice(1)} — ${row.intensity} ${row.durationMin}min`;
}

export async function commitPrescription(
  deps: CommitDeps,
  row: CommitRow,
  now: Date,
): Promise<{ eventId: string; created: boolean }> {
  const params: WorkoutEventParams = {
    name: eventNameFor(row),
    sport: row.sport,
    durationMin: row.durationMin,
    description: row.structure,
    date: row.workoutDate,
    externalId: externalIdFor(row.athleteId, row.workoutDate),
  };

  let eventId: string | null = null;
  let created = false;

  if (row.providerEventId) {
    try {
      await deps.updateEvent(row.providerEventId, params);
      eventId = row.providerEventId;
    } catch (err) {
      // Event deleted in Intervals → fall through and re-create. Anything else is a real failure.
      if (!(err instanceof IntervalsApiError && err.status === 404)) throw err;
    }
  }

  if (!eventId) {
    const existing = await deps.findEvent(row.workoutDate, params.externalId!);
    if (existing) {
      eventId = String(existing.id);
      await deps.updateEvent(eventId, params);
    } else {
      eventId = String((await deps.createEvent(params)).id);
      created = true;
    }
  }

  await deps.saveCommit(row.athleteId, row.workoutDate, {
    providerEventId: eventId,
    committedAt: row.committedAt ?? now.toISOString(),
  });
  return { eventId, created };
}
```

- [ ] **Step 4: Run tests**

Run: `cd apps/backend && npx vitest run data/intervals/commit.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/backend/data/intervals/commit.ts apps/backend/data/intervals/commit.test.ts
git commit -m "$(cat <<'EOF'
feat(intervals): idempotent commitPrescription (create/update/adopt/recreate)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Push route rework + glue + frontend caller

**Files:**
- Create: `apps/backend/data/intervals/commitDeps.ts`
- Modify: `apps/backend/api/routes/workout.ts`, `apps/backend/data/intervals/mapper.ts` (`fromPrescribedWorkoutRow`), `packages/shared/src/types/` (the file that defines `PrescribedWorkout`), `apps/frontend/app/[locale]/(protected)/dashboard/page.tsx`

**Interfaces:**
- Consumes: `commitPrescription`, `CommitDeps`, `CommitRow` (Task 5); `createWorkoutEvent`, `updateWorkoutEvent`, `findEventByExternalId` (Task 4); `getTodayDate` from `utils/dates.js`.
- Produces: `intervalsCommitDeps(): CommitDeps` from `commitDeps.ts`; `PrescribedWorkout.providerEventId?`/`.committedAt?`; route contract `POST /workout/:athleteId/push` body `{ date?: string; workout?: CoachOutput }` → `{ event: { id: string }, created: boolean }`.

- [ ] **Step 1: Add the commit fields to the shared type and mapper**

Find the type: `grep -rn "interface PrescribedWorkout" packages/shared/src`. Add to it:

```ts
  providerEventId?: string | null; // calendar provider event id once pushed
  committedAt?: string | null; // when the athlete pushed (committed) this workout
```

Rebuild: `pnpm --filter @intervals/shared build`. In `mapper.ts` `fromPrescribedWorkoutRow` add after `completed`:

```ts
    providerEventId: r.provider_event_id ?? null,
    committedAt: r.committed_at ?? null,
```

- [ ] **Step 2: Write `commitDeps.ts`**

```ts
// apps/backend/data/intervals/commitDeps.ts
import { db } from "../../db/client.js";
import { createWorkoutEvent, updateWorkoutEvent, findEventByExternalId } from "./client.js";
import type { CommitDeps } from "./commit.js";

/** Real (Intervals.icu + Supabase) implementation of the injected commit dependencies. */
export function intervalsCommitDeps(): CommitDeps {
  return {
    findEvent: (date, externalId) => findEventByExternalId(date, externalId),
    createEvent: (p) => createWorkoutEvent(p),
    updateEvent: (id, p) => updateWorkoutEvent(id, p),
    saveCommit: async (athleteId, date, c) => {
      const { error } = await db
        .from("prescribed_workouts")
        .update({
          provider: "intervals",
          provider_event_id: c.providerEventId,
          committed_at: c.committedAt,
          provider_sync_pending: false,
        })
        .eq("athlete_id", athleteId)
        .eq("workout_date", date);
      if (error) throw new Error(`Failed to record commit: ${error.message}`);
    },
  };
}
```

- [ ] **Step 3: Rewrite the push route**

In `apps/backend/api/routes/workout.ts`: change the `createWorkoutEvent` import to
`import { intervalsCommitDeps } from "../../data/intervals/commitDeps.js";`, add
`import { commitPrescription } from "../../data/intervals/commit.js";`, `import { loadPrescribedWorkouts } from "../../db/loaders.js";`, `import { db } from "../../db/client.js";`, `import { getTodayDate } from "../../utils/dates.js";` (merge with existing imports; `db` may need adding). Replace the whole `workout.post("/:athleteId/push", …)` handler with:

```ts
/**
 * POST /workout/:athleteId/push
 * Body: { date?: string, workout?: CoachOutput }
 * - { date }            → push the STORED prescription for that date (dashboard).
 * - { workout, date? }  → ad hoc workout (workout/new): stored as that day's prescription, then pushed.
 * Idempotent: re-pushing updates the same Intervals.icu event (external_id de-dup).
 * Records provider_event_id + committed_at on the prescription (the athlete's commit).
 */
workout.post("/:athleteId/push", async (c) => {
  const athleteId = c.req.param("athleteId");
  const body = await c.req.json<{ workout?: CoachOutput; date?: string }>();
  const date = body.date ?? getTodayDate();

  const [existing] = await loadPrescribedWorkouts(athleteId, { from: date, to: date });

  if (body.workout) {
    if (existing?.committedAt) {
      return c.json({ error: `A workout for ${date} is already pushed to Intervals.icu` }, 409);
    }
    const w = body.workout;
    const { error } = await db.from("prescribed_workouts").upsert(
      {
        athlete_id: athleteId,
        workout_date: date,
        sport: w.sport,
        duration_min: w.durationMin,
        intensity: w.intensity,
        session_type: w.sessionType ?? null,
        energy_system: w.energySystem ?? null,
        structure: w.workoutStructure,
        rationale: w.rationale,
        agent_output: w,
      },
      { onConflict: "athlete_id,workout_date" },
    );
    if (error) return c.json({ error: error.message }, 500);
  } else if (!existing) {
    return c.json({ error: `No prescribed workout found for ${date}` }, 404);
  }

  const [row] = await loadPrescribedWorkouts(athleteId, { from: date, to: date });
  if (!row?.sport || row.durationMin == null || !row.intensity) {
    return c.json({ error: "Prescription is incomplete (sport, duration and intensity are required)" }, 422);
  }

  const result = await commitPrescription(
    intervalsCommitDeps(),
    {
      athleteId,
      workoutDate: date,
      sport: row.sport,
      intensity: row.intensity,
      durationMin: row.durationMin,
      structure:
        typeof row.structure === "string"
          ? row.structure
          : ((row.agentOutput as { workoutStructure?: string } | null)?.workoutStructure ?? ""),
      providerEventId: row.providerEventId ?? null,
      committedAt: row.committedAt ?? null,
    },
    new Date(),
  );
  return c.json({ event: { id: result.eventId }, created: result.created });
});
```

- [ ] **Step 4: Typecheck + tests**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run`
Expected: clean / all pass.

- [ ] **Step 5: Frontend — dashboard PushButton sends the date**

Run: `grep -n "workout_date\|interface Workout" "apps/frontend/app/[locale]/(protected)/dashboard/page.tsx" | head` to confirm the `Workout` type has `workout_date` (the `/analysis/:id/today` route returns the raw row). If missing, add `workout_date: string;` to that interface. Then in `PushButton.push()` replace `body: JSON.stringify({ workout: workout.agent_output }),` with `body: JSON.stringify({ date: workout.workout_date }),`.
`WorkoutForm.tsx` (ad hoc) needs no change: it sends `{ workout }` and the route stores+pushes it for today.

- [ ] **Step 6: Frontend typecheck**

Run: `cd apps/frontend && npx tsc --noEmit -p .`
Expected: clean.

- [ ] **Step 7: Live check (needs migration applied; creates ONE real calendar event — ask the owner first, or skip and verify by code review)**

With the dev backend running (`pnpm dev` in `apps/backend`), push today's stored prescription twice from the dashboard (or `curl -X POST localhost:7000/workout/$INTERVALS_ATHLETE_ID/push -H 'content-type: application/json' -d '{"date":"<today>"}'` twice).
Expected: both return the SAME `event.id`; the first `created: true`, the second `created: false`; the Intervals calendar shows one event; `prescribed_workouts.provider_event_id`/`committed_at` set.

- [ ] **Step 8: Commit**

```bash
git add apps/backend packages/shared apps/frontend
git commit -m "$(cat <<'EOF'
feat(push): push by date, store provider_event_id/committed_at, de-duplicate via external_id

POST /workout/:id/push now pushes the stored prescription (or stores an ad hoc
workout first). Re-pushing updates the same Intervals.icu event.

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Link historical pushed events (matcher + dry-run script)

**Files:**
- Create: `apps/backend/data/intervals/eventLinker.ts`, `apps/backend/data/intervals/eventLinker.test.ts`, `apps/backend/scripts/linkPushedEvents.ts`

**Interfaces:**
- Consumes: `IntervalsCalendarEvent` (Task 4), `eventNameFor`, `externalIdFor` (Task 5).
- Produces: `matchEventsToPrescriptions(events: IntervalsCalendarEvent[], prescriptions: { workoutDate: string; sport: string; intensity: string; durationMin: number }[]): { matches: { date: string; eventId: string }[]; unmatchedEvents: IntervalsCalendarEvent[]; unmatchedDates: string[] }`

- [ ] **Step 1: Write the failing tests**

```ts
// apps/backend/data/intervals/eventLinker.test.ts
import { describe, it, expect } from "vitest";
import { matchEventsToPrescriptions } from "./eventLinker.js";
import type { IntervalsCalendarEvent } from "./client.js";

const ev = (id: number, date: string, name: string, category = "WORKOUT"): IntervalsCalendarEvent => ({
  id,
  category,
  start_date_local: `${date}T07:00:00`,
  name,
});
const rx = (date: string, sport = "run", intensity = "easy", durationMin = 45) => ({
  workoutDate: date,
  sport,
  intensity,
  durationMin,
});

describe("matchEventsToPrescriptions", () => {
  it("matches a workout event to the prescription on the same date with the same name", () => {
    const r = matchEventsToPrescriptions([ev(1, "2026-11-02", "Run — easy 45min")], [rx("2026-11-02")]);
    expect(r.matches).toEqual([{ date: "2026-11-02", eventId: "1" }]);
    expect(r.unmatchedEvents).toEqual([]);
  });

  it("tolerates dash and case differences in the name", () => {
    const r = matchEventsToPrescriptions([ev(2, "2026-11-03", "run - EASY 45min")], [rx("2026-11-03")]);
    expect(r.matches).toHaveLength(1);
  });

  it("ignores non-workout events and leaves unmatched ones flagged", () => {
    const r = matchEventsToPrescriptions(
      [ev(3, "2026-11-04", "Coach Notes", "NOTE"), ev(4, "2026-11-05", "Something else")],
      [rx("2026-11-04"), rx("2026-11-05")],
    );
    expect(r.matches).toEqual([]);
    expect(r.unmatchedEvents.map((e) => e.id)).toEqual([4]);
    expect(r.unmatchedDates).toEqual(["2026-11-04", "2026-11-05"]);
  });

  it("skips ambiguous matches (two identical events on one day)", () => {
    const r = matchEventsToPrescriptions(
      [ev(5, "2026-11-06", "Run — easy 45min"), ev(6, "2026-11-06", "Run — easy 45min")],
      [rx("2026-11-06")],
    );
    expect(r.matches).toEqual([]);
    expect(r.unmatchedDates).toEqual(["2026-11-06"]);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/backend && npx vitest run data/intervals/eventLinker.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// apps/backend/data/intervals/eventLinker.ts
/** Pure: link historical Intervals.icu WORKOUT events to stored prescriptions by date + name. */
import type { IntervalsCalendarEvent } from "./client.js";
import { eventNameFor } from "./commit.js";

const norm = (s: string) => s.toLowerCase().replace(/[—–-]/g, "-").replace(/\s+/g, " ").trim();

export function matchEventsToPrescriptions(
  events: IntervalsCalendarEvent[],
  prescriptions: { workoutDate: string; sport: string; intensity: string; durationMin: number }[],
): {
  matches: { date: string; eventId: string }[];
  unmatchedEvents: IntervalsCalendarEvent[];
  unmatchedDates: string[];
} {
  const workouts = events.filter((e) => e.category === "WORKOUT");
  const matches: { date: string; eventId: string }[] = [];
  const unmatchedDates: string[] = [];
  const usedEventIds = new Set<string>();

  for (const p of prescriptions) {
    const want = norm(eventNameFor(p));
    const candidates = workouts.filter(
      (e) => e.start_date_local.slice(0, 10) === p.workoutDate && norm(e.name) === want,
    );
    if (candidates.length === 1) {
      matches.push({ date: p.workoutDate, eventId: String(candidates[0].id) });
      usedEventIds.add(String(candidates[0].id));
    } else {
      unmatchedDates.push(p.workoutDate);
    }
  }
  return {
    matches,
    unmatchedEvents: workouts.filter((e) => !usedEventIds.has(String(e.id))),
    unmatchedDates,
  };
}
```

- [ ] **Step 4: Run tests**

Run: `cd apps/backend && npx vitest run data/intervals/eventLinker.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Write the script (dry-run default)**

```ts
// apps/backend/scripts/linkPushedEvents.ts
// Links already-pushed Intervals.icu workout events to prescribed_workouts rows
// (sets provider/provider_event_id/committed_at). Unmatched events are only reported — never deleted.
// Usage: pnpm tsx scripts/linkPushedEvents.ts [--apply]
import "dotenv/config";
import { db } from "../db/client.js";
import { fetchEvents } from "../data/intervals/client.js";
import { matchEventsToPrescriptions } from "../data/intervals/eventLinker.js";
import { loadPrescribedWorkouts } from "../db/loaders.js";

const apply = process.argv.includes("--apply");
const athleteId = process.env.INTERVALS_ATHLETE_ID!;

const all = await loadPrescribedWorkouts(athleteId, {});
const unlinked = all.filter((r) => !r.providerEventId && r.sport && r.intensity && r.durationMin != null);
if (!unlinked.length) {
  console.log("Nothing to link.");
  process.exit(0);
}
const oldest = unlinked[0].workoutDate;
const newest = unlinked[unlinked.length - 1].workoutDate;
const events = await fetchEvents(oldest, newest);

const { matches, unmatchedEvents, unmatchedDates } = matchEventsToPrescriptions(
  events,
  unlinked.map((r) => ({ workoutDate: r.workoutDate, sport: r.sport!, intensity: r.intensity!, durationMin: r.durationMin! })),
);

console.log(`${events.length} calendar events fetched (${oldest}→${newest})`);
console.log(`matched ${matches.length} | prescriptions without an event ${unmatchedDates.length} | workout events without a prescription ${unmatchedEvents.length}`);
for (const e of unmatchedEvents.slice(0, 20)) console.log(`  unlinked event ${e.id} ${e.start_date_local.slice(0, 10)} "${e.name}"`);

if (apply) {
  for (const m of matches) {
    const { error } = await db
      .from("prescribed_workouts")
      .update({ provider: "intervals", provider_event_id: m.eventId, committed_at: `${m.date}T07:00:00Z` })
      .eq("athlete_id", athleteId)
      .eq("workout_date", m.date)
      .is("provider_event_id", null);
    if (error) throw new Error(error.message);
  }
  console.log(`linked ${matches.length} rows`);
} else {
  console.log("dry run — re-run with --apply to write");
}
process.exit(0);
```

- [ ] **Step 6: Live dry run (needs migration applied)**

Run: `cd apps/backend && pnpm tsx scripts/linkPushedEvents.ts`
Expected: roughly `matched ~140`, with the remaining prescriptions/events listed for review. Show the owner the numbers; run `--apply` only after they agree.

- [ ] **Step 7: Commit**

```bash
git add apps/backend/data/intervals/eventLinker.ts apps/backend/data/intervals/eventLinker.test.ts apps/backend/scripts/linkPushedEvents.ts
git commit -m "$(cat <<'EOF'
feat(intervals): matcher + dry-run script linking historical pushed events to prescriptions

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: tz-safe `getDayOfWeek` + `cycleWeekBounds`

**Files:**
- Modify: `apps/backend/data/processors/cycleTracker.ts`, `apps/backend/package.json`
- Create: `apps/backend/data/processors/cycleTracker.test.ts`

**Interfaces:**
- Produces: `getDayOfWeek(isoDate: string): string` (now UTC-based, runtime-timezone independent); `cycleWeekBounds(cycleStartDate: string, date: string): { weekStart: string; weekEnd: string; weekNumber: 1 | 2 | 3 | 4 }`.

- [ ] **Step 1: Write the failing tests**

```ts
// apps/backend/data/processors/cycleTracker.test.ts
import { describe, it, expect } from "vitest";
import { getDayOfWeek, getCyclePosition, cycleWeekBounds } from "./cycleTracker.js";

describe("getDayOfWeek", () => {
  it("returns the weekday of the calendar date regardless of the runtime timezone", () => {
    expect(getDayOfWeek("2026-05-04")).toBe("monday");
    expect(getDayOfWeek("2026-05-10")).toBe("sunday");
    expect(getDayOfWeek("2026-11-29")).toBe("sunday");
  });
});

describe("cycleWeekBounds", () => {
  it("returns the 7-day cycle week containing the date", () => {
    expect(cycleWeekBounds("2026-05-04", "2026-05-13")).toEqual({
      weekStart: "2026-05-11",
      weekEnd: "2026-05-17",
      weekNumber: 2,
    });
  });

  it("handles the first day and the last day of a week", () => {
    expect(cycleWeekBounds("2026-05-04", "2026-05-04").weekStart).toBe("2026-05-04");
    expect(cycleWeekBounds("2026-05-04", "2026-05-10").weekEnd).toBe("2026-05-10");
  });

  it("wraps into later 28-day blocks", () => {
    // Block 2 starts 2026-06-01 (28 days after 2026-05-04); 2026-06-09 is day 9 → week 2 of block 2.
    expect(cycleWeekBounds("2026-05-04", "2026-06-09")).toEqual({
      weekStart: "2026-06-08",
      weekEnd: "2026-06-14",
      weekNumber: 2,
    });
  });

  it("agrees with getCyclePosition on the week number", () => {
    expect(cycleWeekBounds("2026-05-04", "2026-05-20").weekNumber).toBe(getCyclePosition("2026-05-04", "2026-05-20").weekNumber);
  });
});
```

- [ ] **Step 2: Add a timezone test script and run it to verify it fails**

In `apps/backend/package.json` `scripts` add: `"test:tz": "TZ=America/Los_Angeles vitest run data/processors/cycleTracker.test.ts",`
Run: `cd apps/backend && pnpm test:tz`
Expected: FAIL — `cycleWeekBounds` missing, and `getDayOfWeek("2026-05-04")` returns `"sunday"` under `America/Los_Angeles` (the bug).

- [ ] **Step 3: Implement in `cycleTracker.ts`**

Replace `getDayOfWeek`:

```ts
export function getDayOfWeek(isoDate: string): string {
  // Parse as UTC midnight and read the UTC weekday: independent of the runtime timezone.
  return DAYS_OF_WEEK[new Date(isoDate.slice(0, 10) + "T00:00:00Z").getUTCDay()];
}
```

Add at the end of the file:

```ts
/**
 * The 7-day cycle week (not calendar week) containing `date`, plus its 1–4 number.
 * Weeks start on the weekday of `cycleStartDate`.
 */
export function cycleWeekBounds(
  cycleStartDate: string,
  date: string,
): { weekStart: string; weekEnd: string; weekNumber: 1 | 2 | 3 | 4 } {
  const { blockStart } = computeCurrentBlockBounds(cycleStartDate, date);
  const { weekNumber } = getCyclePosition(cycleStartDate, date);
  const weekStart = addDays(blockStart, (weekNumber - 1) * 7);
  return { weekStart, weekEnd: addDays(weekStart, 6), weekNumber };
}
```

- [ ] **Step 4: Run in both timezones**

Run: `cd apps/backend && pnpm test:tz && npx vitest run && npx tsc --noEmit -p .`
Expected: all pass (also under `TZ=America/Los_Angeles`).

- [ ] **Step 5: Commit**

```bash
git add apps/backend/data/processors/cycleTracker.ts apps/backend/data/processors/cycleTracker.test.ts apps/backend/package.json
git commit -m "$(cat <<'EOF'
fix(cycle): timezone-safe getDayOfWeek; add cycleWeekBounds

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: `addDays`, `todayFor(tz, now)`, and profile timezone

**Files:**
- Modify: `apps/backend/utils/dates.ts`, `apps/backend/db/loaders.ts` (`loadProfile`), `packages/shared/src/types/athlete.ts`
- Create: `apps/backend/utils/dates.test.ts`

**Interfaces:**
- Produces: `addDays(date: string, n: number): string` (UTC calendar arithmetic on `YYYY-MM-DD`); `todayFor(timeZone: string, now?: Date): string` (athlete-local calendar date, falls back to UTC on an invalid zone); `AthleteProfile.timezone?: string`.

- [ ] **Step 1: Write the failing tests**

```ts
// apps/backend/utils/dates.test.ts
import { describe, it, expect } from "vitest";
import { addDays, todayFor } from "./dates.js";

describe("addDays", () => {
  it("adds and subtracts calendar days", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("todayFor", () => {
  const now = new Date("2026-11-30T23:30:00Z");
  it("returns the athlete-local date", () => {
    expect(todayFor("UTC", now)).toBe("2026-11-30");
    expect(todayFor("Asia/Tokyo", now)).toBe("2026-12-01");
    expect(todayFor("America/Los_Angeles", now)).toBe("2026-11-30");
  });
  it("falls back to UTC for an invalid timezone", () => {
    expect(todayFor("Not/AZone", now)).toBe("2026-11-30");
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd apps/backend && npx vitest run utils/dates.test.ts`
Expected: FAIL — exports missing.

- [ ] **Step 3: Implement (append to `utils/dates.ts`)**

```ts
/** Add (or subtract) calendar days from a YYYY-MM-DD date (UTC arithmetic, DST-proof). */
export function addDays(date: string, n: number): string {
  const d = parseDate(date);
  d.setUTCDate(d.getUTCDate() + n);
  return formatDate(d);
}

/**
 * The athlete-local calendar date (YYYY-MM-DD) for `now` in IANA `timeZone`.
 * Falls back to the UTC date if the zone is invalid. `now` is injectable for tests.
 */
export function todayFor(timeZone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return formatDate(now);
  }
}
```

- [ ] **Step 4: Profile timezone**

`packages/shared/src/types/athlete.ts`: add `timezone?: string; // IANA timezone, e.g. "Europe/Berlin" (default "UTC")` to `AthleteProfile`. Rebuild: `pnpm --filter @intervals/shared build`.
`db/loaders.ts` `loadProfile`: add `timezone: (data.timezone as string | undefined) ?? "UTC",` to the returned object (after `weightKg`).

- [ ] **Step 5: Run tests + typecheck**

Run: `cd apps/backend && npx vitest run && npx tsc --noEmit -p .`
Expected: pass.

- [ ] **Step 6: Commit**

```bash
git add apps/backend/utils apps/backend/db/loaders.ts packages/shared/src/types/athlete.ts
git commit -m "$(cat <<'EOF'
feat(dates): addDays and todayFor(tz, now); athlete timezone on the profile

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 10: Week-so-far for the daily coach + "yesterday" computed by date (G7)

**Files:**
- Create: `apps/backend/data/processors/weekPlan.ts`, `apps/backend/data/processors/weekPlan.test.ts`, `apps/backend/agents/weekContext.ts`, `apps/backend/agents/coach/prompt.test.ts`
- Modify: `apps/backend/agents/coach/prompt.ts`, `apps/backend/agents/daily.ts`

**Interfaces:**
- Consumes: `cycleWeekBounds` (Task 8), `addDays` (Task 9), `loadPrescribedWorkouts` (`db/loaders.ts`).
- Produces: `toPlannedWorkouts(rows: PrescribedWorkout[]): { date: string; sport: string; durationMin: number; intensity: string; periodizationPhase?: string }[]` (pure); `loadWeekSoFar(athleteId: string, cycleStartDate: string, today: string): Promise<…same shape[]>` (db glue).

- [ ] **Step 1: Failing test for the pure mapper**

```ts
// apps/backend/data/processors/weekPlan.test.ts
import { describe, it, expect } from "vitest";
import { toPlannedWorkouts } from "./weekPlan.js";
import type { PrescribedWorkout } from "../../types.js";

const row = (over: Partial<PrescribedWorkout>): PrescribedWorkout =>
  ({
    id: "1",
    athleteId: "a1",
    workoutDate: "2026-11-23",
    sport: "run",
    durationMin: 45,
    intensity: "easy",
    agentOutput: { periodizationPhase: "Week 4 Recovery" },
    ...over,
  }) as PrescribedWorkout;

describe("toPlannedWorkouts", () => {
  it("maps prescription rows to the coach prompt's planned-workout shape", () => {
    expect(toPlannedWorkouts([row({})])).toEqual([
      { date: "2026-11-23", sport: "run", durationMin: 45, intensity: "easy", periodizationPhase: "Week 4 Recovery" },
    ]);
  });

  it("drops incomplete rows", () => {
    expect(toPlannedWorkouts([row({ sport: null }), row({ durationMin: null }), row({ intensity: null })])).toEqual([]);
  });
});
```

- [ ] **Step 2: Run to verify it fails, then implement**

Run: `cd apps/backend && npx vitest run data/processors/weekPlan.test.ts` → FAIL (module missing).

```ts
// apps/backend/data/processors/weekPlan.ts
import type { PrescribedWorkout } from "../../types.js";

export interface PlannedWorkout {
  date: string;
  sport: string;
  durationMin: number;
  intensity: string;
  periodizationPhase?: string;
}

/** Pure: prescription rows → the shape coach/prompt.ts expects for "WEEK PLAN SO FAR". */
export function toPlannedWorkouts(rows: PrescribedWorkout[]): PlannedWorkout[] {
  return rows
    .filter((r) => r.sport && r.durationMin != null && r.intensity)
    .map((r) => ({
      date: r.workoutDate,
      sport: r.sport as string,
      durationMin: r.durationMin as number,
      intensity: r.intensity as string,
      periodizationPhase: (r.agentOutput as { periodizationPhase?: string } | null)?.periodizationPhase,
    }));
}
```

Run again → PASS.

- [ ] **Step 3: DB glue**

```ts
// apps/backend/agents/weekContext.ts
import { loadPrescribedWorkouts } from "../db/loaders.js";
import { cycleWeekBounds } from "../data/processors/cycleTracker.js";
import { toPlannedWorkouts, type PlannedWorkout } from "../data/processors/weekPlan.js";
import { addDays } from "../utils/dates.js";

/** This cycle week's prescriptions from the week start through yesterday (empty on the first day of the week). */
export async function loadWeekSoFar(
  athleteId: string,
  cycleStartDate: string,
  today: string,
): Promise<PlannedWorkout[]> {
  const { weekStart } = cycleWeekBounds(cycleStartDate, today);
  const yesterday = addDays(today, -1);
  if (weekStart > yesterday) return [];
  return toPlannedWorkouts(await loadPrescribedWorkouts(athleteId, { from: weekStart, to: yesterday }));
}
```

- [ ] **Step 4: Failing test for the prompt ("yesterday" by date)**

```ts
// apps/backend/agents/coach/prompt.test.ts
import { describe, it, expect } from "vitest";
import { buildCoachUserPrompt } from "./prompt.js";

const base = {
  metrics: { todayMaxHours: 1.5, trainingQuality: null, cycleWeekNumber: 2, cycleWeekType: "build", tsb: 0, atl: 0, ctl: 0 },
  recovery: { readiness: "moderate", summary: "s", recommendation: "r", flags: [] },
  recentActivities: [],
  today: "2026-11-29",
} as any;

const hard = (date: string) => ({ date, sport: "bike", durationMin: 60, intensity: "hard" });

describe("buildCoachUserPrompt — yesterday detection", () => {
  it("warns when YESTERDAY (by date) was hard", () => {
    const p = buildCoachUserPrompt({ ...base, upcomingWorkouts: [hard("2026-11-28")] });
    expect(p).toContain("Yesterday was HARD");
  });

  it("does not warn when the last hard session was earlier in the week", () => {
    const p = buildCoachUserPrompt({ ...base, upcomingWorkouts: [hard("2026-11-26")] });
    expect(p).not.toContain("Yesterday was HARD");
    expect(p).toContain("Hard sessions this week so far: 1");
  });

  it("does not treat a future-dated entry as yesterday", () => {
    const p = buildCoachUserPrompt({ ...base, upcomingWorkouts: [hard("2026-11-30")] });
    expect(p).not.toContain("Yesterday was HARD");
  });
});
```

Run: `cd apps/backend && npx vitest run agents/coach/prompt.test.ts`
Expected: FAIL on the 2nd and 3rd tests (the old code treats the last list entry as yesterday). If the first test fails for another reason (missing field in the minimal `base`), add that field to `base` until the prompt renders.

- [ ] **Step 5: Fix the prompt**

In `agents/coach/prompt.ts` add `import { addDays } from "../../utils/dates.js";`, then replace:

```ts
  const yesterdayWorkout =
    upcomingWorkouts && upcomingWorkouts.length > 0
      ? upcomingWorkouts[upcomingWorkouts.length - 1]
      : null;
  const yesterdayWasHard = yesterdayWorkout?.intensity === "hard";
```

with:

```ts
  const yesterdayDate = addDays(today, -1);
  const yesterdayWasHard =
    upcomingWorkouts?.some((w) => w.date === yesterdayDate && w.intensity === "hard") ?? false;
```

Run `npx vitest run agents/coach/prompt.test.ts` → PASS.

- [ ] **Step 6: Wire into `daily.ts`**

Add `import { loadWeekSoFar } from "./weekContext.js";`. In the `runCoachAgent({ … })` call inside `runDailyAnalysis`, replace the line `    upcomingWorkouts,` with:

```ts
    upcomingWorkouts:
      upcomingWorkouts ??
      (await loadWeekSoFar(athleteId, profile.cycleStartDate!, today)),
```

(`profile.cycleStartDate` is guaranteed non-null — the function throws earlier if it is missing.)

- [ ] **Step 7: Typecheck + full tests**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run`
Expected: clean / all pass.

- [ ] **Step 8: Live check (read-only)**

Run `pnpm analyze --force` only with the owner's OK (it rewrites today's prescription). Otherwise verify by reading the log of the next normal daily run: the coach prompt's "WEEK PLAN SO FAR" is non-empty mid-week.

- [ ] **Step 9: Commit**

```bash
git add apps/backend
git commit -m "$(cat <<'EOF'
fix(coach): supply this cycle week's sessions to the daily coach; detect "yesterday" by date

The daily run never passed upcomingWorkouts, so hard-session caps and spacing
rules were blind. The prompt also treated the last list entry as yesterday.

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 11: `buildComputedMetrics` week-type override param

**Files:**
- Modify: `apps/backend/data/processors/readiness.ts`, `apps/backend/data/processors/readiness.test.ts`

**Interfaces:**
- Produces: `buildComputedMetrics({ …, weekTypeOverride?: ComputedMetrics["cycleWeekType"] })` — when set, `cycleWeekType` equals the override; everything else unchanged.

- [ ] **Step 1: Failing test (append to `readiness.test.ts`, reusing its existing `makeLog`/helpers)**

```ts
describe("buildComputedMetrics — weekTypeOverride", () => {
  const today = "2026-11-10";
  const logs = Array.from({ length: 14 }, (_, i) => makeLog(today, 13 - i, {}));
  const common = { logs, activities: [] as Activity[], cycleStartDate: "2026-05-04", weeklyMaxHours: {}, today };

  it("uses the cycle's week type by default", () => {
    expect(buildComputedMetrics(common).cycleWeekType).toBeDefined();
  });

  it("uses the override when given and leaves the week number alone", () => {
    const base = buildComputedMetrics(common);
    const m = buildComputedMetrics({ ...common, weekTypeOverride: "recovery" });
    expect(m.cycleWeekType).toBe("recovery");
    expect(m.cycleWeekNumber).toBe(base.cycleWeekNumber);
  });
});
```

Run: `cd apps/backend && npx vitest run data/processors/readiness.test.ts` → FAIL (type error / not applied).

- [ ] **Step 2: Implement**

In `buildComputedMetrics` params add `weekTypeOverride?: ComputedMetrics["cycleWeekType"];` (import `ComputedMetrics` type if not already) and change `cycleWeekType: cycle.weekType,` to `cycleWeekType: params.weekTypeOverride ?? cycle.weekType,`.

- [ ] **Step 3: Run + commit**

Run: `cd apps/backend && npx vitest run && npx tsc --noEmit -p .` → pass.

```bash
git add apps/backend/data/processors/readiness.ts apps/backend/data/processors/readiness.test.ts
git commit -m "$(cat <<'EOF'
feat(metrics): optional weekTypeOverride on buildComputedMetrics

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 12: Injected clock in `runDailyAnalysis`

**Files:** Modify: `apps/backend/agents/daily.ts`

- [ ] **Step 1: Add the optional `now` parameter and use it**

Change the signature of `runDailyAnalysis` by appending a final parameter `now: Date = new Date(),` (after `force = false,`). Replace the line
`const isToday = today === new Date().toISOString().slice(0, 10);` with
`const isToday = today === now.toISOString().slice(0, 10);`.
(No other `new Date()` in the function body should remain except the milestone `updated_at` timestamps, which are write-time stamps and stay as is.)

- [ ] **Step 2: Typecheck + tests, then commit**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run` → clean / pass. (Callers pass nothing for `now`; behaviour is unchanged.)

```bash
git add apps/backend/agents/daily.ts
git commit -m "$(cat <<'EOF'
refactor(daily): injectable clock for the isToday decision

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 13: Chat-summary guard fix + refresh policy (G5)

**Files:**
- Create: `apps/backend/agents/chat/summaryPolicy.ts`, `apps/backend/agents/chat/summaryPolicy.test.ts`, `apps/backend/scripts/verifyChatSummaryFilter.ts`
- Modify: `apps/backend/agents/chat/agent.ts` (`summarizeThreadIfNeeded`)

**Interfaces:**
- Produces: `shouldRefreshThreadSummary(messageCount: number, lastSummarizedCount: number | null, firstAt?: number, step?: number): boolean`; `MAX_SUMMARY_MESSAGES = 200`.

- [ ] **Step 1: Failing test**

```ts
// apps/backend/agents/chat/summaryPolicy.test.ts
import { describe, it, expect } from "vitest";
import { shouldRefreshThreadSummary } from "./summaryPolicy.js";

describe("shouldRefreshThreadSummary", () => {
  it("waits until the first threshold when no summary exists", () => {
    expect(shouldRefreshThreadSummary(19, null)).toBe(false);
    expect(shouldRefreshThreadSummary(20, null)).toBe(true);
  });
  it("refreshes only after `step` more messages once a summary exists", () => {
    expect(shouldRefreshThreadSummary(39, 20)).toBe(false);
    expect(shouldRefreshThreadSummary(40, 20)).toBe(true);
  });
  it("never writes twice for the same count (the per-turn-insert bug)", () => {
    expect(shouldRefreshThreadSummary(22, 22)).toBe(false);
  });
});
```

Run → FAIL (module missing). Implement:

```ts
// apps/backend/agents/chat/summaryPolicy.ts
/** Max messages fed to the summariser (bounds cost for very long threads). */
export const MAX_SUMMARY_MESSAGES = 200;

/**
 * Cross-thread chat_summary: written once the thread reaches `firstAt` messages,
 * then refreshed every `step` messages. `lastSummarizedCount` is null when no summary exists yet.
 */
export function shouldRefreshThreadSummary(
  messageCount: number,
  lastSummarizedCount: number | null,
  firstAt = 20,
  step = 20,
): boolean {
  return lastSummarizedCount == null
    ? messageCount >= firstAt
    : messageCount >= lastSummarizedCount + step;
}
```

Run → PASS.

- [ ] **Step 2: Use it in `summarizeThreadIfNeeded` (replace the function body)**

Add `import { shouldRefreshThreadSummary, MAX_SUMMARY_MESSAGES } from "./summaryPolicy.js";` and remove the `SUMMARIZE_THRESHOLD` constant usage in this function (keep the constant if used elsewhere; otherwise delete it). Replace the whole function with:

```ts
async function summarizeThreadIfNeeded(
  threadId: string,
  athleteId: string,
  messageCount: number,
): Promise<void> {
  // PostgREST jsonb containment (.contains) — the previous `.eq("metadata->>'thread_id'", …)`
  // quoted key was invalid, so the "already summarised" check never matched.
  const { data: existing } = await db
    .from("agent_memories")
    .select("id, metadata")
    .eq("athlete_id", athleteId)
    .eq("memory_type", "chat_summary")
    .contains("metadata", { thread_id: threadId })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const lastCount = existing
    ? ((existing.metadata as { message_count?: number } | null)?.message_count ?? 0)
    : null;
  if (!shouldRefreshThreadSummary(messageCount, lastCount)) return;

  const { data: recent } = await db
    .from("chat_messages")
    .select("role, content")
    .eq("thread_id", threadId)
    .order("created_at", { ascending: false })
    .limit(MAX_SUMMARY_MESSAGES);
  const messages = (recent ?? []).slice().reverse();
  if (!messages.length) return;

  const transcript = (messages as { role: string; content: string }[])
    .map((m) => `${m.role === "user" ? "Athlete" : "Coach"}: ${m.content}`)
    .join("\n");

  const summary = await chat(
    [
      {
        role: "system",
        content:
          "You summarize coaching conversations. Extract key facts: what the athlete reported, what the coach advised, any decisions made, notable trends discussed. Be concise (3-6 sentences). Output plain text only.",
      },
      { role: "user", content: `Summarize this coaching conversation:\n\n${transcript}` },
    ],
    { temperature: 0.2 },
  );

  const embedding = await embed(summary);
  const metadata = { thread_id: threadId, message_count: messageCount };
  if (existing) {
    await db.from("agent_memories").update({ content: summary, embedding, metadata }).eq("id", existing.id);
  } else {
    await db.from("agent_memories").insert({
      athlete_id: athleteId,
      memory_type: "chat_summary",
      content: summary,
      embedding,
      metadata,
    });
  }
}
```

- [ ] **Step 3: Live verification script (read-only)**

```ts
// apps/backend/scripts/verifyChatSummaryFilter.ts
// Confirms the jsonb containment filter used by summarizeThreadIfNeeded is valid PostgREST
// and reports how many chat_summary rows exist per thread (duplicates indicate the old bug).
import "dotenv/config";
import { db } from "../db/client.js";

const athleteId = process.env.INTERVALS_ATHLETE_ID!;
const { data, error } = await db
  .from("agent_memories")
  .select("id, metadata")
  .eq("athlete_id", athleteId)
  .eq("memory_type", "chat_summary");
if (error) throw new Error(error.message);

const perThread = new Map<string, number>();
for (const r of data ?? []) {
  const t = (r.metadata as { thread_id?: string } | null)?.thread_id ?? "?";
  perThread.set(t, (perThread.get(t) ?? 0) + 1);
}
console.log("chat_summary rows per thread:", [...perThread.entries()].map(([t, n]) => `${t.slice(0, 8)}:${n}`).join(", ") || "none");

const probe = await db
  .from("agent_memories")
  .select("id")
  .contains("metadata", { thread_id: "00000000-0000-0000-0000-000000000000" })
  .limit(1);
console.log(probe.error ? `contains() FAILED: ${probe.error.message}` : "contains() filter is valid");
process.exit(probe.error ? 1 : 0);
```

Run: `cd apps/backend && pnpm tsx scripts/verifyChatSummaryFilter.ts`
Expected: `contains() filter is valid`. If any thread shows many summary rows (e.g. `abcd1234:25`) that confirms the old bug; tell the owner — duplicates can be deleted manually, keeping the newest per thread (do not delete automatically).

- [ ] **Step 4: Typecheck + tests + commit**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run` → clean / pass.

```bash
git add apps/backend/agents/chat apps/backend/scripts/verifyChatSummaryFilter.ts
git commit -m "$(cat <<'EOF'
fix(chat): chat_summary guard used an invalid jsonb filter (possible summary per turn); refresh every 20 messages

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 14: pending_actions explicit expiry

**Files:**
- Create: `apps/backend/agents/tools/pendingExpiry.ts`, `apps/backend/agents/tools/pendingExpiry.test.ts`
- Modify: `apps/backend/agents/tools/pendingActions.ts`

**Interfaces:**
- Produces: `DEFAULT_PENDING_TTL_MIN = 30`; `computeExpiry(now: Date, ttlMinutes?: number): string` (ISO); `createPendingAction` gains optional `ttlMinutes?: number`.

- [ ] **Step 1: Failing test**

```ts
// apps/backend/agents/tools/pendingExpiry.test.ts
import { describe, it, expect } from "vitest";
import { computeExpiry, DEFAULT_PENDING_TTL_MIN } from "./pendingExpiry.js";

describe("computeExpiry", () => {
  const now = new Date("2026-12-01T10:00:00.000Z");
  it("defaults to 30 minutes", () => {
    expect(DEFAULT_PENDING_TTL_MIN).toBe(30);
    expect(computeExpiry(now)).toBe("2026-12-01T10:30:00.000Z");
  });
  it("supports longer proposals (e.g. 48 hours)", () => {
    expect(computeExpiry(now, 48 * 60)).toBe("2026-12-03T10:00:00.000Z");
  });
});
```

Run → FAIL. Implement:

```ts
// apps/backend/agents/tools/pendingExpiry.ts
export const DEFAULT_PENDING_TTL_MIN = 30;

export function computeExpiry(now: Date, ttlMinutes: number = DEFAULT_PENDING_TTL_MIN): string {
  return new Date(now.getTime() + ttlMinutes * 60_000).toISOString();
}
```

Run → PASS.

- [ ] **Step 2: Use it in `createPendingAction`**

In `pendingActions.ts` add `import { computeExpiry } from "./pendingExpiry.js";`, add `ttlMinutes?: number;` to the params object type, and add `expires_at: computeExpiry(new Date(), params.ttlMinutes),` to the `.insert({ … })` payload.

- [ ] **Step 3: Typecheck + commit**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run` → clean / pass.

```bash
git add apps/backend/agents/tools
git commit -m "$(cat <<'EOF'
feat(pending-actions): set expires_at explicitly (default 30 min, configurable per proposal)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 15: LLM usage logging

**Files:**
- Create: `apps/backend/agents/llm/usage.ts`, `apps/backend/agents/llm/usage.test.ts`
- Modify: `apps/backend/agents/llm/adapter.ts`, `apps/backend/agents/llm/types.ts`

**Interfaces:**
- Produces: `formatUsageLine(p: { label: string; model: string; usage?: UsageLike | null; ms: number }): string`; `ChatOptions.label?: string`.

- [ ] **Step 1: Failing test**

```ts
// apps/backend/agents/llm/usage.test.ts
import { describe, it, expect } from "vitest";
import { formatUsageLine } from "./usage.js";

describe("formatUsageLine", () => {
  it("formats prompt, cached and completion tokens", () => {
    expect(
      formatUsageLine({
        label: "coach",
        model: "m1",
        usage: { prompt_tokens: 1200, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 900 } },
        ms: 2500,
      }),
    ).toBe("[llm] coach model=m1 prompt=1200 cached=900 completion=300 ms=2500");
  });
  it("handles providers that return no usage", () => {
    expect(formatUsageLine({ label: "chat", model: "m1", usage: null, ms: 10 })).toBe("[llm] chat model=m1 usage=n/a ms=10");
  });
  it("defaults missing cached tokens to 0", () => {
    expect(formatUsageLine({ label: "x", model: "m", usage: { prompt_tokens: 5, completion_tokens: 1 }, ms: 1 })).toContain("cached=0");
  });
});
```

Run → FAIL. Implement:

```ts
// apps/backend/agents/llm/usage.ts
export interface UsageLike {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

/** One log line per LLM call: tokens (incl. provider-cached prompt tokens) and latency. Never logs message bodies. */
export function formatUsageLine(p: {
  label: string;
  model: string;
  usage?: UsageLike | null;
  ms: number;
}): string {
  const u = p.usage;
  if (!u) return `[llm] ${p.label} model=${p.model} usage=n/a ms=${p.ms}`;
  return `[llm] ${p.label} model=${p.model} prompt=${u.prompt_tokens ?? 0} cached=${u.prompt_tokens_details?.cached_tokens ?? 0} completion=${u.completion_tokens ?? 0} ms=${p.ms}`;
}
```

Run → PASS.

- [ ] **Step 2: Wire into the adapter**

`types.ts`: add `label?: string;` to `ChatOptions`.
`adapter.ts`: add `import { formatUsageLine } from "./usage.js";`. In `chat()` replace the body so it reads:

```ts
  const client = createClient();
  const model = options.model ?? getModel();
  const startedAt = Date.now();
  const response = await client.chat.completions.create({
    model,
    messages,
    temperature: options.temperature ?? 0.3,
    max_tokens: options.maxTokens,
  });
  console.log(formatUsageLine({ label: options.label ?? "chat", model, usage: response.usage, ms: Date.now() - startedAt }));
  return response.choices[0]?.message?.content ?? "";
```

Then open the two non-streaming tool-loop call sites (`grep -n "completions.create" agents/llm/adapter.ts` → the ones at ~L135 in `runWithTools` and ~L259 in `runWithToolsStreaming`'s tool rounds) and after each `await client.chat.completions.create({...})` that assigns a `response`, add `console.log(formatUsageLine({ label: "tools", model: <the model variable used in that call>, usage: response.usage, ms: Date.now() - <a startedAt captured just before the call> }));`. Leave the true streaming call (~L350) unchanged (usage needs `stream_options.include_usage`; out of scope).

- [ ] **Step 3: Pass labels from the main agents (optional but cheap)**

`runCoachAgent` → `structured(..., { temperature: 1, label: "coach" })`; `runRecoveryAgent` → `{ temperature: 0.2, label: "recovery" }`. (`structured` already forwards options to `chat`.)

- [ ] **Step 4: Typecheck + tests + commit**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run` → clean / pass.

```bash
git add apps/backend/agents
git commit -m "$(cat <<'EOF'
feat(llm): log token usage (incl. cached prompt tokens) and latency per call

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 16: Docs, full verification, wrap-up

**Files:** Modify: `apps/backend/ARCHITECTURE.md`

- [ ] **Step 1: Update `ARCHITECTURE.md`**

In the table-ownership section: (a) in the `prescribed_workouts` row add: "`provider_event_id`/`committed_at`/`provider_sync_pending`: written only by `data/intervals/commitDeps.ts` (via `commitPrescription`) and `scripts/linkPushedEvents.ts`"; (b) in the `activities` row add: "sync now also stores `feel`, `session_rpe`, `icu_chat_id`, `paired_event_id` (`athlete_comment` never existed in Intervals.icu — removed)"; (c) add a `pending_actions` row: "writers: `agents/tools/pendingActions.ts`; readers: `confirmAction.ts`; `expires_at` set explicitly (default 30 min)"; (d) in the entry-points section note `POST /workout/:id/push` is now by-date and idempotent; (e) under "Known gaps" remove the line that says `agent_memories` isn't read by the daily pipeline (the interim chat-context hookup reads it) and add: "the daily Coach Agent now receives this cycle week's sessions (`agents/weekContext.ts`)". Also fix the stale `NOTE:` comment in the header of `agents/chat/agent.ts` ("daily.ts's Coach Agent run never sees anything stored here") to say the Coach Agent reads recent chat/notes via `loadConversationContext` (interim).

- [ ] **Step 2: Full verification**

Run: `cd apps/backend && npx tsc --noEmit -p . && npx vitest run && pnpm test:tz && pnpm check:schema`
Expected: tsc clean; all tests pass (baseline 38 + new); `test:tz` passes; `check:schema` prints `All Phase 0 columns present.`
Run: `cd ../frontend && npx tsc --noEmit -p .` → clean.

- [ ] **Step 3: Commit and summarise**

```bash
git add apps/backend/ARCHITECTURE.md apps/backend/agents/chat/agent.ts
git commit -m "$(cat <<'EOF'
docs: update architecture map for phase 0 (commit store, week-so-far, pending_actions)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
EOF
)"
git log --oneline main..HEAD
```

Report to the owner: what shipped, the live-check results (sleep backfill counts, link dry-run counts, summary-duplicate finding), and the open owner actions (apply migration if not yet done; decide on `linkPushedEvents --apply`; Phase 0-SEC still pending their call). Next plan to write: Phase 1 (notebook foundation) + Phase S1 (generality guardrails).

---

## Self-Review (done by the plan author)

**Spec coverage (Phase 0a/0b + referenced gaps):** sleep mapping + backfill → T2; `cols=` additions, `feel`/`session_rpe`, drop `athlete_comment` → T3; push route by date, `external_id`, update/delete, event id + `committed_at` → T4–T6; frontend push contract → T6; one-time backfill of pushed events (unmatched untouched) → T7; week-type override param → T11; Monday/tz gate → verified earlier (Monday) + tz-safe code T8; injected clock → T12; G7 + "yesterday" → T10; G5 → T13; `pending_actions` DDL + `expires_at` → T1/T14; usage logging → T15; `timezone` + `todayFor` → T9; commit interim hookup → T0; architecture docs → T16. **Deliberately not in this plan:** Phase 0-SEC (owner deferred), `provider_sync_pending` writers and `reconcileCommitted()` (Phase 3a lock rule), activity-messages fetch (Phase 2 extractor), switching callers to `todayFor` (later phases).

**Placeholder scan:** no TBD/TODO; the only discovery steps are explicit `grep` commands with stated fallbacks (T3 Step 1, T6 Step 1/5, T15 Step 2).

**Type consistency:** `WorkoutEventParams` (T4) is consumed unchanged by `CommitDeps`/`commitPrescription` (T5) and `intervalsCommitDeps` (T6); `IntervalsCalendarEvent` (T4) is consumed by `eventLinker` (T7); `eventNameFor`/`externalIdFor` (T5) are reused by T7; `cycleWeekBounds` (T8) and `addDays` (T9) are consumed by T10; `PrescribedWorkout.providerEventId/committedAt` (T6 Step 1) are read by the T6 route. Ordering note: T4 makes `date` required on `createWorkoutEvent`, so T4 Step 4 carries a one-line compatibility edit to the existing route call (replaced wholesale by T6).
