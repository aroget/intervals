# Phase 2 — Capture and Visibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the coach fill the athlete notebook from chat and from the Intervals.icu calendar, and show the athlete exactly what it believes (and let them edit it) — with the Phase 1 safety loopholes closed first.

**Architecture:** Pure, tested modules (`planNotebookOps` hardening, `toolOps`, `render`, `conflicts`, `extractor`, `calendarIngest`) with thin DB/LLM glue (`store`, `extractionRunner`, `calendarSync`, routes). Chat gets a `recordAthleteFact` tool (replaces `saveMemory`) and a notebook block in the volatile system message; a post-turn extractor (lease-based compare-and-set on `chat_threads.extracted_seq`, catch-up in the cron and on "clear context") captures what the tool missed; Intervals calendar events sync into the notebook (auto for RACE/SICK/INJURED/HOLIDAY, proposals for NOTE); a new `/notebook` page lets the athlete review, edit, resolve and add items and accept/decline calendar proposals.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), Hono, Supabase (PostgREST; migrations are run manually in the SQL editor), zod 4, vitest, Next.js 16 + next-intl + SWR + Tailwind 4 (frontend has no test runner — verify with `tsc` and the browser).

**Spec:** `docs/superpowers/specs/2026-11-30-athlete-notebook-and-proactive-coaching.md` (sections 3.3, 3.12 "Calendar ingest", Phase 2 in section 4). Phase 1 plan: `docs/superpowers/plans/2026-12-01-phase-1-notebook-settings-completion.md`. Carried-over safety items: `docs/superpowers/next-steps.md` ("Must be done before any LLM can write the notebook").

## Global Constraints

- Run backend commands from `apps/backend`: tests `pnpm test`, types `npx tsc --noEmit` (both must be clean after every task). Frontend: `npx tsc --noEmit` in `apps/frontend`.
- **Unit-tested modules must not import `db/client.ts`** (directly or transitively). DB access lives only in glue files: `agents/notebook/store.ts`, `agents/notebook/extractionRunner.ts`, `data/intervals/calendarSync.ts`, `api/routes/*`, `agents/tools/recordAthleteFact.ts`, `agents/chat/agent.ts`.
- **One write path:** the notebook is written only through `applyNotebookOps` (`agents/notebook/store.ts`). LLM writers use `actor: "llm"`; the athlete (UI, panel, calendar markers the athlete authored in Intervals) uses `actor: "athlete_ui"`.
- **No owner-specific literals in new code** (spec principle 14): no athlete ids, place names, dates, FTP numbers, emails. Per-athlete values are data (settings columns). Extend `TARGETS` in `agents/notebook/noOwnerLiterals.test.ts` for every new non-test file outside `agents/notebook/` and `settings/`.
- **Never log message bodies or notebook text** (spec 3.14): log counts, ids (first 8 chars) and error classes only.
- zod 4: `.uuid()` is strict RFC (fixtures need real v4 UUIDs, e.g. `11111111-1111-4111-8111-111111111111`); `.partial()` keeps `.default()` values (patch schemas must not use `.default()`).
- Dates are `YYYY-MM-DD` strings; "today" is always `todayFor(profile.timezone ?? "UTC", now)` — never `new Date().toISOString().slice(0,10)`.
- Safety numbers (default severity for ingested events, evidence rules) are generic defaults pending the clinician review listed in `next-steps.md`; they may only tighten.
- Commit messages end with the attribution line given by the session (`Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`).
- Frontend: `apps/frontend/AGENTS.md` warns this Next.js has breaking changes — before writing frontend code, read the relevant guide in `apps/frontend/node_modules/next/dist/docs/` if that folder exists, and otherwise copy the patterns of an existing page (`app/[locale]/(protected)/plan/page.tsx`: `"use client"`, `useSWR`, `useTranslations`).

## Rulings made while writing this plan (the spec is silent or wrong here)

- **R1 — Calendar has no RACE/SICK/INJURED/HOLIDAY events today.** A read-only look at the first athlete's Intervals calendar (2025-01 → 2027-06) shows only WORKOUT, TARGET (weekly targets), NOTE and SEASON_START; the only athlete-written NOTE is "OOO" (a multi-day range). Auto-ingest is therefore built against fixtures, not real data. Multi-day events use an **exclusive** `end_date_local` (a Monday-to-Monday week ends on the next Monday), so `endsOn = end_date_local - 1 day`.
- **R2 — Proposals live in a new table `calendar_event_links`** (state `ingested | proposed | declined`, fingerprint, meta). It also carries the event → notebook-item mapping that "edited event updates its item / deleted event resolves it" needs. No new `athlete_notebook.status` value.
- **R3 — Extractor concurrency uses a lease, not a bare watermark CAS.** `chat_threads.extraction_lease_until` is claimed with `UPDATE … WHERE extracted_seq = old AND (lease is null OR expired)`; the watermark advances only after the ops are applied (`WHERE extracted_seq = old`). A killed run leaves the watermark behind, so catch-up redoes it; re-applying is safe because adds are de-duplicated and updates/resolves are idempotent.
- **R4 — Concurrent-add race** is closed at the DB with a partial unique index on exact active duplicates (same athlete, kind, lower-cased trimmed summary, start, end). The pure near-duplicate check stays as the first line of defence.
- **R5 — "Evidence tied to the item":** a health resolve/loosen needs a verbatim athlete quote (existing rule) **and** the quote must share at least one content word (≥3 letters, not an English/German stopword) with the item's summary/tags/sport/subtype. Mismatched language fails safe (the athlete can resolve in the panel).
- **R6 — Interim planner parity:** `loadConversationContext` (used by the daily coach until Phase 3b) also receives the rendered notebook block, otherwise facts told to the new tool would stop reaching the daily planner while `saveMemory` notes stop being written.
- **R7 — The non-streaming `runChatAgent` is dead code** (only `runChatAgentStreaming` is routed). It is deleted rather than maintained twice.
- **R8 — Panel is its own page** `/[locale]/notebook` ("What your coach knows") with a sidebar link, not a settings tab.

## File Structure

**Create (backend, `apps/backend`):**
- `db/migrations/phase2_capture_and_calendar.sql` — lease column, `calendar_event_links`, `athlete_settings.calendar_ignore_names`, exact-duplicate unique index.
- `scripts/checkPhase2Schema.ts` — `pnpm check:schema:p2`.
- `agents/notebook/writeErrors.ts` (+test) — classify DB write errors.
- `agents/notebook/render.ts` (+test) — `refFor`, `describeEffect`, `describeItem`.
- `agents/notebook/toolOps.ts` (+test) — tool input → `NotebookOp[]`, ref resolution.
- `agents/notebook/conflicts.ts` (+test) — prescriptions that violate active effects.
- `agents/chat/notebookContext.ts` (+test) — notebook block for chat.
- `agents/tools/recordAthleteFact.ts` — the chat tool (replaces `saveMemory.ts`, which is deleted).
- `agents/notebook/extractor.ts` (+test) — pure prompt/parse/orchestration.
- `agents/notebook/extractionRunner.ts` — lease, watermark, LLM call, apply, catch-up.
- `agents/notebook/evalFixtures.ts`, `agents/notebook/evalScore.ts`, `agents/notebook/extractor.fixtures.test.ts` — 18 transcripts + scoring + deterministic plumbing test.
- `scripts/evalExtractor.ts` (`pnpm eval:extractor`), `scripts/checkExtractionLease.ts` (`pnpm check:extraction-lease`).
- `data/intervals/calendarIngest.ts` (+test) — pure event → item mapping and sync planning.
- `data/intervals/calendarSync.ts` — fetch, plan, apply, persist links.
- `scripts/proposeNotebookFromNotes.ts` — optional one-off: prints notebook proposals from the 77 legacy `note` memories.

**Modify (backend):** `agents/notebook/ops.ts`, `agents/notebook/types.ts`, `agents/notebook/store.ts`, `settings/missingTable.ts` (+test), `api/routes/notebook.ts`, `api/routes/chat.ts`, `agents/chat/agent.ts`, `agents/chat/prompt.ts`, `agents/chat/contextWindow.ts`, `agents/chat/conversationContext.ts`, `agents/chat/threads.ts`, `agents/tools/searchMemory.ts`, `agents/llm/adapter.ts` (tool status text), `agents/dailyCycle.ts`, `data/intervals/client.ts` (event type), `agents/notebook/noOwnerLiterals.test.ts`, `package.json`, `ARCHITECTURE.md`.

**Create/modify (frontend, `apps/frontend`):** `app/[locale]/(protected)/notebook/page.tsx` (new), `components/Sidebar.tsx`, `messages/en.json`, `components/ChatDrawer.tsx` (clear `loading` on the `done` event).

---

### Task 1: Migration and schema check

**Files:**
- Create: `apps/backend/db/migrations/phase2_capture_and_calendar.sql`
- Create: `apps/backend/scripts/checkPhase2Schema.ts`
- Modify: `apps/backend/package.json` (script `check:schema:p2`)

**Interfaces:**
- Produces: `chat_threads.extraction_lease_until TIMESTAMPTZ`; table `calendar_event_links(athlete_id, provider, provider_event_id, category, state, notebook_id, fingerprint, meta, created_at, updated_at)`; `athlete_settings.calendar_ignore_names TEXT[]`; unique index `athlete_notebook_active_exact_idx`. Later tasks rely on these exact names.

- [ ] **Step 1: Write the migration**

```sql
-- Phase 2: extractor lease, calendar links, exact-duplicate guard, calendar ignore list.
-- Run in the Supabase SQL editor (whole script, one transaction).
--
-- BEFORE RUNNING: take a backup of athlete_notebook (it is small) and run this pre-check — it must return ZERO rows,
-- otherwise the unique index below fails and the whole script rolls back:
--   SELECT athlete_id, kind, lower(btrim(summary)) AS s,
--          COALESCE(starts_on, DATE '0001-01-01') AS a, COALESCE(ends_on, DATE '9999-12-31') AS b, count(*)
--   FROM athlete_notebook WHERE status = 'active' GROUP BY 1, 2, 3, 4, 5 HAVING count(*) > 1;
--
-- DOWN (manual, in this order):
--   DROP INDEX IF EXISTS athlete_notebook_active_exact_idx;
--   DROP TABLE IF EXISTS calendar_event_links;
--   ALTER TABLE athlete_settings DROP COLUMN IF EXISTS calendar_ignore_names;
--   ALTER TABLE chat_threads DROP COLUMN IF EXISTS extraction_lease_until;

BEGIN;

ALTER TABLE chat_threads
  ADD COLUMN IF NOT EXISTS extraction_lease_until TIMESTAMPTZ;

ALTER TABLE athlete_settings
  ADD COLUMN IF NOT EXISTS calendar_ignore_names TEXT[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS calendar_event_links (
  athlete_id        TEXT NOT NULL REFERENCES athlete_profiles(athlete_id) ON DELETE CASCADE,
  provider          TEXT NOT NULL DEFAULT 'intervals',
  provider_event_id TEXT NOT NULL,
  category          TEXT NOT NULL,
  state             TEXT NOT NULL CHECK (state IN ('ingested', 'proposed', 'declined')),
  notebook_id       UUID REFERENCES athlete_notebook(id) ON DELETE SET NULL,
  fingerprint       TEXT NOT NULL,
  meta              JSONB NOT NULL DEFAULT '{}',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (athlete_id, provider, provider_event_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS athlete_notebook_active_exact_idx
  ON athlete_notebook (athlete_id, kind, lower(btrim(summary)), COALESCE(starts_on, DATE '0001-01-01'), COALESCE(ends_on, DATE '9999-12-31'))
  WHERE status = 'active';

COMMIT;
```

- [ ] **Step 2: Write the schema check** (same shape as `scripts/checkPhase1Schema.ts`)

```ts
// apps/backend/scripts/checkPhase2Schema.ts
// Verifies the Phase 2 migration was applied. Read-only: selects one row per column.
// (The unique index cannot be checked through PostgREST; the migration's own pre-check covers it.)
import "dotenv/config";
import { db } from "../db/client.js";

const CHECKS: [string, string][] = [
  ["chat_threads", "extraction_lease_until"],
  ["athlete_settings", "calendar_ignore_names"],
  ["calendar_event_links", "athlete_id"],
  ["calendar_event_links", "provider"],
  ["calendar_event_links", "provider_event_id"],
  ["calendar_event_links", "category"],
  ["calendar_event_links", "state"],
  ["calendar_event_links", "notebook_id"],
  ["calendar_event_links", "fingerprint"],
  ["calendar_event_links", "meta"],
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
console.log(missing ? `\n${missing} column(s) missing — apply the migration.` : "\nAll Phase 2 columns present.");
process.exit(missing ? 1 : 0);
```

- [ ] **Step 3: Add the script** — in `apps/backend/package.json` `scripts`, after `"check:schema:p1"` add `"check:schema:p2": "tsx scripts/checkPhase2Schema.ts",`.

- [ ] **Step 4: Verify the script runs (expected to report MISSING before the owner applies the migration)**

Run: `cd apps/backend && npx tsc --noEmit && pnpm check:schema:p2`
Expected: tsc clean; script prints `MISSING …` lines and exits 1 (migration not applied yet — that is correct at this point).

- [ ] **Step 5: Commit**

```bash
git add apps/backend/db/migrations/phase2_capture_and_calendar.sql apps/backend/scripts/checkPhase2Schema.ts apps/backend/package.json
git commit -m "feat(db): phase 2 migration (extraction lease, calendar links, duplicate guard) and schema check"
```

> **Owner action (after Task 1 is committed, before Tasks 3, 6, 8 are exercised live):** run the migration's pre-check query, then the migration in the Supabase SQL editor, then `pnpm check:schema:p2` → "All Phase 2 columns present." Unit tests do not need the migration. The controller must stop and ask the owner to do this before running `scripts/checkExtractionLease.ts` (Task 6) or any live sync.

---

### Task 2: Harden `planNotebookOps` (pure)

Closes the Phase 1 review items: evidence tied to the item (R5), LLM-added health items without severity, punctuation as a word break, add-dedupe against the batch working copy, validated `sourceMessageAt`.

**Files:**
- Modify: `apps/backend/agents/notebook/ops.ts`
- Modify: `apps/backend/agents/notebook/types.ts` (`sourceMessageAt`)
- Modify: `apps/backend/agents/notebook/ops.test.ts`, `apps/backend/agents/notebook/types.test.ts`

**Interfaces:**
- Consumes: `planNotebookOps(existing: NotebookItem[], ops: unknown[], ctx: OpsContext)` (unchanged signature).
- Produces: exported `isHealthLike(item: { kind: string; subtype?: string | null; tags?: string[] }): boolean`; exported `evidenceTiedToItem(evidence: string | null | undefined, item: Pick<NotebookItem, "summary" | "tags" | "sport" | "subtype">): boolean`. Behaviour changes: (1) health resolve/loosen by the LLM needs a quote that is also tied to the item; (2) an LLM-added health-like item with `severity == null` is stored with `severity = ctx.evidenceMinSeverity`; (3) `normText` replaces punctuation with a space; (4) add-dedupe also checks items changed earlier in the same batch.

- [ ] **Step 1: Write the failing tests** — append to `agents/notebook/ops.test.ts` (it already defines `ID1`, `ctx`, `item`, `add`):

```ts
describe("phase 2 hardening", () => {
  const kneeItem = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null, summary: "Left knee pain" });

  it("ties resolve evidence to the item: a genuine quote about something else is rejected", () => {
    const msgs = { ...ctx, athleteMessages: ["the weather is lovely and I feel great today"] };
    const r = planNotebookOps([kneeItem], [{ op: "resolve", id: ID1, evidence: "I feel great today" }], msgs);
    expect(r.rejected[0]?.reason).toBe("evidence_required");
  });
  it("accepts a quote that shares a content word with the item", () => {
    const r = planNotebookOps([kneeItem], [{ op: "resolve", id: ID1, evidence: "my knee is fine now" }], ctx);
    expect(r.rejected).toEqual([]);
    expect(r.changes).toHaveLength(1);
  });
  it("applies the same tie to loosening updates", () => {
    const msgs = { ...ctx, athleteMessages: ["the weather is lovely and I feel great today"] };
    const op = { op: "update", id: ID1, patch: { severity: 1, evidence: "I feel great today" } };
    expect(planNotebookOps([kneeItem], [op], msgs).rejected[0]?.reason).toBe("evidence_required");
  });
  it("defaults the severity of an LLM-added health item so later loosening is gated; the athlete's own value is kept", () => {
    const op = add({ kind: "health", subtype: "pain", summary: "Sore calf", startsOn: "2026-12-01", endsOn: null });
    const llm = planNotebookOps([], [op], ctx);
    expect(llm.changes[0].change).toMatchObject({ type: "insert", item: { severity: 4 } });
    const ui = planNotebookOps([], [op], { ...ctx, actor: "athlete_ui" });
    const inserted = ui.changes[0].change as { type: "insert"; item: { severity?: number | null } };
    expect(inserted.item.severity ?? null).toBeNull();
  });
  it("does not add a severity to non-health LLM items", () => {
    const llm = planNotebookOps([], [add({})], ctx);
    const inserted = llm.changes[0].change as { type: "insert"; item: { severity?: number | null } };
    expect(inserted.item.severity ?? null).toBeNull();
  });
  it("dedupes an add against an item renamed earlier in the same batch", () => {
    const existing = [item({ summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05" })];
    const ops = [
      { op: "update", id: ID1, patch: { summary: "Conference trip" } },
      add({ summary: "conference trip", startsOn: "2026-12-04", endsOn: "2026-12-04" }),
    ];
    const r = planNotebookOps(existing, ops, ctx);
    expect(r.rejected).toMatchObject([{ index: 1, reason: "duplicate", existingId: ID1 }]);
  });
  it("treats punctuation as a word break when comparing text", () => {
    const existing = [item({ kind: "health", summary: "Knee pain", startsOn: "2026-12-03", endsOn: "2026-12-05" })];
    const r = planNotebookOps(existing, [add({ kind: "health", summary: "knee-pain", startsOn: "2026-12-03", endsOn: "2026-12-05" })], ctx);
    expect(r.rejected[0]?.reason).toBe("duplicate");
  });
});

describe("evidenceTiedToItem / isHealthLike", () => {
  const base = { summary: "Left knee pain", tags: ["running"], sport: "run" as const, subtype: "pain" as const };
  it("matches on a shared content word, ignoring stopwords and short words", () => {
    expect(evidenceTiedToItem("my knee is fine now", base)).toBe(true);
    expect(evidenceTiedToItem("running feels normal again", base)).toBe(true);
    expect(evidenceTiedToItem("the and with that this", base)).toBe(false);
    expect(evidenceTiedToItem("I feel great today", base)).toBe(false);
    expect(evidenceTiedToItem(null, base)).toBe(false);
  });
  it("detects health-like items", () => {
    expect(isHealthLike({ kind: "health" })).toBe(true);
    expect(isHealthLike({ kind: "constraint", subtype: "pain" })).toBe(true);
    expect(isHealthLike({ kind: "event", tags: ["illness"] })).toBe(true);
    expect(isHealthLike({ kind: "preference" })).toBe(false);
  });
});
```

Update the import at the top of the file: `import { planNotebookOps, expiredItemIds, evidenceTiedToItem, isHealthLike, type OpsContext } from "./ops.js";`

Append to `agents/notebook/types.test.ts` (it defines `base` for `NewItemSchema` tests):

```ts
describe("NewItemSchema.sourceMessageAt", () => {
  it("must be an ISO datetime when present", () => {
    expect(NewItemSchema.safeParse({ ...base, sourceMessageAt: "yesterday" }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, sourceMessageAt: "2026-12-01T10:00:00+00:00" }).success).toBe(true);
    expect(NewItemSchema.safeParse({ ...base, sourceMessageAt: null }).success).toBe(true);
  });
});
```
(If `base` is declared inside another `describe` block, hoist it to module scope or copy its definition.)

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/backend && pnpm vitest run agents/notebook/ops.test.ts agents/notebook/types.test.ts`
Expected: FAIL — `evidenceTiedToItem`/`isHealthLike` not exported; new behaviour cases fail.

- [ ] **Step 3: Implement in `ops.ts`**

(a) Replace `normText`:

```ts
const normText = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
```

(b) After `evidenceQuoted`, add:

```ts
// Words that carry no identity (English + German). Evidence must share a *content* word with the item it relaxes.
const STOPWORDS = new Set(
  ("the and for with that this have has had was were are not but from they them then than into onto over under about just very much more most some any all can could would should will may might must our your their his her its mine also been being does did done doing get got gets going goes went make made like want wanted need needed feel feels felt now today tomorrow yesterday week weeks day days " +
    "der die das und ist sind war waren nicht aber mit von für auf aus bei nach nur noch schon sehr mehr wieder heute morgen gestern woche tage tag ich mein meine meinem meinen mir mich wir sie ihr ein eine einen einem einer eines hab habe hat haben kann können muss will wollen")
    .split(" "),
);
const contentWords = (s: string) => new Set(normText(s).split(" ").filter((w) => w.length >= 3 && !STOPWORDS.has(w)));

/** The quote must be about this item: it shares at least one content word with the item's own text. */
export function evidenceTiedToItem(
  evidence: string | null | undefined,
  item: Pick<NotebookItem, "summary" | "tags" | "sport" | "subtype">,
): boolean {
  if (!evidence) return false;
  const have = contentWords([item.summary, item.tags.join(" "), item.sport ?? "", item.subtype ?? ""].join(" "));
  for (const w of contentWords(evidence)) if (have.has(w)) return true;
  return false;
}

/** A quote that really is in an athlete message AND is about the item. */
const evidenceOk = (evidence: string | null | undefined, messages: string[], item: NotebookItem) =>
  evidenceQuoted(evidence, messages) && evidenceTiedToItem(evidence, item);
```

(c) Replace `isSafetyProtected` with a version built on an exported `isHealthLike`:

```ts
export function isHealthLike(item: { kind: string; subtype?: string | null; tags?: string[] }): boolean {
  return item.kind === "health" || item.subtype === "pain" || item.subtype === "illness" || (item.tags ?? []).includes("illness");
}

export function isSafetyProtected(
  item: Pick<NotebookItem, "kind" | "subtype" | "tags" | "severity" | "trend" | "effects">,
  evidenceMinSeverity: number,
): boolean {
  if (!isHealthLike(item)) return false;
  return (item.severity ?? 0) >= evidenceMinSeverity || item.trend === "worse" || item.effects.some((e) => RESTRICTIVE_EFFECTS.has(e.type));
}
```

(d) In the `add` branch of `planNotebookOps`: after the source-coercion line (`const it = …`) add

```ts
      // An LLM-added health item with no severity would never be gated: give it the evidence threshold.
      const withSeverity = ctx.actor === "llm" && isHealthLike(it) && it.severity == null ? { ...it, severity: ctx.evidenceMinSeverity } : it;
```
and use `withSeverity` in place of `it` for everything after (the date check can keep using `it`; the dedupe, `batchAdds.push` and `changes.push` must use `withSeverity`). Replace the `dupExisting` lookup so it scans the batch working copy:

```ts
      const dupExisting = [...working.values()].find(
        (e) => e.status === "active" && e.kind === withSeverity.kind && normText(e.summary) === text && overlaps(e.startsOn, e.endsOn, withSeverity.startsOn, withSeverity.endsOn),
      );
```
(`text` must be computed from `withSeverity.summary`, same value.)

(e) In the `update` branch replace `!evidenceQuoted(patch.evidence, ctx.athleteMessages)` with `!evidenceOk(patch.evidence, ctx.athleteMessages, original)`; in the `resolve` branch replace `!evidenceQuoted(op.evidence, ctx.athleteMessages)` with `!evidenceOk(op.evidence, ctx.athleteMessages, original)`.

- [ ] **Step 4: Implement in `types.ts`** — in `itemFields` replace the `sourceMessageAt` line with:

```ts
  sourceMessageAt: z.iso.datetime({ offset: true }).nullable().optional(),
```

- [ ] **Step 5: Repair existing tests the new rule legitimately changes**

Run: `pnpm vitest run agents/notebook`
Existing evidence tests build health items with the helper's default summary `"Away for work"`, so their quotes ("My knee is FINE now") no longer tie. In `ops.test.ts` give every health `knee`/`sick`/`mild` fixture a summary the quote is about (`summary: "Left knee pain"`, `summary: "Flu with fever"`, …) and, where an evidence string must tie to a different word, adjust the *item*, never the production rule. Do not weaken any assertion.
Expected after repair: `pnpm vitest run agents/notebook` PASS.

- [ ] **Step 6: Full verification**

Run: `pnpm test && npx tsc --noEmit`
Expected: all green.

- [ ] **Step 7: Commit**

```bash
git add apps/backend/agents/notebook
git commit -m "fix(notebook): tie evidence to the item, default LLM health severity, punctuation as word break, batch-aware dedupe, validated sourceMessageAt"
```

---

### Task 3: Per-op failure collection, DB duplicate guard, narrower missing-table check

**Files:**
- Create: `apps/backend/agents/notebook/writeErrors.ts`, `apps/backend/agents/notebook/writeErrors.test.ts`
- Modify: `apps/backend/agents/notebook/store.ts`, `apps/backend/api/routes/notebook.ts`
- Modify: `apps/backend/settings/missingTable.ts`, `apps/backend/settings/missingTable.test.ts`

**Interfaces:**
- Produces: `classifyWriteError(error: { code?: string | null; message?: string | null }): "duplicate" | "failed"`; `applyNotebookOps(...)` now returns `{ applied, rejected, failed: { index: number; error: string }[] }` and never throws for a per-op DB error (a unique-violation on insert becomes `rejected: { reason: "duplicate" }`); new `loadEffectThresholds(athleteId): Promise<EffectThresholds>` in `store.ts`; `POST /notebook/:athleteId` returns HTTP 207 when `failed` is non-empty, else 200.
- `isMissingTableError` returns true only for codes `42P01`/`PGRST205` or the two exact messages about `athlete_settings`.

- [ ] **Step 1: Failing tests**

`agents/notebook/writeErrors.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { classifyWriteError } from "./writeErrors.js";

describe("classifyWriteError", () => {
  it("treats a unique violation as a duplicate", () => {
    expect(classifyWriteError({ code: "23505", message: "duplicate key value violates unique constraint" })).toBe("duplicate");
  });
  it("treats everything else as a failure", () => {
    expect(classifyWriteError({ code: "42501", message: "permission denied" })).toBe("failed");
    expect(classifyWriteError({ message: "fetch failed" })).toBe("failed");
  });
});
```

Replace the second test in `settings/missingTable.test.ts` and add one:

```ts
  it("recognises the two exact messages about athlete_settings", () => {
    expect(isMissingTableError({ message: "Could not find the table 'public.athlete_settings' in the schema cache" })).toBe(true);
    expect(isMissingTableError({ message: 'relation "athlete_settings" does not exist' })).toBe(true);
    expect(isMissingTableError({ message: 'relation "public.athlete_settings" does not exist' })).toBe(true);
  });
  it("does not treat permission or other 'does not exist' errors as a missing table", () => {
    expect(isMissingTableError({ code: "42501", message: "permission denied for table athlete_settings" })).toBe(false);
    expect(isMissingTableError({ code: "42703", message: 'column "level" does not exist' })).toBe(false);
    expect(isMissingTableError({ message: "role \"x\" does not exist" })).toBe(false);
  });
```

Run: `pnpm vitest run agents/notebook/writeErrors.test.ts settings/missingTable.test.ts` → FAIL (module missing / old behaviour).

- [ ] **Step 2: Implement `writeErrors.ts`**

```ts
// apps/backend/agents/notebook/writeErrors.ts
// Pure: classify a Postgres/PostgREST write error. 23505 = unique violation (a concurrent identical add).
export function classifyWriteError(error: { code?: string | null; message?: string | null }): "duplicate" | "failed" {
  return error.code === "23505" ? "duplicate" : "failed";
}
```

- [ ] **Step 3: Implement `missingTable.ts`**

```ts
// apps/backend/settings/missingTable.ts
// Pure: is this a "migration not applied yet" error (safe to fall back to defaults) rather than a real failure?
// Deliberately narrow: a permission or any other error must never silently reset tightened safety thresholds.
const EXACT_MESSAGES = [
  /^could not find the table 'public\.athlete_settings' in the schema cache$/,
  /^relation "(public\.)?athlete_settings" does not exist$/,
];

export function isMissingTableError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const msg = (error.message ?? "").trim().toLowerCase();
  return EXACT_MESSAGES.some((re) => re.test(msg));
}
```

- [ ] **Step 4: Rewrite `applyNotebookOps` in `store.ts`** — add imports `import { classifyWriteError } from "./writeErrors.js";`, `import { loadAthleteSettings } from "../../settings/loadSettings.js";`, `import { thresholdValue } from "../../settings/thresholds.js";`, `import type { EffectThresholds } from "./effects.js";`. Replace the return type and the `for` loop with:

```ts
export async function applyNotebookOps(
  athleteId: string,
  ops: unknown[],
  opts: { actor: Actor; athleteMessages?: string[]; today?: string },
): Promise<{ applied: { index: number; type: string; id: string }[]; rejected: RejectedOp[]; failed: { index: number; error: string }[] }> {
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
  const failed: { index: number; error: string }[] = [];
  for (const { index, change } of changes) {
    try {
      if (change.type === "insert") {
        const { data, error } = await db.from("athlete_notebook").insert(toNotebookRow(athleteId, change.item)).select("id").single();
        if (error) {
          if (classifyWriteError(error) === "duplicate") {
            rejected.push({ index, reason: "duplicate" });
            continue;
          }
          throw new Error(`notebook insert: ${error.message}`);
        }
        applied.push({ index, type: "insert", id: data.id as string });
      } else if (change.type === "update") {
        const { data, error } = await db
          .from("athlete_notebook")
          .update({ ...toNotebookPatchRow(change.patch), updated_at: new Date().toISOString() })
          .eq("id", change.id)
          .eq("athlete_id", athleteId)
          .eq("status", "active")
          .select("id");
        if (error) throw new Error(`notebook update: ${error.message}`);
        if (!data?.length) {
          rejected.push({ index, reason: "not_active" });
          continue;
        }
        applied.push({ index, type: "update", id: change.id });
      } else {
        const now = new Date().toISOString();
        const { data, error } = await db
          .from("athlete_notebook")
          .update({ status: "resolved", resolved_at: now, updated_at: now, ...(change.evidence ? { evidence: change.evidence } : {}) })
          .eq("id", change.id)
          .eq("athlete_id", athleteId)
          .eq("status", "active")
          .select("id");
        if (error) throw new Error(`notebook resolve: ${error.message}`);
        if (!data?.length) {
          rejected.push({ index, reason: "not_active" });
          continue;
        }
        applied.push({ index, type: "resolve", id: change.id });
      }
    } catch (e) {
      failed.push({ index, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { applied, rejected, failed };
}

/** Effect thresholds for `resolveDayEffects`/`findConflicts`, resolved through the settings seam (override → calibration → level → default). */
export async function loadEffectThresholds(athleteId: string): Promise<EffectThresholds> {
  const s = await loadAthleteSettings(athleteId);
  return {
    painStopSeverity: thresholdValue("notebook.pain_stop_severity", s),
    painClearSeverity: thresholdValue("notebook.pain_clear_severity", s),
    painClearDays: thresholdValue("notebook.pain_clear_days", s),
    illnessReturnDays: thresholdValue("notebook.illness_return_days", s),
    illnessReturnCapFraction: thresholdValue("notebook.illness_return_cap_fraction", s),
  };
}
```

- [ ] **Step 5: Route** — in `api/routes/notebook.ts` change the POST handler's success line to:

```ts
    const result = await applyNotebookOps(c.req.param("athleteId"), parsed.data.ops, { actor: "athlete_ui" });
    return c.json(result, result.failed.length ? 207 : 200);
```

- [ ] **Step 6: Verify**

Run: `pnpm test && npx tsc --noEmit`
Expected: all green (existing store/route callers compile because `failed` is additive).

- [ ] **Step 7: Commit**

```bash
git add apps/backend/agents/notebook apps/backend/settings apps/backend/api/routes/notebook.ts
git commit -m "fix(notebook): collect per-op failures, map unique violations to duplicate, narrow isMissingTableError"
```
