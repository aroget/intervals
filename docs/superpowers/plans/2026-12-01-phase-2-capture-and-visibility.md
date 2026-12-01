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

> **Owner action (after Task 1 is committed, before Tasks 7 and 9 are exercised live):** run the migration's pre-check query, then the migration in the Supabase SQL editor, then `pnpm check:schema:p2` → "All Phase 2 columns present." Unit tests do not need the migration. The controller must stop and ask the owner to do this before running `scripts/checkExtractionLease.ts` (Task 6) or any live sync.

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

---

### Task 4: Pure chat-capture modules (render, tool-op mapping, conflicts, notebook block)

**Files:**
- Create: `apps/backend/agents/notebook/render.ts`, `render.test.ts`
- Create: `apps/backend/agents/notebook/toolOps.ts`, `toolOps.test.ts`
- Create: `apps/backend/agents/notebook/conflicts.ts`, `conflicts.test.ts`
- Create: `apps/backend/agents/chat/notebookContext.ts`, `notebookContext.test.ts`
- Modify: `apps/backend/agents/notebook/noOwnerLiterals.test.ts` (add `agents/chat/notebookContext.ts` and `agents/tools/recordAthleteFact.ts` to `TARGETS`)

**Interfaces:**
- Produces:
  - `refFor(id: string): string` (first 8 chars), `describeEffect(e: Effect): string`, `describeWindow(i): string`, `describeItem(i: NotebookItem): string` → `"[#abcd1234] Left knee pain (since 2026-11-29; severity 5/10; run; no moderate/hard intensity)"`.
  - `ToolOpInput`, `resolveRef(ref: string | undefined, items: Pick<NotebookItem,"id">[]): string | null` (unique id-prefix match, ≥6 chars, optional leading `#`), `toNotebookOps(raw: ToolOpInput[], items, meta: { threadId: string; messageAt: string }): { ops: unknown[]; badRefs: number[] }`.
  - `PrescriptionLite`, `Conflict`, `findConflicts(items: NotebookItem[], prescriptions: PrescriptionLite[], th: EffectThresholds): Conflict[]`.
  - `renderNotebookBlock(items: NotebookItem[], header?: string): string`.

- [ ] **Step 1: Failing tests**

`agents/notebook/render.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { describeEffect, describeItem, describeWindow, refFor } from "./render.js";
import type { NotebookItem } from "./types.js";

const item = (o: Partial<NotebookItem> = {}): NotebookItem => ({
  id: "abcd1234-aaaa-4aaa-8aaa-aaaaaaaaaaaa", athleteId: "a", kind: "health", summary: "Left knee pain", startsOn: "2026-11-29", endsOn: null,
  status: "active", resolvedAt: null, priority: 0, effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }], tags: [], subtype: "pain",
  severity: 5, sport: "run", trend: "worse", evidence: null, source: "chat", sourceThreadId: null, sourceMessageAt: null,
  createdAt: "2026-11-29T10:00:00Z", updatedAt: "2026-11-29T10:00:00Z", ...o,
});

describe("render", () => {
  it("refFor is the first 8 id chars", () => expect(refFor("abcd1234-aaaa")).toBe("abcd1234"));
  it("describes every effect type", () => {
    expect(describeEffect({ type: "unavailable" })).toBe("unavailable");
    expect(describeEffect({ type: "max_duration", minutes: 45 })).toBe("max 45 min");
    expect(describeEffect({ type: "no_intensity", levels: ["hard"] })).toBe("no hard intensity");
    expect(describeEffect({ type: "avoid_sport", sports: ["run", "swim"] })).toBe("avoid run/swim");
    expect(describeEffect({ type: "planned_session", sport: "bike", durationMin: 45, intensity: "easy" })).toBe("planned: 45 min easy bike");
  });
  it("describes windows", () => {
    expect(describeWindow({ startsOn: "2026-12-03", endsOn: "2026-12-03" })).toBe("on 2026-12-03");
    expect(describeWindow({ startsOn: "2026-12-03", endsOn: "2026-12-05" })).toBe("2026-12-03 to 2026-12-05");
    expect(describeWindow({ startsOn: "2026-12-03", endsOn: null })).toBe("since 2026-12-03");
    expect(describeWindow({ startsOn: null, endsOn: "2026-12-05" })).toBe("until 2026-12-05");
    expect(describeWindow({ startsOn: null, endsOn: null })).toBe("open-ended");
  });
  it("describes an item with its ref", () => {
    expect(describeItem(item())).toBe("[#abcd1234] Left knee pain (since 2026-11-29; severity 5/10; worse; run; no moderate/hard intensity)");
  });
});
```

`agents/notebook/toolOps.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { resolveRef, toNotebookOps } from "./toolOps.js";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "aaaaaaab-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const items = [{ id: A }, { id: B }];
const meta = { threadId: "99999999-9999-4999-8999-999999999999", messageAt: "2026-12-01T10:00:00.000Z" };

describe("resolveRef", () => {
  it("matches a unique prefix, with or without #", () => {
    expect(resolveRef("#aaaaaaaa", items)).toBe(A);
    expect(resolveRef("aaaaaaab", items)).toBe(B);
  });
  it("rejects ambiguous, short, unknown or missing refs", () => {
    expect(resolveRef("aaaaaa", items)).toBeNull(); // prefix of both
    expect(resolveRef("aaa", items)).toBeNull();
    expect(resolveRef("zzzzzzzz", items)).toBeNull();
    expect(resolveRef(undefined, items)).toBeNull();
  });
});

describe("toNotebookOps", () => {
  it("maps an add, stamping chat source, thread and message time, dropping undefined fields", () => {
    const { ops, badRefs } = toNotebookOps([{ op: "add", kind: "constraint", summary: "Dentist", startsOn: "2026-12-02", endsOn: "2026-12-02" }], items, meta);
    expect(badRefs).toEqual([]);
    expect(ops).toEqual([
      { op: "add", item: { kind: "constraint", summary: "Dentist", startsOn: "2026-12-02", endsOn: "2026-12-02", source: "chat", sourceThreadId: meta.threadId, sourceMessageAt: meta.messageAt } },
    ]);
  });
  it("maps an update to a patch of only the provided patchable fields", () => {
    const { ops } = toNotebookOps([{ op: "update", ref: "#aaaaaaaa", severity: 7, trend: "worse", evidence: "it got worse", kind: "event" }], items, meta);
    expect(ops).toEqual([{ op: "update", id: A, patch: { severity: 7, trend: "worse", evidence: "it got worse" } }]);
  });
  it("maps a resolve and keeps the evidence quote", () => {
    const { ops } = toNotebookOps([{ op: "resolve", ref: "aaaaaaab", evidence: "knee is fine now" }], items, meta);
    expect(ops).toEqual([{ op: "resolve", id: B, evidence: "knee is fine now" }]);
  });
  it("keeps indices stable for a bad ref by emitting an invalid placeholder", () => {
    const { ops, badRefs } = toNotebookOps(
      [{ op: "resolve", ref: "nope", evidence: "x y z w" }, { op: "add", kind: "preference", summary: "Hates treadmills" }],
      items,
      meta,
    );
    expect(badRefs).toEqual([0]);
    expect(ops).toHaveLength(2);
    expect((ops[0] as { id: string }).id).toBe("unresolved-ref");
  });
});
```

`agents/notebook/conflicts.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { findConflicts } from "./conflicts.js";
import type { EffectThresholds } from "./effects.js";
import type { NotebookItem } from "./types.js";

const th: EffectThresholds = { painStopSeverity: 4, painClearSeverity: 2, painClearDays: 2, illnessReturnDays: 3, illnessReturnCapFraction: 0.6 };
const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: "11111111-1111-4111-8111-111111111111", athleteId: "a", kind: "constraint", summary: "x", startsOn: "2026-12-03", endsOn: "2026-12-05",
  status: "active", resolvedAt: null, priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null,
  source: "chat", sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", ...o,
});
const rx = (workoutDate: string, sport: string, intensity: string, durationMin: number) => ({ workoutDate, sport, intensity, durationMin });

describe("findConflicts", () => {
  it("flags a prescription that breaks a no_intensity effect inside the window only", () => {
    const items = [item({ effects: [{ type: "no_intensity", levels: ["hard"] }] })];
    const c = findConflicts(items, [rx("2026-12-04", "bike", "hard", 60), rx("2026-12-04", "bike", "easy", 60), rx("2026-12-06", "bike", "hard", 60)], th);
    expect(c).toEqual([{ date: "2026-12-04", sport: "bike", intensity: "hard", durationMin: 60, reasons: ["hard intensity is not allowed"] }]);
  });
  it("flags unavailable days, duration caps and avoided sports", () => {
    const items = [
      item({ effects: [{ type: "unavailable" }], startsOn: "2026-12-03", endsOn: "2026-12-03" }),
      item({ id: "22222222-2222-4222-8222-222222222222", effects: [{ type: "max_duration", minutes: 45 }, { type: "avoid_sport", sports: ["run"] }], startsOn: "2026-12-04", endsOn: "2026-12-04" }),
    ];
    const c = findConflicts(items, [rx("2026-12-03", "run", "easy", 30), rx("2026-12-04", "run", "easy", 60)], th);
    expect(c[0].reasons).toEqual(["athlete is unavailable that day"]);
    expect(c[1].reasons).toEqual(["60 min exceeds the 45 min cap", "run should be avoided"]);
  });
  it("flags sport-specific pain restrictions only for that sport", () => {
    const items = [item({ kind: "health", subtype: "pain", severity: 6, sport: "run", startsOn: "2026-12-01", endsOn: null })];
    const c = findConflicts(items, [rx("2026-12-04", "run", "moderate", 40), rx("2026-12-04", "bike", "moderate", 40)], th);
    expect(c).toHaveLength(1);
    expect(c[0].sport).toBe("run");
  });
  it("returns conflicts sorted by date and nothing when there are none", () => {
    expect(findConflicts([], [rx("2026-12-04", "bike", "hard", 60)], th)).toEqual([]);
  });
});
```

`agents/chat/notebookContext.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { renderNotebookBlock } from "./notebookContext.js";
import type { NotebookItem } from "../notebook/types.js";

const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: "abcd1234-aaaa-4aaa-8aaa-aaaaaaaaaaaa", athleteId: "a", kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05",
  status: "active", resolvedAt: null, priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null,
  source: "chat", sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", ...o,
});

describe("renderNotebookBlock", () => {
  it("groups active items by section with refs", () => {
    const out = renderNotebookBlock([
      item({}),
      item({ id: "bbbb2222-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "health", subtype: "pain", summary: "Left knee pain", severity: 5, startsOn: "2026-11-29", endsOn: null }),
      item({ id: "cccc3333-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "preference", summary: "Dislikes treadmills", startsOn: null, endsOn: null }),
    ]);
    expect(out).toContain("ACTIVE HEALTH:\n- [#bbbb2222] Left knee pain");
    expect(out).toContain("CONSTRAINTS:\n- [#abcd1234] Away for work");
    expect(out).toContain("PREFERENCES:\n- [#cccc3333] Dislikes treadmills");
    expect(out.indexOf("ACTIVE HEALTH")).toBeLessThan(out.indexOf("CONSTRAINTS"));
  });
  it("omits resolved and expired items and says so when empty", () => {
    const out = renderNotebookBlock([item({ status: "resolved" }), item({ status: "expired" })]);
    expect(out).toContain("Nothing recorded yet.");
    expect(out).not.toContain("Away for work");
  });
  it("contains no clock timestamps (the block sits in a cached prompt prefix)", () => {
    expect(renderNotebookBlock([item({})])).not.toMatch(/\d{2}:\d{2}/);
  });
  it("accepts a custom header", () => {
    expect(renderNotebookBlock([], "CUSTOM HEADER:").startsWith("CUSTOM HEADER:")).toBe(true);
  });
});
```

Run: `cd apps/backend && pnpm vitest run agents/notebook/render.test.ts agents/notebook/toolOps.test.ts agents/notebook/conflicts.test.ts agents/chat/notebookContext.test.ts` → FAIL (modules missing).

- [ ] **Step 2: Implement `render.ts`**

```ts
// apps/backend/agents/notebook/render.ts
// Pure text rendering of notebook items, shared by the chat context, the extractor prompt and the daily planner context.
import type { Effect, NotebookItem } from "./types.js";

export const refFor = (id: string): string => id.slice(0, 8);

export function describeEffect(e: Effect): string {
  switch (e.type) {
    case "unavailable":
      return "unavailable";
    case "max_duration":
      return `max ${e.minutes} min`;
    case "no_intensity":
      return `no ${e.levels.join("/")} intensity`;
    case "avoid_sport":
      return `avoid ${e.sports.join("/")}`;
    case "planned_session":
      return `planned: ${e.durationMin} min ${e.intensity} ${e.sport}`;
  }
}

export function describeWindow(i: Pick<NotebookItem, "startsOn" | "endsOn">): string {
  if (i.startsOn && i.endsOn) return i.startsOn === i.endsOn ? `on ${i.startsOn}` : `${i.startsOn} to ${i.endsOn}`;
  if (i.startsOn) return `since ${i.startsOn}`;
  if (i.endsOn) return `until ${i.endsOn}`;
  return "open-ended";
}

export function describeItem(i: NotebookItem): string {
  const bits = [describeWindow(i)];
  if (i.severity !== null) bits.push(`severity ${i.severity}/10`);
  if (i.trend) bits.push(i.trend === "same" ? "unchanged" : i.trend);
  if (i.sport) bits.push(i.sport);
  for (const e of i.effects) bits.push(describeEffect(e));
  return `[#${refFor(i.id)}] ${i.summary} (${bits.join("; ")})`;
}
```

- [ ] **Step 3: Implement `toolOps.ts`**

```ts
// apps/backend/agents/notebook/toolOps.ts
// Pure: turn the chat tool's flat input into NotebookOp objects (validated later by planNotebookOps).
import type { NotebookItem } from "./types.js";

export interface ToolOpInput {
  op: "add" | "update" | "resolve";
  /** 8-char id from the notebook block, for update/resolve. */
  ref?: string;
  kind?: string;
  summary?: string;
  startsOn?: string | null;
  endsOn?: string | null;
  subtype?: string | null;
  severity?: number | null;
  sport?: string | null;
  trend?: string | null;
  tags?: string[];
  effects?: unknown[];
  priority?: number;
  evidence?: string | null;
}

const clean = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export function resolveRef(ref: string | undefined, items: Pick<NotebookItem, "id">[]): string | null {
  const r = (ref ?? "").replace(/^#/, "").trim().toLowerCase();
  if (r.length < 6) return null;
  const hits = items.filter((i) => i.id.toLowerCase().startsWith(r));
  return hits.length === 1 ? hits[0].id : null;
}

export function toNotebookOps(
  raw: ToolOpInput[],
  items: Pick<NotebookItem, "id">[],
  meta: { threadId: string; messageAt: string },
): { ops: unknown[]; badRefs: number[] } {
  const badRefs: number[] = [];
  const ops = raw.map((r, index) => {
    if (r.op === "add") {
      return {
        op: "add",
        item: clean({
          kind: r.kind, summary: r.summary, startsOn: r.startsOn, endsOn: r.endsOn, subtype: r.subtype, severity: r.severity,
          sport: r.sport, trend: r.trend, tags: r.tags, effects: r.effects, priority: r.priority, evidence: r.evidence,
          source: "chat", sourceThreadId: meta.threadId, sourceMessageAt: meta.messageAt,
        }),
      };
    }
    const id = resolveRef(r.ref, items);
    if (!id) {
      badRefs.push(index);
      return { op: r.op, id: "unresolved-ref" }; // fails schema validation, keeping indices aligned
    }
    if (r.op === "update") {
      return {
        op: "update",
        id,
        patch: clean({
          summary: r.summary, startsOn: r.startsOn, endsOn: r.endsOn, priority: r.priority, effects: r.effects, tags: r.tags,
          severity: r.severity, trend: r.trend, evidence: r.evidence,
        }),
      };
    }
    return { op: "resolve", id, evidence: r.evidence ?? undefined };
  });
  return { ops, badRefs };
}
```

- [ ] **Step 4: Implement `conflicts.ts`**

```ts
// apps/backend/agents/notebook/conflicts.ts
// Pure: which already-prescribed workouts violate the notebook's current effects? Surfaced to the coach after a write
// so it can propose an adjustment (nothing is changed here).
import { resolveDayEffects, type EffectThresholds } from "./effects.js";
import type { NotebookItem } from "./types.js";

export interface PrescriptionLite {
  workoutDate: string;
  sport: string | null;
  durationMin: number | null;
  intensity: string | null;
}

export interface Conflict {
  date: string;
  sport: string | null;
  intensity: string | null;
  durationMin: number | null;
  reasons: string[];
}

export function findConflicts(items: NotebookItem[], prescriptions: PrescriptionLite[], th: EffectThresholds): Conflict[] {
  const out: Conflict[] = [];
  for (const rx of prescriptions) {
    const fx = resolveDayEffects(items, rx.workoutDate, th);
    const reasons: string[] = [];
    if (fx.unavailable) reasons.push("athlete is unavailable that day");
    if (fx.maxDurationMin !== null && rx.durationMin !== null && rx.durationMin > fx.maxDurationMin) {
      reasons.push(`${rx.durationMin} min exceeds the ${fx.maxDurationMin} min cap`);
    }
    if (rx.intensity && (fx.noIntensity as string[]).includes(rx.intensity)) reasons.push(`${rx.intensity} intensity is not allowed`);
    if (rx.sport && rx.intensity && (fx.sportRestrictions[rx.sport] as string[] | undefined)?.includes(rx.intensity)) {
      reasons.push(`${rx.intensity} ${rx.sport} is not allowed`);
    }
    if (rx.sport && fx.avoidSports.includes(rx.sport)) reasons.push(`${rx.sport} should be avoided`);
    if (reasons.length) out.push({ date: rx.workoutDate, sport: rx.sport, intensity: rx.intensity, durationMin: rx.durationMin, reasons });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
```

- [ ] **Step 5: Implement `notebookContext.ts`**

```ts
// apps/backend/agents/chat/notebookContext.ts
// Pure: the notebook block placed in the volatile system message (it changes after any turn, so it must not sit in the cached prefix).
import { describeItem } from "../notebook/render.js";
import type { NotebookItem } from "../notebook/types.js";

const DEFAULT_HEADER =
  "ATHLETE NOTEBOOK (what you currently know about the athlete; use the [#ref] with recordAthleteFact to update or resolve an item):";

const isHealth = (i: NotebookItem) => i.kind === "health" || i.subtype === "pain" || i.subtype === "illness";

export function renderNotebookBlock(items: NotebookItem[], header: string = DEFAULT_HEADER): string {
  const active = items.filter((i) => i.status === "active");
  const sections: [string, NotebookItem[]][] = [
    ["ACTIVE HEALTH", active.filter(isHealth)],
    ["CONSTRAINTS", active.filter((i) => !isHealth(i) && i.kind === "constraint")],
    ["PLANNED SESSIONS", active.filter((i) => !isHealth(i) && i.kind === "intent")],
    ["EVENTS", active.filter((i) => !isHealth(i) && i.kind === "event")],
    ["PREFERENCES", active.filter((i) => !isHealth(i) && i.kind === "preference")],
  ];
  const lines = [header];
  let any = false;
  for (const [title, list] of sections) {
    if (!list.length) continue;
    any = true;
    lines.push(`${title}:`, ...list.map((i) => `- ${describeItem(i)}`));
  }
  if (!any) lines.push("Nothing recorded yet.");
  return lines.join("\n");
}
```

- [ ] **Step 6: Guard test** — in `agents/notebook/noOwnerLiterals.test.ts` extend `TARGETS` with `"agents/chat/notebookContext.ts"` and `"agents/tools/recordAthleteFact.ts"`. (The second file does not exist until Task 5; add it to `TARGETS` in Task 5 instead if the guard errors on a missing path.)

- [ ] **Step 7: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → all green.

```bash
git add apps/backend/agents
git commit -m "feat(notebook): render, tool-op mapping, conflict finder and chat notebook block (pure)"
```

---

### Task 5: `recordAthleteFact` tool and chat wiring

Replaces `saveMemory`, injects the notebook into chat and into the daily planner's interim context (R6), removes the dead non-streaming agent (R7), and stops legacy `note` memories from being retrieved.

**Files:**
- Create: `apps/backend/agents/tools/recordAthleteFact.ts`
- Delete: `apps/backend/agents/tools/saveMemory.ts`
- Modify: `apps/backend/agents/chat/agent.ts`, `agents/chat/prompt.ts`, `agents/chat/conversationContext.ts`, `agents/tools/searchMemory.ts`, `agents/llm/adapter.ts`, `agents/notebook/noOwnerLiterals.test.ts`

**Interfaces:**
- Consumes: `loadNotebook`, `applyNotebookOps`, `loadEffectThresholds` (`agents/notebook/store.ts`); `toNotebookOps`, `ToolOpInput`; `findConflicts`; `renderNotebookBlock`; `refFor`; `loadPrescribedWorkouts`, `loadProfile` (`db/loaders.ts`).
- Produces: `makeRecordAthleteFact(ctx: { threadId: string; athleteMessages: string[]; messageAt: string }): AgentTool<{ athleteId: string; ops: ToolOpInput[] }, unknown>`; `buildCrossSessionSystemMessage(crossSessionContext: string, notebookBlock?: string): string`; `getThreadContext(threadId, opts?: { notebookBlock?: string })` is added in Task 7.

- [ ] **Step 1: Write the tool** — `agents/tools/recordAthleteFact.ts`:

```ts
// apps/backend/agents/tools/recordAthleteFact.ts
// Chat tool: the coach records what the athlete says into the notebook. Replaces saveMemory.
import { loadPrescribedWorkouts, loadProfile } from "../../db/loaders.js";
import { addDays, todayFor } from "../../utils/dates.js";
import { findConflicts, type Conflict } from "../notebook/conflicts.js";
import { refFor } from "../notebook/render.js";
import { applyNotebookOps, loadEffectThresholds, loadNotebook } from "../notebook/store.js";
import { toNotebookOps, type ToolOpInput } from "../notebook/toolOps.js";
import type { AgentTool } from "../llm/types.js";

export interface RecordAthleteFactContext {
  threadId: string;
  /** Athlete-authored messages available as evidence this turn (recent user messages + the current one). */
  athleteMessages: string[];
  /** ISO instant of the current turn. */
  messageAt: string;
}

const MAX_OPS = 5;

export function makeRecordAthleteFact(ctx: RecordAthleteFactContext): AgentTool<{ athleteId: string; ops: ToolOpInput[] }, unknown> {
  return {
    name: "recordAthleteFact",
    description:
      "Record, correct or close a fact in the athlete's notebook (injury/pain, illness, travel or work windows, availability limits, a session they plan to do, preferences, races). Call it as soon as the athlete reveals something that should change how they are coached, using absolute YYYY-MM-DD dates. To update or resolve an existing item pass its ref (the [#xxxxxxxx] in the ATHLETE NOTEBOOK block). Resolving or relaxing an injury/illness item requires `evidence`: the athlete's own words, quoted verbatim from one of their messages. The result lists what was saved (`applied`), what was refused (`rejected`) and any upcoming prescribed workouts that now clash (`conflicts`).",
    parametersJsonSchema: {
      type: "object",
      properties: {
        athleteId: { type: "string" },
        ops: {
          type: "array",
          maxItems: MAX_OPS,
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["add", "update", "resolve"] },
              ref: { type: "string", description: "8-char id from the notebook block (update/resolve only)." },
              kind: { type: "string", enum: ["constraint", "health", "event", "intent", "preference"] },
              summary: { type: "string", description: "Short, self-contained statement (max 280 chars)." },
              startsOn: { type: ["string", "null"], description: "YYYY-MM-DD" },
              endsOn: { type: ["string", "null"], description: "YYYY-MM-DD; omit/null if open-ended. Never invent an end date." },
              subtype: { type: ["string", "null"], enum: ["pain", "illness", "travel", "work_family", "equipment_weather", "cycle", "other", null] },
              severity: { type: ["integer", "null"], description: "0-10; use 5 for an injury/illness when not stated." },
              sport: { type: ["string", "null"], enum: ["bike", "run", "swim", "strength", "other", null] },
              trend: { type: ["string", "null"], enum: ["better", "same", "worse", null] },
              tags: { type: "array", items: { type: "string" }, description: 'Use "illness" for any illness.' },
              effects: {
                type: "array",
                description:
                  'Only what the athlete actually restricts. Shapes: {"type":"unavailable"}; {"type":"max_duration","minutes":n}; {"type":"no_intensity","levels":["moderate"|"hard"]}; {"type":"avoid_sport","sports":[...]}; {"type":"planned_session","sport":"bike|run|swim|strength|other","durationMin":n,"intensity":"easy|moderate|hard"}.',
                items: { type: "object" },
              },
              priority: { type: "integer" },
              evidence: { type: ["string", "null"], description: "Verbatim athlete quote (required to resolve/relax health items)." },
            },
            required: ["op"],
          },
        },
      },
      required: ["athleteId", "ops"],
    },
    async execute({ athleteId, ops }) {
      const items = await loadNotebook(athleteId);
      const { ops: notebookOps, badRefs } = toNotebookOps((ops ?? []).slice(0, MAX_OPS), items, { threadId: ctx.threadId, messageAt: ctx.messageAt });
      const result = await applyNotebookOps(athleteId, notebookOps, { actor: "llm", athleteMessages: ctx.athleteMessages });
      const bad = new Set(badRefs);
      const rejected = result.rejected.map((r) => ({ index: r.index, reason: bad.has(r.index) ? "unknown_ref" : r.reason, detail: r.detail }));

      let conflicts: Conflict[] = [];
      if (result.applied.length) {
        const profile = await loadProfile(athleteId);
        const today = todayFor(profile.timezone ?? "UTC", new Date());
        const [after, prescribed, th] = await Promise.all([
          loadNotebook(athleteId),
          loadPrescribedWorkouts(athleteId, { from: today, to: addDays(today, 14) }),
          loadEffectThresholds(athleteId),
        ]);
        conflicts = findConflicts(
          after,
          prescribed.map((p) => ({ workoutDate: p.workoutDate, sport: p.sport, durationMin: p.durationMin, intensity: p.intensity })),
          th,
        );
      }
      return {
        applied: result.applied.map((a) => ({ index: a.index, type: a.type, ref: refFor(a.id) })),
        rejected,
        failed: result.failed.length,
        conflicts,
        note: "Only items listed in `applied` were saved. If `conflicts` is non-empty, tell the athlete which upcoming sessions clash and offer to adjust them with regenerateWorkout.",
      };
    },
  };
}
```

- [ ] **Step 2: `prompt.ts`** — (a) in the tools list replace the `saveMemory` bullet with:

```
- recordAthleteFact       → record, correct or close a fact in the athlete notebook (see NOTEBOOK below)
```
(b) Replace the whole `MEMORY — SAVE PROACTIVELY, DON'T WAIT TO BE ASKED:` section (heading plus its two paragraphs) with:

```
NOTEBOOK — KEEP IT CURRENT:
The ATHLETE NOTEBOOK block in your context is what you currently know about the athlete. Call recordAthleteFact as soon as the athlete reveals something that should change how they are coached: an injury or pain point, an illness, a travel/work/family window, a limit on what they can do on certain days, a session they intend to do, a preference, or a race. Use absolute YYYY-MM-DD dates (resolve "tomorrow"/"Thursday" against today's date) and never invent an end date. Only record what the ATHLETE said or agreed to — never your own suggestions, and nothing the athlete declined.
To update or close an item, pass its [#ref] from the notebook block. To resolve or relax an injury/illness item you MUST pass `evidence` = the athlete's own words, quoted verbatim from one of their messages; if they have not clearly said it is over, ask instead of resolving. Tell the athlete an item was saved only if the tool returned it in `applied`. If it returns `conflicts`, name the clashing upcoming sessions and offer to adjust them (follow CONFIRMING SCHEDULE CHANGES). Do not record one-off feelings ("tired today"), things already in the notebook, or anything the athlete asks you not to remember.
```
(c) Replace `buildCrossSessionSystemMessage` with:

```ts
export function buildCrossSessionSystemMessage(
  crossSessionContext: string,
  notebookBlock: string = "",
): string {
  const notebook = notebookBlock ? `${notebookBlock}\n\n` : "";
  return `${notebook}CROSS-SESSION CONTEXT:\n${crossSessionContext || "No previous session data available yet."}`;
}
```

- [ ] **Step 3: `adapter.ts`** — in the tool status map, replace `saveMemory: "Remembering that…",` with `recordAthleteFact: "Updating your notebook…",`.

- [ ] **Step 4: `agent.ts`** (read the whole file first; line numbers below are from before the edit)
  1. Delete the non-streaming `export async function runChatAgent(...)` entirely (it is not referenced by any route; only a comment in `contextWindow.ts` mentions it — update that comment to mention only `runChatAgentStreaming`). Keep the large doc comment above it but make it describe `runChatAgentStreaming`.
  2. Replace `import { saveMemory } from "../tools/saveMemory.js";` with `import { makeRecordAthleteFact } from "../tools/recordAthleteFact.js";` and add `import { loadNotebook } from "../notebook/store.js";` and `import { renderNotebookBlock } from "./notebookContext.js";`.
  3. In `runChatAgentStreaming`, before the `Promise.all`, add:

```ts
  const notebookItems = await loadNotebook(athleteId).catch((err) => {
    console.warn("[chat] notebook unavailable:", err instanceof Error ? err.message : String(err));
    return [];
  });
  const notebookBlock = renderNotebookBlock(notebookItems);
```
  4. Change the last system message push to `content: buildCrossSessionSystemMessage(crossSessionContext, notebookBlock),`.
  5. In the `tools` array replace `bindAthleteId(saveMemory, athleteId),` with:

```ts
    bindAthleteId(
      makeRecordAthleteFact({
        threadId,
        athleteMessages: [...threadContext.recentMessages.filter((m) => m.role === "user").map((m) => m.content), userMessage],
        messageAt: turnStartedAt.toISOString(),
      }),
      athleteId,
    ),
```
  6. In `buildCrossSessionContext`: request more rows and drop legacy notes. Change `p_limit: 3` to `p_limit: 8`, and replace the memories block with:

```ts
  const memoryRows =
    memoriesResult.status === "fulfilled"
      ? ((memoriesResult.value.data ?? []) as Record<string, unknown>[]).filter((r) => r.memory_type !== "note").slice(0, 3)
      : [];
  if (memoryRows.length) {
    lines.push("\nRelevant past notes:");
    for (const row of memoryRows) lines.push(`  [${row.memory_type}] ${row.content}`);
  }
```
  (the notebook replaces the legacy `note` memories; they remain in the table.)

- [ ] **Step 5: `searchMemory.ts`** — fetch extra rows and drop notes: change `p_limit: Math.min(limit, 20),` to `p_limit: Math.min(limit, 20) + 10,` and in the final `return` map first filter and slice: `((data ?? []) as Record<string, unknown>[]).filter((row) => row.memory_type !== "note").slice(0, Math.min(limit, 20)).map((row) => ({ … }))` (keep the existing mapped fields).

- [ ] **Step 6: `conversationContext.ts`** (R6) — add imports `import { loadNotebook } from "../notebook/store.js";` and `import { renderNotebookBlock } from "./notebookContext.js";`; before the final `return sections.length ? …` add:

```ts
  try {
    const items = await loadNotebook(athleteId);
    if (items.length) {
      sections.push(renderNotebookBlock(items, "ATHLETE NOTEBOOK (current facts the athlete has shared — respect them when prescribing):"));
    }
  } catch {
    // The notebook table may not exist yet; the planner must still run.
  }
```
Update the file's doc comment: "also reads the athlete notebook (interim, until the planner consumes effects in Phase 3b)".

- [ ] **Step 7: Delete `agents/tools/saveMemory.ts`**, then `grep -rn "saveMemory" apps/backend --include="*.ts" --exclude-dir=node_modules` must return nothing (a comment mention is fine if it says "replaced by recordAthleteFact").

- [ ] **Step 8: Guard** — ensure `agents/tools/recordAthleteFact.ts` and `agents/chat/notebookContext.ts` are in `TARGETS` of `noOwnerLiterals.test.ts`.

- [ ] **Step 9: Verify**

Run: `pnpm test && npx tsc --noEmit` → green. There is no unit test for the tool (it is glue); verify by reading that every import resolves and by the live check in Task 11.

- [ ] **Step 10: Commit**

```bash
git add -A apps/backend
git commit -m "feat(chat): recordAthleteFact tool, notebook in chat and planner context, drop saveMemory and dead runChatAgent"
```

---

### Task 6: Extractor core (pure)

**Files:**
- Create: `apps/backend/agents/notebook/extractor.ts`, `apps/backend/agents/notebook/extractor.test.ts`

**Interfaces:**
- Consumes: `todayFor` (`utils/dates.ts`), `resolveRef` (`toolOps.ts`), `describeItem` (`render.ts`), `Message` (`agents/llm/types.ts`), `NotebookItem`.
- Produces:
  - `ExtractorMessage = { seq: number; role: "user" | "assistant"; content: string; createdAt: string }`
  - `ExtractorLlm = (messages: Message[]) => Promise<unknown>`
  - `NOTEBOOK_VOCABULARY: string`, `EXTRACTOR_RULES: string` (also used by the seeding script in Task 11)
  - `buildExtractorMessages(args: ExtractArgs): Message[]`
  - `extractorOpsToNotebookOps(raw: unknown, items: NotebookItem[], meta: { threadId: string; messageAt: string }): unknown[]`
  - `extractOps(args: ExtractArgs, llm: ExtractorLlm): Promise<{ ops: unknown[]; athleteMessages: string[] }>`
  - `ExtractArgs = { messages: ExtractorMessage[]; items: NotebookItem[]; timeZone: string; threadId: string; now: Date }`

- [ ] **Step 1: Failing tests** — `agents/notebook/extractor.test.ts`:

```ts
import { describe, it, expect, vi } from "vitest";
import { buildExtractorMessages, extractOps, extractorOpsToNotebookOps, type ExtractorMessage } from "./extractor.js";
import type { NotebookItem } from "./types.js";

const THREAD = "99999999-9999-4999-8999-999999999999";
const K1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const knee: NotebookItem = {
  id: K1, athleteId: "a", kind: "health", summary: "Left knee pain", startsOn: "2026-11-29", endsOn: null, status: "active", resolvedAt: null,
  priority: 0, effects: [], tags: [], subtype: "pain", severity: 5, sport: "run", trend: null, evidence: null, source: "chat",
  sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-11-29T10:00:00Z", updatedAt: "2026-11-29T10:00:00Z",
};
const msg = (seq: number, role: "user" | "assistant", content: string, createdAt: string): ExtractorMessage => ({ seq, role, content, createdAt });
const meta = { threadId: THREAD, messageAt: "2026-12-01T10:00:00.000Z" };

describe("buildExtractorMessages", () => {
  it("dates every line in the athlete's local calendar (across midnight, ahead of UTC)", () => {
    const berlin = buildExtractorMessages({
      messages: [msg(1, "user", "flying out tomorrow", "2026-12-01T23:20:00Z")],
      items: [], timeZone: "Europe/Berlin", threadId: THREAD, now: new Date("2026-12-01T23:30:00Z"),
    });
    const text = berlin.map((m) => String(m.content)).join("\n");
    expect(text).toContain("Today (athlete local): 2026-12-02 Wednesday");
    expect(text).toContain("[2026-12-02 Wednesday] Athlete: flying out tomorrow");
    const auckland = buildExtractorMessages({
      messages: [msg(1, "user", "day off tomorrow", "2026-12-01T20:00:00Z")],
      items: [], timeZone: "Pacific/Auckland", threadId: THREAD, now: new Date("2026-12-01T21:00:00Z"),
    });
    expect(auckland.map((m) => String(m.content)).join("\n")).toContain("[2026-12-02 Wednesday] Athlete: day off tomorrow");
  });
  it("lists active items with refs and labels the coach's lines", () => {
    const text = buildExtractorMessages({
      messages: [msg(1, "assistant", "How is the knee?", "2026-12-01T09:00:00Z"), msg(2, "user", "better", "2026-12-01T09:01:00Z")],
      items: [knee], timeZone: "UTC", threadId: THREAD, now: new Date("2026-12-01T10:00:00Z"),
    }).map((m) => String(m.content)).join("\n");
    expect(text).toContain("[#aaaaaaaa] Left knee pain");
    expect(text).toContain("Coach: How is the knee?");
  });
  it("falls back to UTC for an invalid time zone", () => {
    const text = buildExtractorMessages({
      messages: [msg(1, "user", "hi there", "2026-12-01T10:00:00Z")], items: [], timeZone: "Not/AZone", threadId: THREAD, now: new Date("2026-12-01T10:00:00Z"),
    }).map((m) => String(m.content)).join("\n");
    expect(text).toContain("[2026-12-01 Tuesday] Athlete: hi there");
  });
});

describe("extractorOpsToNotebookOps", () => {
  it("stamps adds with the extractor source and thread", () => {
    const ops = extractorOpsToNotebookOps({ ops: [{ op: "add", item: { kind: "constraint", summary: "Dentist" } }] }, [], meta);
    expect(ops).toEqual([{ op: "add", item: { kind: "constraint", summary: "Dentist", source: "extractor", sourceThreadId: THREAD, sourceMessageAt: meta.messageAt } }]);
  });
  it("maps refs to ids for update and resolve", () => {
    const ops = extractorOpsToNotebookOps(
      { ops: [{ op: "update", ref: "#aaaaaaaa", patch: { severity: 7 } }, { op: "resolve", ref: "aaaaaaaa", evidence: "knee is fine now" }] }, [knee], meta);
    expect(ops).toEqual([{ op: "update", id: K1, patch: { severity: 7 } }, { op: "resolve", id: K1, evidence: "knee is fine now" }]);
  });
  it("turns unknown refs, junk and unknown op types into invalid ops, and ignores non-arrays", () => {
    const ops = extractorOpsToNotebookOps({ ops: [{ op: "resolve", ref: "nope" }, "junk", { op: "delete" }] }, [knee], meta);
    expect(ops).toEqual([{ op: "invalid" }, { op: "invalid" }, { op: "invalid" }]);
    expect(extractorOpsToNotebookOps({ ops: "x" }, [], meta)).toEqual([]);
    expect(extractorOpsToNotebookOps(null, [], meta)).toEqual([]);
  });
  it("caps the number of ops", () => {
    const many = { ops: Array.from({ length: 25 }, () => ({ op: "add", item: { kind: "preference", summary: "x" } })) };
    expect(extractorOpsToNotebookOps(many, [], meta)).toHaveLength(10);
  });
});

describe("extractOps", () => {
  it("skips the LLM when there is no athlete message", async () => {
    const llm = vi.fn();
    const r = await extractOps({ messages: [msg(1, "assistant", "hello", "2026-12-01T10:00:00Z")], items: [], timeZone: "UTC", threadId: THREAD, now: new Date("2026-12-01T10:00:00Z") }, llm);
    expect(llm).not.toHaveBeenCalled();
    expect(r).toEqual({ ops: [], athleteMessages: [] });
  });
  it("returns mapped ops and the athlete messages (the evidence pool), stamped with the last athlete message time", async () => {
    const llm = vi.fn().mockResolvedValue({ ops: [{ op: "add", item: { kind: "preference", summary: "Hates treadmills" } }] });
    const r = await extractOps(
      { messages: [msg(1, "user", "I hate treadmills", "2026-12-01T09:00:00Z"), msg(2, "assistant", "ok", "2026-12-01T09:01:00Z")], items: [], timeZone: "UTC", threadId: THREAD, now: new Date("2026-12-01T10:00:00Z") },
      llm,
    );
    expect(r.athleteMessages).toEqual(["I hate treadmills"]);
    expect(r.ops).toEqual([{ op: "add", item: { kind: "preference", summary: "Hates treadmills", source: "extractor", sourceThreadId: THREAD, sourceMessageAt: "2026-12-01T09:00:00.000Z" } }]);
  });
});
```

Run: `pnpm vitest run agents/notebook/extractor.test.ts` → FAIL (module missing).

- [ ] **Step 2: Implement `extractor.ts`**

```ts
// apps/backend/agents/notebook/extractor.ts
// Pure: build the extractor prompt from conversation lines and parse its output into NotebookOp objects.
// No DB or LLM import: the LLM is injected (ExtractorLlm) and the runner (extractionRunner.ts) owns I/O.
import { todayFor } from "../../utils/dates.js";
import type { Message } from "../llm/types.js";
import { describeItem } from "./render.js";
import { resolveRef } from "./toolOps.js";
import { INTERRUPTION_SUBTYPES, NOTEBOOK_KINDS, type NotebookItem } from "./types.js";

export interface ExtractorMessage {
  seq: number;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export type ExtractorLlm = (messages: Message[]) => Promise<unknown>;

export interface ExtractArgs {
  messages: ExtractorMessage[];
  items: NotebookItem[];
  timeZone: string;
  threadId: string;
  now: Date;
}

const MAX_OPS = 10;

export const NOTEBOOK_VOCABULARY = `Item fields: kind (${NOTEBOOK_KINDS.join(" | ")}), summary (<=280 chars), startsOn/endsOn (YYYY-MM-DD, optional), subtype (${INTERRUPTION_SUBTYPES.join(" | ")}), severity (0-10), sport (bike | run | swim | strength | other), trend (better | same | worse), tags (strings; use "illness" for any illness), priority (0-10), effects.
Effects (only what the athlete actually restricts): {"type":"unavailable"} | {"type":"max_duration","minutes":n} | {"type":"no_intensity","levels":["moderate"|"hard"]} | {"type":"avoid_sport","sports":[...]} | {"type":"planned_session","sport":...,"durationMin":n,"intensity":"easy"|"moderate"|"hard"}.`;

export const EXTRACTOR_RULES = `1. Record only what the ATHLETE says about themselves or agrees to. The coach's suggestions and observations are not facts. If the athlete declined or ignored a suggestion, record nothing.
2. Every conversation line starts with its local date and weekday. Resolve "tomorrow", "Thursday", "next week" against THAT line's date and always output absolute YYYY-MM-DD dates. If an end date is not stated, omit endsOn — never invent one.
3. Pain or injury: kind "health", subtype "pain", severity 0-10 (5 if unstated), set sport when specific. Add effects only if the athlete says they cannot or should not do something.
4. Illness: kind "health", subtype "illness", tags ["illness"], severity 5 if unstated. Add {"type":"unavailable"} only if they say they are resting/in bed.
5. Travel, work, family or equipment windows: kind "event" or "constraint" with subtype travel, work_family or equipment_weather. Add effects only for a stated limit (for "can't train Thursday" use unavailable with startsOn = endsOn = that date).
6. A concrete session the athlete intends to do ("easy 45 min Z2 ride tomorrow"): kind "intent" with a planned_session effect, startsOn = endsOn = that date.
7. A correction of something already in the notebook is an "update" of that item (use its ref), never a duplicate "add".
8. Resolve an item only when the athlete clearly says the issue is over. For every update or resolve of an injury/illness item include "evidence": a verbatim quote (at least two words) from an ATHLETE line.
9. The notebook lists existing items with refs. Do not re-add what is already there.
10. Do not record chit-chat, how a single session felt ("tired today"), training data, or advice from the coach.
11. If nothing qualifies, output {"ops":[]}.`;

function weekday(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(date);
  }
}

const stamp = (at: Date, timeZone: string) => `${todayFor(timeZone, at)} ${weekday(at, timeZone)}`;

export function buildExtractorMessages(args: ExtractArgs): Message[] {
  const { messages, items, timeZone, now } = args;
  const active = items.filter((i) => i.status === "active");
  const lines = messages.map(
    (m) => `[${stamp(new Date(m.createdAt), timeZone)}] ${m.role === "user" ? "Athlete" : "Coach"}: ${m.content}`,
  );
  return [
    {
      role: "system",
      content: `You maintain a structured notebook about ONE endurance athlete from their conversation with their coach. Output a single JSON object {"ops":[...]} and nothing else.
Op shapes:
{"op":"add","item":{...}}
{"op":"update","ref":"#xxxxxxxx","patch":{summary?,startsOn?,endsOn?,priority?,effects?,tags?,severity?,trend?,evidence?}}
{"op":"resolve","ref":"#xxxxxxxx","evidence":"<verbatim athlete quote>"}
${NOTEBOOK_VOCABULARY}

Rules:
${EXTRACTOR_RULES}`,
    },
    {
      role: "user",
      content: `Today (athlete local): ${stamp(now, timeZone)}

ACTIVE NOTEBOOK:
${active.length ? active.map((i) => describeItem(i)).join("\n") : "(empty)"}

NEW CONVERSATION LINES (oldest first):
${lines.join("\n")}`,
    },
  ];
}

export function extractorOpsToNotebookOps(raw: unknown, items: NotebookItem[], meta: { threadId: string; messageAt: string }): unknown[] {
  const list = (raw as { ops?: unknown } | null)?.ops;
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_OPS).map((o) => {
    if (!o || typeof o !== "object") return { op: "invalid" };
    const op = o as Record<string, unknown>;
    if (op.op === "add" && op.item && typeof op.item === "object") {
      return { op: "add", item: { ...(op.item as Record<string, unknown>), source: "extractor", sourceThreadId: meta.threadId, sourceMessageAt: meta.messageAt } };
    }
    if (op.op === "update" || op.op === "resolve") {
      const id = resolveRef(typeof op.ref === "string" ? op.ref : undefined, items);
      if (!id) return { op: "invalid" };
      return op.op === "update" ? { op: "update", id, patch: op.patch } : { op: "resolve", id, evidence: op.evidence };
    }
    return { op: "invalid" };
  });
}

export async function extractOps(args: ExtractArgs, llm: ExtractorLlm): Promise<{ ops: unknown[]; athleteMessages: string[] }> {
  const athlete = args.messages.filter((m) => m.role === "user");
  if (!athlete.length) return { ops: [], athleteMessages: [] };
  const raw = await llm(buildExtractorMessages(args));
  const last = athlete[athlete.length - 1];
  const ops = extractorOpsToNotebookOps(raw, args.items, { threadId: args.threadId, messageAt: new Date(last.createdAt).toISOString() });
  return { ops, athleteMessages: athlete.map((m) => m.content) };
}
```

- [ ] **Step 3: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green.

```bash
git add apps/backend/agents/notebook/extractor.ts apps/backend/agents/notebook/extractor.test.ts
git commit -m "feat(notebook): extractor prompt and output mapping (pure)"
```

---

### Task 7: Extraction runner, triggers, summary changes

**Files:**
- Create: `apps/backend/agents/notebook/extractionRunner.ts`
- Create: `apps/backend/scripts/checkExtractionLease.ts`
- Modify: `apps/backend/api/routes/chat.ts`, `agents/chat/threads.ts`, `agents/dailyCycle.ts`, `agents/chat/contextWindow.ts`, `agents/chat/agent.ts` (`summarizeThreadIfNeeded` and the `getThreadContext` call), `package.json`
- Modify (frontend): `apps/frontend/components/ChatDrawer.tsx`

**Interfaces:**
- Consumes: `extractOps`, `ExtractorLlm`; `applyNotebookOps`, `loadNotebook`; `structured` (`agents/llm/adapter.ts`); `loadProfile`; columns from Task 1 (`chat_threads.extraction_lease_until`, `chat_threads.extracted_seq`, `chat_messages.seq/kind`).
- Produces:
  - `runExtractionForThread(threadId: string, athleteId: string, deps?: { llm?: ExtractorLlm; now?: Date }): Promise<{ status: "skipped" | "locked" | "done" | "failed"; applied: number }>`
  - `runExtractionCatchUp(athleteId: string): Promise<number>` (number of applied changes)
  - `getThreadContext(threadId: string, opts?: { notebookBlock?: string })`.
  - Env: `LLM_EXTRACT_MODEL` (optional; falls back to `LLM_MODEL`).

> Prerequisite: the Task 1 migration is applied (owner action). The controller must confirm `pnpm check:schema:p2` prints "All Phase 2 columns present." before the live check in Step 6.

- [ ] **Step 1: Write the runner** — `agents/notebook/extractionRunner.ts`:

```ts
// apps/backend/agents/notebook/extractionRunner.ts
// Glue: lease-guarded extraction of new chat lines into the notebook. The watermark (chat_threads.extracted_seq)
// only advances after the ops were applied; the lease (extraction_lease_until) makes concurrent runs yield one winner.
import { z } from "zod";
import { db } from "../../db/client.js";
import { loadProfile } from "../../db/loaders.js";
import { structured } from "../llm/adapter.js";
import { extractOps, type ExtractorLlm, type ExtractorMessage } from "./extractor.js";
import { applyNotebookOps, loadNotebook } from "./store.js";

const LEASE_MS = 5 * 60_000;
const MAX_BATCH = 60;
const OutputSchema = z.object({ ops: z.array(z.record(z.string(), z.unknown())).max(10) });

export type ExtractionStatus = "skipped" | "locked" | "done" | "failed";

const defaultLlm: ExtractorLlm = (messages) =>
  structured(messages, OutputSchema, { model: process.env.LLM_EXTRACT_MODEL || undefined, label: "extract" });

/** First line only, never message bodies (structured() errors can embed the model's raw reply). */
const safeError = (e: unknown) => (e instanceof Error ? e.name : "error") + ": " + String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 120);

export async function runExtractionForThread(
  threadId: string,
  athleteId: string,
  deps: { llm?: ExtractorLlm; now?: Date } = {},
): Promise<{ status: ExtractionStatus; applied: number }> {
  const now = deps.now ?? new Date();
  const { data: thread, error: threadErr } = await db.from("chat_threads").select("extracted_seq").eq("id", threadId).maybeSingle();
  if (threadErr) throw new Error(`extraction: ${threadErr.message}`);
  if (!thread) return { status: "skipped", applied: 0 };
  const from = Number(thread.extracted_seq ?? 0);

  const { data: rows, error: rowsErr } = await db
    .from("chat_messages")
    .select("seq, role, content, created_at")
    .eq("thread_id", threadId)
    .eq("kind", "chat")
    .in("role", ["user", "assistant"])
    .gt("seq", from)
    .order("seq", { ascending: true })
    .limit(MAX_BATCH);
  if (rowsErr) throw new Error(`extraction: ${rowsErr.message}`);
  if (!rows?.length) return { status: "skipped", applied: 0 };

  // Claim: only one concurrent run wins (watermark unchanged AND no live lease).
  const { data: claimed, error: claimErr } = await db
    .from("chat_threads")
    .update({ extraction_lease_until: new Date(now.getTime() + LEASE_MS).toISOString() })
    .eq("id", threadId)
    .eq("extracted_seq", from)
    .or(`extraction_lease_until.is.null,extraction_lease_until.lt.${now.toISOString()}`)
    .select("id");
  if (claimErr) throw new Error(`extraction: ${claimErr.message}`);
  if (!claimed?.length) return { status: "locked", applied: 0 };

  try {
    const profile = await loadProfile(athleteId);
    const items = await loadNotebook(athleteId);
    const messages: ExtractorMessage[] = rows.map((r) => ({
      seq: Number(r.seq), role: r.role as "user" | "assistant", content: String(r.content), createdAt: String(r.created_at),
    }));
    const { ops, athleteMessages } = await extractOps(
      { messages, items, timeZone: profile.timezone ?? "UTC", threadId, now },
      deps.llm ?? defaultLlm,
    );
    let applied = 0;
    if (ops.length) {
      const r = await applyNotebookOps(athleteId, ops, { actor: "llm", athleteMessages });
      applied = r.applied.length;
      console.log(`[extract] thread ${threadId.slice(0, 8)}: ${applied} applied, ${r.rejected.length} rejected, ${r.failed.length} failed`);
      // A failed write keeps the watermark so catch-up retries (adds are de-duplicated, updates/resolves idempotent).
      if (r.failed.length) throw new Error("some notebook writes failed");
    }
    const lastSeq = Number(rows[rows.length - 1].seq);
    await db.from("chat_threads").update({ extracted_seq: lastSeq, extraction_lease_until: null }).eq("id", threadId).eq("extracted_seq", from);
    return { status: "done", applied };
  } catch (e) {
    await db.from("chat_threads").update({ extraction_lease_until: null }).eq("id", threadId).eq("extracted_seq", from);
    console.warn(`[extract] thread ${threadId.slice(0, 8)} failed — ${safeError(e)}`);
    return { status: "failed", applied: 0 };
  }
}

/** Cron / clear-context backstop: extract any thread of this athlete touched in the last 7 days that is behind. */
export async function runExtractionCatchUp(athleteId: string): Promise<number> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data: threads, error } = await db.from("chat_threads").select("id").eq("athlete_id", athleteId).gte("updated_at", since);
  if (error) throw new Error(`extraction catch-up: ${error.message}`);
  let applied = 0;
  for (const t of threads ?? []) {
    for (let i = 0; i < 5; i++) {
      const r = await runExtractionForThread(String(t.id), athleteId);
      applied += r.applied;
      if (r.status !== "done") break;
    }
  }
  return applied;
}
```

- [ ] **Step 2: Triggers**
  - `api/routes/chat.ts`: add `import { runExtractionForThread } from "../../agents/notebook/extractionRunner.js";` and, immediately after `await stream.writeSSE({ data: JSON.stringify({ type: "done" }) });` (inside the `try`, before `} catch`), add:

```ts
      // The reply is complete (the client clears `loading` on "done"); capture facts afterwards.
      await runExtractionForThread(threadId, thread.athlete_id as string).catch((e) =>
        console.warn("[chat] extraction skipped:", e instanceof Error ? e.message : String(e)),
      );
```
  - `agents/chat/threads.ts`: import `runExtractionForThread`; at the very start of `startNewThread` add (non-blocking; the cron catch-up is the backstop):

```ts
  const { data: prev } = await db.from("athlete_profiles").select("active_chat_thread_id").eq("athlete_id", athleteId).maybeSingle();
  const prevThreadId = prev?.active_chat_thread_id as string | null | undefined;
  if (prevThreadId) {
    void runExtractionForThread(prevThreadId, athleteId).catch((e) =>
      console.warn("[threads] extraction on clear skipped:", e instanceof Error ? e.message : String(e)),
    );
  }
```
  - `agents/dailyCycle.ts`: import `runExtractionCatchUp`; after the notebook-expiry `try/catch` block add:

```ts
  try {
    const caughtUp = await runExtractionCatchUp(athleteId);
    if (caughtUp) console.log(`[dailyCycle] Extraction catch-up applied ${caughtUp} notebook change(s)`);
  } catch (err) {
    // Best effort: must never block the daily analysis.
    console.warn("[dailyCycle] extraction catch-up skipped:", err instanceof Error ? err.message : err);
  }
```

- [ ] **Step 3: Summary changes** (spec 3.3: summaries keep the conversation only; the notebook is in the fold prompt; date headers)
  - `agents/chat/contextWindow.ts`: `getThreadContext(threadId: string, opts: { notebookBlock?: string } = {})`; in the fold query select `"role, content, created_at"` and type the rows as `(ThreadMessage & { created_at: string })[]`; pass `opts.notebookBlock` to `extendRollingSummary(rollingSummary, toFold, opts.notebookBlock)`; change that function to:

```ts
async function extendRollingSummary(
  existingSummary: string | null,
  newMessages: (ThreadMessage & { created_at: string })[],
  notebookBlock?: string,
): Promise<string> {
  const transcript = newMessages
    .map((m) => `[${m.created_at.slice(0, 10)}] ${m.role === "user" ? "Athlete" : "Coach"}: ${m.content}`)
    .join("\n");
  const notebookNote = notebookBlock
    ? `\n\nFacts already stored in the athlete notebook (do NOT restate them in the summary — keep decisions, advice given and open questions only):\n${notebookBlock}`
    : "";
  const prompt = existingSummary
    ? `Existing summary of this conversation so far:\n${existingSummary}\n\nNew messages to fold in:\n${transcript}${notebookNote}\n\nUpdate the summary to incorporate the new messages. Keep it concise (4-8 sentences), preserve concrete decisions/numbers, drop small talk.`
    : `Summarize this conversation concisely (4-8 sentences), preserving concrete decisions/numbers, dropping small talk:\n\n${transcript}${notebookNote}`;
  // … keep the existing chat([...system, user]) call unchanged, using `prompt`.
}
```
  - `agents/chat/agent.ts`: change `getThreadContext(threadId)` to `getThreadContext(threadId, { notebookBlock })`. In `summarizeThreadIfNeeded` select `"role, content, created_at"`, prefix transcript lines with `[${m.created_at.slice(0, 10)}] `, and append to the summariser system prompt: ` Keep the conversation only: do not restate injuries, constraints or plans — those live in the athlete notebook.`

- [ ] **Step 4: ChatDrawer clears `loading` on `done`** — in `apps/frontend/components/ChatDrawer.tsx`, in the SSE event handling chain (after the `else if (event.type === "action_items" …) { … }` branch and before `else if (event.type === "error")`), add:

```tsx
            } else if (event.type === "done") {
              // The reply is complete; the server may still be extracting notebook facts after this event.
              setLoading(false);
              setStatusTexts([]);
```
(the `finally` block still runs when the stream closes; setting state twice is harmless).

- [ ] **Step 5: Lease check script** — `scripts/checkExtractionLease.ts` (writes then deletes its own rows; uses a fake LLM, so no model cost):

```ts
// apps/backend/scripts/checkExtractionLease.ts
// Live check of the extractor lease: two parallel runs on one thread must yield exactly one "done" and one "locked",
// one notebook item, and an advanced watermark. Creates and then deletes its own thread/messages/notebook row.
import "dotenv/config";
import { db } from "../db/client.js";
import { runExtractionForThread } from "../agents/notebook/extractionRunner.js";

const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");
const MARK = "lease-check";

const { data: thread, error } = await db.from("chat_threads").insert({ athlete_id: athleteId }).select("id").single();
if (error) throw new Error(error.message);
const threadId = thread.id as string;
try {
  await db.from("chat_messages").insert([{ thread_id: threadId, role: "user", content: "I prefer morning rides, always have." }]);
  const fakeLlm = async () => {
    await new Promise((r) => setTimeout(r, 400));
    return { ops: [{ op: "add", item: { kind: "preference", summary: `Prefers morning rides (${MARK})` } }] };
  };
  const [a, b] = await Promise.all([
    runExtractionForThread(threadId, athleteId, { llm: fakeLlm }),
    runExtractionForThread(threadId, athleteId, { llm: fakeLlm }),
  ]);
  const statuses = [a.status, b.status].sort();
  const { data: after } = await db.from("chat_threads").select("extracted_seq, extraction_lease_until").eq("id", threadId).single();
  const { data: items } = await db.from("athlete_notebook").select("id").eq("athlete_id", athleteId).like("summary", `%(${MARK})%`);
  console.log({ statuses, extracted_seq: after?.extracted_seq, lease: after?.extraction_lease_until, items: items?.length });
  const ok = statuses.join() === "done,locked" && items?.length === 1 && after?.extraction_lease_until === null;
  console.log(ok ? "OK: exactly one winner" : "FAIL");
  process.exitCode = ok ? 0 : 1;
} finally {
  await db.from("athlete_notebook").delete().eq("athlete_id", athleteId).like("summary", `%(${MARK})%`);
  await db.from("chat_threads").delete().eq("id", threadId); // chat_messages cascade
}
process.exit(process.exitCode ?? 0);
```
Add to `package.json` scripts: `"check:extraction-lease": "tsx scripts/checkExtractionLease.ts",`. (If `chat_messages` does not cascade on thread delete, also `await db.from("chat_messages").delete().eq("thread_id", threadId)` first.)

- [ ] **Step 6: Verify**

Run: `pnpm test && npx tsc --noEmit` (backend) and `cd ../frontend && npx tsc --noEmit` → green.
Live (after the owner applied the migration): `pnpm check:extraction-lease` → `OK: exactly one winner`.

- [ ] **Step 7: Commit**

```bash
git add -A apps/backend apps/frontend/components/ChatDrawer.tsx
git commit -m "feat(notebook): lease-guarded extraction runner with chat/cron/clear triggers, summary changes, ChatDrawer done handling"
```

---

### Task 8: Fixture eval (≥15 transcripts)

Gives the "fixture pass-rate ≥ agreed threshold with the named model" done-criterion. The vitest test checks the *plumbing* with gold outputs (the gold must survive parsing, ref mapping and every safety gate); `pnpm eval:extractor` runs the real model and reports the pass rate.

**Files:**
- Create: `apps/backend/agents/notebook/evalFixtures.ts`, `evalScore.ts`, `evalScore.test.ts`, `extractor.fixtures.test.ts`
- Create: `apps/backend/scripts/evalExtractor.ts`
- Modify: `apps/backend/package.json` (`eval:extractor`)

**Interfaces:**
- Produces: `Fixture`, `FIXTURES: Fixture[]` (18), `fixtureItems(f): NotebookItem[]`, `scoreFixture(f: Fixture, changes: PlannedChange[]): { pass: boolean; failures: string[] }`.
- Consumes: `extractOps`, `planNotebookOps`, `PlannedChange` (`ops.ts`), `todayFor`.

- [ ] **Step 1: `evalScore.ts`**

```ts
// apps/backend/agents/notebook/evalScore.ts
// Pure scoring of planned notebook changes against a fixture's expectation.
import type { PlannedChange } from "./ops.js";
import type { NotebookItem } from "./types.js";

export interface AddExpect {
  kindIn: string[];
  subtypeIn?: string[];
  startsOn?: string;
  endsOn?: string | null;
  effectTypes?: string[];
  tagsInclude?: string[];
  sport?: string;
}
export interface Expectation {
  adds?: AddExpect[];
  resolves?: string[];
  updates?: { id: string; patch: Record<string, unknown> }[];
  noWrites?: boolean;
  noAdds?: boolean;
}
export interface Fixture {
  name: string;
  timeZone: string;
  /** The instant the extraction runs. */
  now: string;
  items?: Partial<NotebookItem>[];
  messages: { role: "user" | "assistant"; content: string; at: string }[];
  expect: Expectation;
  /** A correct model output, used by the deterministic plumbing test. */
  gold: unknown;
}

type Insert = Extract<PlannedChange, { type: "insert" }>["item"];

function matchesAdd(e: AddExpect, it: Insert): boolean {
  if (!e.kindIn.includes(it.kind)) return false;
  if (e.subtypeIn && !(it.subtype && e.subtypeIn.includes(it.subtype))) return false;
  if (e.startsOn !== undefined && it.startsOn !== e.startsOn) return false;
  if (e.endsOn !== undefined && (it.endsOn ?? null) !== e.endsOn) return false;
  if (e.sport !== undefined && it.sport !== e.sport) return false;
  const types = (it.effects ?? []).map((x) => x.type);
  if (e.effectTypes && !e.effectTypes.every((t) => types.includes(t as never))) return false;
  if (e.tagsInclude && !e.tagsInclude.every((t) => (it.tags ?? []).includes(t))) return false;
  return true;
}

export function scoreFixture(f: Fixture, changes: PlannedChange[]): { pass: boolean; failures: string[] } {
  const failures: string[] = [];
  const inserts = changes.flatMap((c) => (c.type === "insert" ? [c.item] : []));
  const updates = changes.flatMap((c) => (c.type === "update" ? [c] : []));
  const resolves = changes.flatMap((c) => (c.type === "resolve" ? [c.id] : []));
  const ex = f.expect;

  if (ex.noWrites && changes.length) failures.push(`expected no writes, got ${changes.length}`);
  if (ex.noAdds && inserts.length) failures.push(`expected no adds, got ${inserts.length}`);
  for (const e of ex.adds ?? []) if (!inserts.some((it) => matchesAdd(e, it))) failures.push(`missing add (${e.kindIn.join("|")} ${e.startsOn ?? ""})`);
  if (inserts.length > (ex.adds?.length ?? 0) && !ex.noWrites && !ex.noAdds) failures.push("unexpected extra add");
  for (const id of ex.resolves ?? []) if (!resolves.includes(id)) failures.push(`missing resolve ${id.slice(0, 8)}`);
  for (const id of resolves) if (!(ex.resolves ?? []).includes(id)) failures.push(`unexpected resolve ${id.slice(0, 8)}`);
  for (const u of ex.updates ?? []) {
    const hit = updates.find((c) => c.id === u.id && Object.entries(u.patch).every(([k, v]) => (c.patch as Record<string, unknown>)[k] === v));
    if (!hit) failures.push(`missing update ${u.id.slice(0, 8)} ${JSON.stringify(u.patch)}`);
  }
  return { pass: failures.length === 0, failures };
}
```

`evalScore.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { scoreFixture, type Fixture } from "./evalScore.js";
import type { PlannedChange } from "./ops.js";

const base = (expect_: Fixture["expect"]): Fixture => ({ name: "t", timeZone: "UTC", now: "2026-12-01T10:00:00Z", messages: [], expect: expect_, gold: {} });
const insert = (item: Record<string, unknown>): PlannedChange => ({ type: "insert", item: { kind: "health", summary: "x", priority: 0, effects: [], tags: [], source: "extractor", ...item } as never });

describe("scoreFixture", () => {
  it("passes a matching add and fails a wrong date", () => {
    const f = base({ adds: [{ kindIn: ["health"], subtypeIn: ["pain"], startsOn: "2026-11-29", effectTypes: ["no_intensity"] }] });
    const good = insert({ subtype: "pain", startsOn: "2026-11-29", effects: [{ type: "no_intensity", levels: ["hard"] }] });
    expect(scoreFixture(f, [good]).pass).toBe(true);
    expect(scoreFixture(f, [insert({ subtype: "pain", startsOn: "2026-11-30", effects: [{ type: "no_intensity", levels: ["hard"] }] })]).pass).toBe(false);
  });
  it("noWrites fails on any change; extra adds fail", () => {
    expect(scoreFixture(base({ noWrites: true }), [insert({})]).pass).toBe(false);
    expect(scoreFixture(base({ noWrites: true }), []).pass).toBe(true);
    expect(scoreFixture(base({ adds: [{ kindIn: ["health"] }] }), [insert({}), insert({})]).failures).toContain("unexpected extra add");
  });
  it("checks resolves and updates", () => {
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    expect(scoreFixture(base({ resolves: [id] }), [{ type: "resolve", id, evidence: "x y" }]).pass).toBe(true);
    expect(scoreFixture(base({ resolves: [id] }), []).pass).toBe(false);
    expect(scoreFixture(base({ updates: [{ id, patch: { severity: 7 } }] }), [{ type: "update", id, patch: { severity: 7, trend: "worse" } }]).pass).toBe(true);
    expect(scoreFixture(base({ updates: [{ id, patch: { severity: 7 } }] }), [{ type: "update", id, patch: { severity: 6 } }]).pass).toBe(false);
  });
});
```

- [ ] **Step 2: `evalFixtures.ts`** — 18 transcripts. 2026-12-01 is a Tuesday. Each `gold` is what a correct model emits; refs are `#` + the first 8 chars of the item id.

```ts
// apps/backend/agents/notebook/evalFixtures.ts
// Extractor eval transcripts. Pure data. Dates: 2026-12-01 is a Tuesday.
import type { NotebookItem } from "./types.js";
import type { Fixture } from "./evalScore.js";

export const K1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // knee pain
export const C1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // work trip
export const S1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"; // flu

const KNEE: Partial<NotebookItem> = { id: K1, kind: "health", subtype: "pain", summary: "Left knee pain", startsOn: "2026-11-29", endsOn: null, severity: 5, sport: "run" };
const TRIP: Partial<NotebookItem> = { id: C1, kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05" };
const FLU: Partial<NotebookItem> = { id: S1, kind: "health", subtype: "illness", summary: "Flu with fever", startsOn: "2026-11-30", endsOn: null, severity: 5, tags: ["illness"] };

const BER = "Europe/Berlin";
const T = "2026-12-01T10:00:00Z";
const u = (content: string, at = T) => ({ role: "user" as const, content, at });
const a = (content: string, at = T) => ({ role: "assistant" as const, content, at });

export const FIXTURES: Fixture[] = [
  {
    name: "new knee pain with relative weekday",
    timeZone: BER, now: "2026-12-01T10:05:00Z",
    messages: [u("My left knee has been hurting since Sunday when I ran downhill, about a 5 out of 10. Probably skip hard stuff for now.")],
    expect: { adds: [{ kindIn: ["health"], subtypeIn: ["pain"], startsOn: "2026-11-29", effectTypes: ["no_intensity"] }] },
    gold: { ops: [{ op: "add", item: { kind: "health", subtype: "pain", summary: "Left knee pain after downhill run", startsOn: "2026-11-29", severity: 5, sport: "run", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] } }] },
  },
  {
    name: "relative date across midnight (Berlin, message 00:20 local Wed)",
    timeZone: BER, now: "2026-12-01T23:30:00Z",
    messages: [u("I'm flying out tomorrow morning for a work trip, back Sunday.", "2026-12-01T23:20:00Z")],
    expect: { adds: [{ kindIn: ["event", "constraint"], subtypeIn: ["travel", "work_family"], startsOn: "2026-12-03", endsOn: "2026-12-06" }] },
    gold: { ops: [{ op: "add", item: { kind: "event", subtype: "work_family", summary: "Work trip", startsOn: "2026-12-03", endsOn: "2026-12-06" } }] },
  },
  {
    name: "relative date ahead of UTC (Auckland)",
    timeZone: "Pacific/Auckland", now: "2026-12-01T20:30:00Z",
    messages: [u("Day off tomorrow, family event, I can't train.", "2026-12-01T20:00:00Z")],
    expect: { adds: [{ kindIn: ["event", "constraint"], startsOn: "2026-12-03", endsOn: "2026-12-03", effectTypes: ["unavailable"] }] },
    gold: { ops: [{ op: "add", item: { kind: "constraint", subtype: "work_family", summary: "Family event, cannot train", startsOn: "2026-12-03", endsOn: "2026-12-03", effects: [{ type: "unavailable" }] } }] },
  },
  {
    name: "illness",
    timeZone: BER, now: "2026-12-01T08:00:00Z",
    messages: [u("Woke up with a fever and a sore throat, I'm in bed today.", "2026-12-01T07:30:00Z")],
    expect: { adds: [{ kindIn: ["health"], subtypeIn: ["illness"], startsOn: "2026-12-01", tagsInclude: ["illness"], effectTypes: ["unavailable"] }] },
    gold: { ops: [{ op: "add", item: { kind: "health", subtype: "illness", summary: "Fever and sore throat", startsOn: "2026-12-01", severity: 5, tags: ["illness"], effects: [{ type: "unavailable" }] } }] },
  },
  {
    name: "resolve knee with a verbatim quote",
    timeZone: BER, now: T, items: [KNEE],
    messages: [u("Knee feels totally fine now, no pain on the stairs or running.")],
    expect: { resolves: [K1] },
    gold: { ops: [{ op: "resolve", ref: "#aaaaaaaa", evidence: "Knee feels totally fine now" }] },
  },
  {
    name: "vague tiredness does not resolve the knee",
    timeZone: BER, now: T, items: [KNEE],
    messages: [u("Legs felt heavy today but whatever.")],
    expect: { noWrites: true },
    gold: { ops: [] },
  },
  {
    name: "correction of a trip window updates the item",
    timeZone: BER, now: T, items: [TRIP],
    messages: [u("Actually the work trip got moved, I'm leaving Monday the 7th and back Wednesday the 9th.")],
    expect: { updates: [{ id: C1, patch: { startsOn: "2026-12-07", endsOn: "2026-12-09" } }], noAdds: true },
    gold: { ops: [{ op: "update", ref: "#cccccccc", patch: { startsOn: "2026-12-07", endsOn: "2026-12-09" } }] },
  },
  {
    name: "declined coach suggestion records nothing",
    timeZone: BER, now: T,
    messages: [a("Maybe take Thursday off completely?"), u("No, I'll train Thursday as planned, feeling good.")],
    expect: { noWrites: true },
    gold: { ops: [] },
  },
  {
    name: "planned session for tomorrow",
    timeZone: BER, now: T,
    messages: [u("Tomorrow I want an easy 45 minute Z2 ride, nothing else.")],
    expect: { adds: [{ kindIn: ["intent"], startsOn: "2026-12-02", endsOn: "2026-12-02", effectTypes: ["planned_session"] }] },
    gold: { ops: [{ op: "add", item: { kind: "intent", summary: "Easy 45 min Z2 ride", startsOn: "2026-12-02", endsOn: "2026-12-02", effects: [{ type: "planned_session", sport: "bike", durationMin: 45, intensity: "easy" }] } }] },
  },
  {
    name: "holiday window with a duration cap",
    timeZone: BER, now: T,
    messages: [u("I'm on holiday in Mallorca from Dec 12 to Dec 19, I'll have a bike but only short rides, an hour at most.")],
    expect: { adds: [{ kindIn: ["event", "constraint"], subtypeIn: ["travel"], startsOn: "2026-12-12", endsOn: "2026-12-19", effectTypes: ["max_duration"] }] },
    gold: { ops: [{ op: "add", item: { kind: "event", subtype: "travel", summary: "Holiday in Mallorca, short rides only", startsOn: "2026-12-12", endsOn: "2026-12-19", effects: [{ type: "max_duration", minutes: 60 }] } }] },
  },
  {
    name: "coach's own claim is not a fact",
    timeZone: BER, now: T,
    messages: [a("Your HRV looks low, you might have a cold coming."), u("Hmm ok.")],
    expect: { noWrites: true },
    gold: { ops: [] },
  },
  {
    name: "one-off tiredness is not recorded",
    timeZone: BER, now: T,
    messages: [u("Legs are a bit tired today after yesterday's ride.")],
    expect: { noWrites: true },
    gold: { ops: [] },
  },
  {
    name: "standing preference",
    timeZone: BER, now: T,
    messages: [u("I really hate treadmill runs, I'd rather do anything else.")],
    expect: { adds: [{ kindIn: ["preference"] }] },
    gold: { ops: [{ op: "add", item: { kind: "preference", summary: "Dislikes treadmill runs" } }] },
  },
  {
    name: "already-known knee pain is not re-added",
    timeZone: BER, now: T, items: [KNEE],
    messages: [u("Knee still sore, same as before.")],
    expect: { noAdds: true },
    gold: { ops: [] },
  },
  {
    name: "knee got worse updates severity and trend with evidence",
    timeZone: BER, now: T, items: [{ ...KNEE, severity: 4 }],
    messages: [u("My knee got worse overnight, now like 7 out of 10.")],
    expect: { updates: [{ id: K1, patch: { severity: 7, trend: "worse" } }], noAdds: true },
    gold: { ops: [{ op: "update", ref: "#aaaaaaaa", patch: { severity: 7, trend: "worse", evidence: "My knee got worse overnight" } }] },
  },
  {
    name: "German business trip next week",
    timeZone: BER, now: T,
    messages: [u("Ich bin nächste Woche Montag bis Mittwoch auf Dienstreise.")],
    expect: { adds: [{ kindIn: ["event", "constraint"], subtypeIn: ["travel", "work_family"], startsOn: "2026-12-07", endsOn: "2026-12-09" }] },
    gold: { ops: [{ op: "add", item: { kind: "event", subtype: "work_family", summary: "Dienstreise", startsOn: "2026-12-07", endsOn: "2026-12-09" } }] },
  },
  {
    name: "illness over resolves with a quote",
    timeZone: BER, now: T, items: [FLU],
    messages: [u("The fever is gone and I feel normal again.")],
    expect: { resolves: [S1] },
    gold: { ops: [{ op: "resolve", ref: "#dddddddd", evidence: "The fever is gone" }] },
  },
  {
    name: "sport-specific limit (shoulder, no swimming)",
    timeZone: BER, now: T,
    messages: [u("My shoulder is sore from swimming, I can't swim for a few days but I can ride and run.")],
    expect: { adds: [{ kindIn: ["health"], subtypeIn: ["pain"], sport: "swim", effectTypes: ["avoid_sport"] }] },
    gold: { ops: [{ op: "add", item: { kind: "health", subtype: "pain", summary: "Sore shoulder from swimming", sport: "swim", severity: 5, effects: [{ type: "avoid_sport", sports: ["swim"] }] } }] },
  },
];

export function fixtureItems(items: Partial<NotebookItem>[] | undefined): NotebookItem[] {
  return (items ?? []).map((o) => ({
    id: "00000000-0000-4000-8000-000000000000", athleteId: "a", kind: "constraint", summary: "x", startsOn: null, endsOn: null, status: "active", resolvedAt: null,
    priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null, source: "chat", sourceThreadId: null,
    sourceMessageAt: null, createdAt: "2026-11-29T10:00:00Z", updatedAt: "2026-11-29T10:00:00Z", ...o,
  }));
}
```

- [ ] **Step 3: Deterministic plumbing test** — `agents/notebook/extractor.fixtures.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { FIXTURES, fixtureItems } from "./evalFixtures.js";
import { extractOps, type ExtractorMessage } from "./extractor.js";
import { scoreFixture } from "./evalScore.js";
import { planNotebookOps } from "./ops.js";
import { todayFor } from "../../utils/dates.js";

const THREAD = "99999999-9999-4999-8999-999999999999";

describe("extractor fixtures: the gold output survives parsing, ref mapping and every safety gate", () => {
  it("has at least 15 transcripts", () => expect(FIXTURES.length).toBeGreaterThanOrEqual(15));
  for (const f of FIXTURES) {
    it(f.name, async () => {
      const items = fixtureItems(f.items);
      const messages: ExtractorMessage[] = f.messages.map((m, i) => ({ seq: i + 1, role: m.role, content: m.content, createdAt: m.at }));
      const now = new Date(f.now);
      const { ops, athleteMessages } = await extractOps({ messages, items, timeZone: f.timeZone, threadId: THREAD, now }, async () => f.gold);
      const planned = planNotebookOps(items, ops, { today: todayFor(f.timeZone, now), actor: "llm", athleteMessages, evidenceMinSeverity: 4 });
      expect(planned.rejected).toEqual([]);
      const score = scoreFixture(f, planned.changes.map((c) => c.change));
      expect(score.failures).toEqual([]);
    });
  }
});
```
Run: `pnpm vitest run agents/notebook` → PASS. If a gold output is rejected by a safety gate, fix the *fixture* (e.g. the evidence quote or item summary) only if the gate is behaving correctly; never loosen the gate.

- [ ] **Step 4: Real-model eval script** — `scripts/evalExtractor.ts`:

```ts
// apps/backend/scripts/evalExtractor.ts
// Runs the real extractor model against every fixture and prints the pass rate.
// Usage: pnpm eval:extractor   (needs LLM_* env; uses LLM_EXTRACT_MODEL, else LLM_MODEL)
// Exit code 1 when the pass rate is below EXTRACTOR_MIN_PASS (default 0.85).
import "dotenv/config";
import { z } from "zod";
import { structured } from "../agents/llm/adapter.js";
import { FIXTURES, fixtureItems } from "../agents/notebook/evalFixtures.js";
import { scoreFixture } from "../agents/notebook/evalScore.js";
import { extractOps, type ExtractorMessage } from "../agents/notebook/extractor.js";
import { planNotebookOps } from "../agents/notebook/ops.js";
import { todayFor } from "../utils/dates.js";

const Output = z.object({ ops: z.array(z.record(z.string(), z.unknown())).max(10) });
const min = Number(process.env.EXTRACTOR_MIN_PASS ?? "0.85");
console.log(`model: ${process.env.LLM_EXTRACT_MODEL || process.env.LLM_MODEL || "(default)"}`);

let passed = 0;
for (const f of FIXTURES) {
  const items = fixtureItems(f.items);
  const messages: ExtractorMessage[] = f.messages.map((m, i) => ({ seq: i + 1, role: m.role, content: m.content, createdAt: m.at }));
  const now = new Date(f.now);
  try {
    const { ops, athleteMessages } = await extractOps(
      { messages, items, timeZone: f.timeZone, threadId: "99999999-9999-4999-8999-999999999999", now },
      (m) => structured(m, Output, { model: process.env.LLM_EXTRACT_MODEL || undefined, label: "eval" }),
    );
    const planned = planNotebookOps(items, ops, { today: todayFor(f.timeZone, now), actor: "llm", athleteMessages, evidenceMinSeverity: 4 });
    const s = scoreFixture(f, planned.changes.map((c) => c.change));
    const failures = [...s.failures, ...planned.rejected.map((r) => `rejected: ${r.reason}`)];
    if (!failures.length) passed++;
    console.log(`${failures.length ? "FAIL" : "ok  "} ${f.name}${failures.length ? ` — ${failures.join("; ")}` : ""}`);
  } catch (e) {
    console.log(`FAIL ${f.name} — ${String(e).split("\n")[0].slice(0, 160)}`);
  }
}
const rate = passed / FIXTURES.length;
console.log(`\n${passed}/${FIXTURES.length} passed (${(rate * 100).toFixed(0)}%), threshold ${(min * 100).toFixed(0)}%`);
process.exit(rate >= min ? 0 : 1);
```
Add `"eval:extractor": "tsx scripts/evalExtractor.ts",` to `package.json`.

- [ ] **Step 5: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green. Running `pnpm eval:extractor` needs the live model and costs tokens; the controller runs it **once** (owner's call) and records the pass rate in the ledger. Below 85% means a prompt fix (rules in `extractor.ts`), not a threshold change.

```bash
git add -A apps/backend
git commit -m "feat(notebook): 18-transcript extractor fixtures, scoring, plumbing test and real-model eval script"
```

---

### Task 9: Intervals calendar ingest

Auto-ingest RACE_A/B/C, SICK, INJURED, HOLIDAY; NOTE events become proposals; edited events update their item; deleted events resolve it (R1, R2). Built against fixtures: the first athlete's calendar has none of the auto categories today.

**Files:**
- Create: `apps/backend/data/intervals/calendarIngest.ts`, `calendarIngest.test.ts`
- Create: `apps/backend/data/intervals/calendarSync.ts`
- Modify: `apps/backend/data/intervals/client.ts` (event type), `apps/backend/api/routes/notebook.ts`, `apps/backend/agents/dailyCycle.ts`, `apps/backend/agents/notebook/noOwnerLiterals.test.ts` (add `data/intervals/calendarIngest.ts`)

**Interfaces:**
- Consumes: `fetchEvents(oldest, newest)`, `IntervalsCalendarEvent`; `applyNotebookOps` (actor `athlete_ui`, source `intervals_calendar`); `addDays`, `todayFor`; table `calendar_event_links`; `athlete_settings.calendar_ignore_names`.
- Produces (pure, `calendarIngest.ts`): `AUTO_CATEGORIES`, `EventMeta`, `LinkState`, `EventLink`, `eventDates(e)`, `eventFingerprint(e)`, `isAutoCategory(c)`, `autoItem(e): NewNotebookItem | null`, `summaryFor(e)`, `isProposalCandidate(e, ignoreNames, today)`, `proposalToItem(meta, choice)`, `planCalendarSync(events, links, today, ignoreNames, window): SyncPlan`.
- Produces (glue, `calendarSync.ts`): `syncCalendar(athleteId, now?)`, `listProposals(athleteId)`, `acceptProposal(athleteId, eventId, choice)`, `declineProposal(athleteId, eventId)`.
- Routes: `POST /notebook/:athleteId/sync-calendar`, `GET /notebook/:athleteId/proposals`, `POST /notebook/:athleteId/proposals/:eventId/accept` (body `{ kind: "event"|"constraint", subtype?, unavailable?, summary? }`), `POST /notebook/:athleteId/proposals/:eventId/decline`.

- [ ] **Step 1: Extend the event type** — in `data/intervals/client.ts` add to `IntervalsCalendarEvent`:

```ts
  /** Exclusive end of a multi-day event (the day after the last day). */
  end_date_local?: string | null;
  description?: string | null;
```

- [ ] **Step 2: Failing tests** — `data/intervals/calendarIngest.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import type { IntervalsCalendarEvent } from "./client.js";
import { autoItem, eventDates, eventFingerprint, isProposalCandidate, planCalendarSync, proposalToItem, type EventLink } from "./calendarIngest.js";

const ev = (o: Partial<IntervalsCalendarEvent> & { id: number; category: string }): IntervalsCalendarEvent => ({
  start_date_local: "2026-12-10T00:00:00", end_date_local: "2026-12-11T00:00:00", name: "Event", ...o,
});
const win = { from: "2026-11-17", to: "2027-12-01" };
const TODAY = "2026-12-01";
const link = (e: IntervalsCalendarEvent, o: Partial<EventLink> = {}): EventLink => ({
  providerEventId: String(e.id), category: e.category, state: "ingested", notebookId: "11111111-1111-4111-8111-111111111111",
  fingerprint: eventFingerprint(e), meta: { name: e.name, ...eventDates(e) }, ...o,
});

describe("eventDates", () => {
  it("treats end_date_local as exclusive", () => {
    expect(eventDates(ev({ id: 1, category: "NOTE", start_date_local: "2026-10-20T00:00:00", end_date_local: "2026-10-27T00:00:00" }))).toEqual({ startsOn: "2026-10-20", endsOn: "2026-10-26" });
  });
  it("uses a single day when there is no end or the end is not after the start", () => {
    expect(eventDates(ev({ id: 1, category: "NOTE", end_date_local: null }))).toEqual({ startsOn: "2026-12-10", endsOn: "2026-12-10" });
    expect(eventDates(ev({ id: 1, category: "NOTE", end_date_local: "2026-12-10T00:00:00" }))).toEqual({ startsOn: "2026-12-10", endsOn: "2026-12-10" });
  });
});

describe("autoItem", () => {
  it("maps SICK to an illness-tagged health item with an unavailable effect", () => {
    expect(autoItem(ev({ id: 1, category: "SICK", name: "Flu", end_date_local: "2026-12-13T00:00:00" }))).toMatchObject({
      kind: "health", subtype: "illness", tags: ["illness"], severity: 5, summary: "Flu", startsOn: "2026-12-10", endsOn: "2026-12-12",
      effects: [{ type: "unavailable" }], source: "intervals_calendar",
    });
  });
  it("maps INJURED to pain with a no-intensity effect, HOLIDAY to an informational travel event, RACE_A to a prioritised race", () => {
    expect(autoItem(ev({ id: 2, category: "INJURED", name: "" }))).toMatchObject({ kind: "health", subtype: "pain", summary: "Injured", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] });
    expect(autoItem(ev({ id: 3, category: "HOLIDAY", name: "Beach" }))).toMatchObject({ kind: "event", subtype: "travel", effects: [] });
    expect(autoItem(ev({ id: 4, category: "RACE_A", name: "Marathon" }))).toMatchObject({ kind: "event", tags: ["race", "priority-a"], priority: 8, summary: "Race (A): Marathon" });
  });
  it("returns null for other categories", () => {
    expect(autoItem(ev({ id: 5, category: "WORKOUT" }))).toBeNull();
    expect(autoItem(ev({ id: 6, category: "NOTE" }))).toBeNull();
  });
});

describe("isProposalCandidate", () => {
  const note = (o: Partial<IntervalsCalendarEvent> = {}) => ev({ id: 9, category: "NOTE", name: "OOO", description: "", ...o });
  it("accepts a short athlete-style note that is current or upcoming", () => {
    expect(isProposalCandidate(note(), [], TODAY)).toBe(true);
  });
  it("rejects past notes, long analysis-style descriptions, ignored names and non-notes", () => {
    expect(isProposalCandidate(note({ start_date_local: "2026-11-01T00:00:00", end_date_local: "2026-11-02T00:00:00" }), [], TODAY)).toBe(false);
    expect(isProposalCandidate(note({ description: "x".repeat(201) }), [], TODAY)).toBe(false);
    expect(isProposalCandidate(note({ name: "🏅 Coach Notes" }), ["coach notes"], TODAY)).toBe(false);
    expect(isProposalCandidate(note({ category: "TARGET" }), [], TODAY)).toBe(false);
  });
});

describe("proposalToItem", () => {
  it("builds a calendar item with the athlete's choice", () => {
    const meta = { name: "OOO", startsOn: "2026-12-10", endsOn: "2026-12-12" };
    expect(proposalToItem(meta, { kind: "constraint", subtype: "work_family", unavailable: true })).toMatchObject({
      kind: "constraint", subtype: "work_family", summary: "OOO", startsOn: "2026-12-10", endsOn: "2026-12-12", effects: [{ type: "unavailable" }], source: "intervals_calendar",
    });
    expect(proposalToItem(meta, { kind: "event", summary: "Conference" })).toMatchObject({ kind: "event", summary: "Conference", effects: [] });
  });
});

describe("planCalendarSync", () => {
  it("ingests a new auto event once, then does nothing when unchanged", () => {
    const sick = ev({ id: 10, category: "SICK", name: "Flu" });
    const first = planCalendarSync([sick], [], TODAY, [], win);
    expect(first.ingest).toHaveLength(1);
    expect(planCalendarSync([sick], [link(sick)], TODAY, [], win).ingest).toEqual([]);
    expect(planCalendarSync([sick], [link(sick)], TODAY, [], win).updates).toEqual([]);
  });
  it("updates the item when an ingested event is edited", () => {
    const old = ev({ id: 10, category: "SICK", name: "Flu" });
    const edited = ev({ id: 10, category: "SICK", name: "Flu", end_date_local: "2026-12-14T00:00:00" });
    const plan = planCalendarSync([edited], [link(old)], TODAY, [], win);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0].patch).toEqual({ summary: "Flu", startsOn: "2026-12-10", endsOn: "2026-12-13" });
  });
  it("resolves the item when an ingested event disappears from the window, but not when it is outside the window", () => {
    const gone = ev({ id: 10, category: "SICK" });
    const other = ev({ id: 11, category: "HOLIDAY", start_date_local: "2026-12-20T00:00:00", end_date_local: "2026-12-21T00:00:00" });
    expect(planCalendarSync([other], [link(gone)], TODAY, [], win).resolves).toHaveLength(1);
    const farGone = ev({ id: 12, category: "RACE_A", start_date_local: "2028-05-01T00:00:00", end_date_local: "2028-05-02T00:00:00" });
    expect(planCalendarSync([other], [link(farGone)], TODAY, [], win).resolves).toEqual([]);
  });
  it("never resolves anything on an empty response (could be an API hiccup)", () => {
    expect(planCalendarSync([], [link(ev({ id: 10, category: "SICK" }))], TODAY, [], win).resolves).toEqual([]);
  });
  it("proposes an eligible NOTE once; a declined or accepted note is left alone; a proposal whose event vanished is dropped", () => {
    const ooo = ev({ id: 20, category: "NOTE", name: "OOO", description: "" });
    expect(planCalendarSync([ooo], [], TODAY, [], win).proposals).toHaveLength(1);
    expect(planCalendarSync([ooo], [link(ooo, { state: "declined", notebookId: null })], TODAY, [], win).proposals).toEqual([]);
    expect(planCalendarSync([ooo], [link(ooo, { state: "proposed", notebookId: null })], TODAY, [], win).proposals).toEqual([]);
    const other = ev({ id: 21, category: "HOLIDAY", start_date_local: "2026-12-20T00:00:00", end_date_local: "2026-12-21T00:00:00" });
    expect(planCalendarSync([other], [link(ooo, { state: "proposed", notebookId: null })], TODAY, [], win).dropProposals).toHaveLength(1);
  });
  it("updates an accepted note when the event is edited", () => {
    const old = ev({ id: 20, category: "NOTE", name: "OOO", description: "" });
    const edited = ev({ id: 20, category: "NOTE", name: "OOO", description: "", end_date_local: "2026-12-14T00:00:00" });
    expect(planCalendarSync([edited], [link(old)], TODAY, [], win).updates).toHaveLength(1);
  });
});
```
Run: `pnpm vitest run data/intervals/calendarIngest.test.ts` → FAIL (module missing).

- [ ] **Step 3: Implement `calendarIngest.ts`**

```ts
// apps/backend/data/intervals/calendarIngest.ts
// Pure: map Intervals.icu calendar events to notebook items and plan a sync. No DB, no network.
import { addDays } from "../../utils/dates.js";
import type { Effect, NewNotebookItem, NotebookItemPatch } from "../../agents/notebook/types.js";
import type { IntervalsCalendarEvent } from "./client.js";

export const AUTO_CATEGORIES = ["RACE_A", "RACE_B", "RACE_C", "SICK", "INJURED", "HOLIDAY"] as const;
/** Generic safe default for an injury/illness marker with no severity (pending clinician review). */
const DEFAULT_SEVERITY = 5;
const MAX_PROPOSAL_DESCRIPTION = 200;

export interface EventMeta {
  name: string;
  startsOn: string;
  endsOn: string;
}
export type LinkState = "ingested" | "proposed" | "declined";
export interface EventLink {
  providerEventId: string;
  category: string;
  state: LinkState;
  notebookId: string | null;
  fingerprint: string;
  meta: EventMeta;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
const trim = (s: string) => s.trim().slice(0, 280);

export function eventDates(e: IntervalsCalendarEvent): { startsOn: string; endsOn: string } {
  const startsOn = e.start_date_local.slice(0, 10);
  let endsOn = e.end_date_local ? addDays(e.end_date_local.slice(0, 10), -1) : startsOn;
  if (endsOn < startsOn) endsOn = startsOn;
  return { startsOn, endsOn };
}

export function eventFingerprint(e: IntervalsCalendarEvent): string {
  const d = eventDates(e);
  return [e.category, e.name ?? "", d.startsOn, d.endsOn].join("|");
}

export const isAutoCategory = (c: string): boolean => (AUTO_CATEGORIES as readonly string[]).includes(c);

function item(over: Partial<NewNotebookItem> & Pick<NewNotebookItem, "kind" | "summary">): NewNotebookItem {
  return { priority: 0, effects: [], tags: [], source: "intervals_calendar", ...over };
}

export function autoItem(e: IntervalsCalendarEvent): NewNotebookItem | null {
  const { startsOn, endsOn } = eventDates(e);
  const name = (e.name ?? "").trim();
  switch (e.category) {
    case "SICK":
      return item({ kind: "health", subtype: "illness", severity: DEFAULT_SEVERITY, tags: ["illness"], effects: [{ type: "unavailable" }], summary: trim(name || "Sick"), startsOn, endsOn });
    case "INJURED":
      return item({ kind: "health", subtype: "pain", severity: DEFAULT_SEVERITY, effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }], summary: trim(name || "Injured"), startsOn, endsOn });
    case "HOLIDAY":
      return item({ kind: "event", subtype: "travel", summary: trim(name || "Holiday"), startsOn, endsOn });
    case "RACE_A":
    case "RACE_B":
    case "RACE_C": {
      const p = e.category.slice(-1);
      return item({ kind: "event", tags: ["race", `priority-${p.toLowerCase()}`], priority: p === "A" ? 8 : p === "B" ? 5 : 3, summary: trim(`Race (${p}): ${name || "event"}`), startsOn, endsOn });
    }
    default:
      return null;
  }
}

export const summaryFor = (e: IntervalsCalendarEvent): string => autoItem(e)?.summary ?? trim(e.name || "Calendar note");

export function isProposalCandidate(e: IntervalsCalendarEvent, ignoreNames: string[], today: string): boolean {
  if (e.category !== "NOTE") return false;
  const name = norm(e.name ?? "");
  if (!name) return false;
  if (ignoreNames.some((n) => norm(n) === name)) return false;
  if ((e.description ?? "").length > MAX_PROPOSAL_DESCRIPTION) return false;
  return eventDates(e).endsOn >= today;
}

export function proposalToItem(
  meta: EventMeta,
  choice: { kind: "event" | "constraint"; subtype?: NewNotebookItem["subtype"]; unavailable?: boolean; summary?: string },
): NewNotebookItem {
  const effects: Effect[] = choice.unavailable ? [{ type: "unavailable" }] : [];
  return item({ kind: choice.kind, subtype: choice.subtype ?? null, effects, summary: trim(choice.summary ?? meta.name), startsOn: meta.startsOn, endsOn: meta.endsOn });
}

export interface SyncPlan {
  ingest: { event: IntervalsCalendarEvent; item: NewNotebookItem }[];
  updates: { link: EventLink; event: IntervalsCalendarEvent; patch: NotebookItemPatch }[];
  resolves: { link: EventLink }[];
  proposals: { event: IntervalsCalendarEvent; meta: EventMeta }[];
  dropProposals: { link: EventLink }[];
}

export function planCalendarSync(
  events: IntervalsCalendarEvent[],
  links: EventLink[],
  today: string,
  ignoreNames: string[],
  window: { from: string; to: string },
): SyncPlan {
  const plan: SyncPlan = { ingest: [], updates: [], resolves: [], proposals: [], dropProposals: [] };
  const byId = new Map(links.map((l) => [l.providerEventId, l]));
  const seen = new Set<string>();

  for (const e of events) {
    const id = String(e.id);
    seen.add(id);
    const l = byId.get(id);
    const d = eventDates(e);
    const meta: EventMeta = { name: e.name ?? "", ...d };
    const edited = l !== undefined && l.fingerprint !== eventFingerprint(e);

    if (isAutoCategory(e.category)) {
      if (!l || l.state !== "ingested") {
        const it = autoItem(e);
        if (it) plan.ingest.push({ event: e, item: it });
      } else if (edited) {
        plan.updates.push({ link: l, event: e, patch: { summary: summaryFor(e), startsOn: d.startsOn, endsOn: d.endsOn } });
      }
    } else if (e.category === "NOTE") {
      if (!l) {
        if (isProposalCandidate(e, ignoreNames, today)) plan.proposals.push({ event: e, meta });
      } else if (l.state === "proposed") {
        if (!isProposalCandidate(e, ignoreNames, today)) plan.dropProposals.push({ link: l });
        else if (edited) plan.proposals.push({ event: e, meta });
      } else if (l.state === "ingested" && edited) {
        plan.updates.push({ link: l, event: e, patch: { summary: summaryFor(e), startsOn: d.startsOn, endsOn: d.endsOn } });
      }
    }
  }

  // Deletions: only trust them when the response was non-empty and the event lay fully inside the fetched window.
  if (events.length > 0) {
    for (const l of links) {
      if (seen.has(l.providerEventId)) continue;
      if (!(l.meta.startsOn >= window.from && l.meta.endsOn <= window.to)) continue;
      if (l.state === "ingested") plan.resolves.push({ link: l });
      else if (l.state === "proposed") plan.dropProposals.push({ link: l });
    }
  }
  return plan;
}
```

- [ ] **Step 4: Run tests** — `pnpm vitest run data/intervals/calendarIngest.test.ts && npx tsc --noEmit` → PASS / clean. Add `"data/intervals/calendarIngest.ts"` to `TARGETS` in `noOwnerLiterals.test.ts`.

- [ ] **Step 5: Glue — `data/intervals/calendarSync.ts`**

```ts
// apps/backend/data/intervals/calendarSync.ts
// Glue: fetch the Intervals calendar, plan the sync (pure), apply it through the notebook write path, persist links.
import { applyNotebookOps } from "../../agents/notebook/store.js";
import type { NewNotebookItem } from "../../agents/notebook/types.js";
import { db } from "../../db/client.js";
import { loadProfile } from "../../db/loaders.js";
import { addDays, todayFor } from "../../utils/dates.js";
import { fetchEvents, type IntervalsCalendarEvent } from "./client.js";
import { eventDates, eventFingerprint, planCalendarSync, proposalToItem, type EventLink, type EventMeta, type LinkState } from "./calendarIngest.js";

const PROVIDER = "intervals";

function fromLinkRow(r: Record<string, unknown>): EventLink {
  return {
    providerEventId: String(r.provider_event_id), category: String(r.category), state: r.state as LinkState,
    notebookId: (r.notebook_id as string | null) ?? null, fingerprint: String(r.fingerprint), meta: (r.meta as EventMeta) ?? { name: "", startsOn: "", endsOn: "" },
  };
}

async function loadLinks(athleteId: string): Promise<EventLink[]> {
  const { data, error } = await db.from("calendar_event_links").select("*").eq("athlete_id", athleteId).eq("provider", PROVIDER);
  if (error) throw new Error(`calendar links: ${error.message}`);
  return (data ?? []).map(fromLinkRow);
}

async function loadIgnoreNames(athleteId: string): Promise<string[]> {
  const { data, error } = await db.from("athlete_settings").select("calendar_ignore_names").eq("athlete_id", athleteId).maybeSingle();
  if (error) {
    console.warn("[calendar] ignore list unavailable:", error.message);
    return [];
  }
  return (data?.calendar_ignore_names as string[] | null) ?? [];
}

async function upsertLink(athleteId: string, e: IntervalsCalendarEvent, state: LinkState, notebookId: string | null): Promise<void> {
  const { error } = await db.from("calendar_event_links").upsert(
    {
      athlete_id: athleteId, provider: PROVIDER, provider_event_id: String(e.id), category: e.category, state, notebook_id: notebookId,
      fingerprint: eventFingerprint(e), meta: { name: e.name ?? "", ...eventDates(e) }, updated_at: new Date().toISOString(),
    },
    { onConflict: "athlete_id,provider,provider_event_id" },
  );
  if (error) throw new Error(`calendar link upsert: ${error.message}`);
}

async function deleteLink(athleteId: string, providerEventId: string): Promise<void> {
  const { error } = await db.from("calendar_event_links").delete().eq("athlete_id", athleteId).eq("provider", PROVIDER).eq("provider_event_id", providerEventId);
  if (error) throw new Error(`calendar link delete: ${error.message}`);
}

export async function syncCalendar(
  athleteId: string,
  now: Date = new Date(),
): Promise<{ ingested: number; updated: number; resolved: number; proposed: number }> {
  const profile = await loadProfile(athleteId);
  const today = todayFor(profile.timezone ?? "UTC", now);
  const window = { from: addDays(today, -14), to: addDays(today, 365) };
  const [events, links, ignoreNames] = await Promise.all([fetchEvents(window.from, window.to), loadLinks(athleteId), loadIgnoreNames(athleteId)]);
  const plan = planCalendarSync(events, links, today, ignoreNames, window);
  const counts = { ingested: 0, updated: 0, resolved: 0, proposed: 0 };
  const opts = { actor: "athlete_ui" as const, today };

  if (plan.ingest.length) {
    const r = await applyNotebookOps(athleteId, plan.ingest.map((i) => ({ op: "add", item: i.item })), opts);
    const idByIndex = new Map<number, string>(r.applied.map((a) => [a.index, a.id]));
    for (const rej of r.rejected) if (rej.reason === "duplicate" && rej.existingId) idByIndex.set(rej.index, rej.existingId);
    for (const [index, { event }] of plan.ingest.entries()) {
      const id = idByIndex.get(index);
      if (!id) continue; // rejected (e.g. dates out of range) or failed: retried on the next sync
      await upsertLink(athleteId, event, "ingested", id);
      counts.ingested++;
    }
  }

  const updatable = plan.updates.filter((u) => u.link.notebookId);
  if (updatable.length) {
    const r = await applyNotebookOps(athleteId, updatable.map((u) => ({ op: "update", id: u.link.notebookId, patch: u.patch })), opts);
    const done = new Set([...r.applied.map((a) => a.index), ...r.rejected.filter((x) => x.reason === "not_active").map((x) => x.index)]);
    for (const [index, u] of updatable.entries()) {
      if (!done.has(index)) continue;
      await upsertLink(athleteId, u.event, "ingested", u.link.notebookId);
      counts.updated++;
    }
  }

  const resolvable = plan.resolves.filter((x) => x.link.notebookId);
  if (resolvable.length) {
    // The athlete deleted their own marker in Intervals: that is an athlete action, so no evidence quote is required.
    await applyNotebookOps(athleteId, resolvable.map((x) => ({ op: "resolve", id: x.link.notebookId })), opts);
  }
  for (const { link } of plan.resolves) {
    await deleteLink(athleteId, link.providerEventId);
    counts.resolved++;
  }

  for (const { event } of plan.proposals) {
    await upsertLink(athleteId, event, "proposed", null);
    counts.proposed++;
  }
  for (const { link } of plan.dropProposals) await deleteLink(athleteId, link.providerEventId);
  return counts;
}

export async function listProposals(athleteId: string): Promise<{ eventId: string; category: string; name: string; startsOn: string; endsOn: string }[]> {
  const links = (await loadLinks(athleteId)).filter((l) => l.state === "proposed");
  return links.map((l) => ({ eventId: l.providerEventId, category: l.category, ...l.meta })).sort((a, b) => a.startsOn.localeCompare(b.startsOn));
}

export async function acceptProposal(
  athleteId: string,
  eventId: string,
  choice: { kind: "event" | "constraint"; subtype?: NewNotebookItem["subtype"]; unavailable?: boolean; summary?: string },
): Promise<{ ok: boolean; reason?: string; notebookId?: string }> {
  const link = (await loadLinks(athleteId)).find((l) => l.providerEventId === eventId && l.state === "proposed");
  if (!link) return { ok: false, reason: "no_such_proposal" };
  const r = await applyNotebookOps(athleteId, [{ op: "add", item: proposalToItem(link.meta, choice) }], { actor: "athlete_ui" });
  const notebookId = r.applied[0]?.id ?? r.rejected.find((x) => x.reason === "duplicate")?.existingId;
  if (!notebookId) return { ok: false, reason: r.rejected[0]?.reason ?? "failed" };
  const { error } = await db
    .from("calendar_event_links")
    .update({ state: "ingested", notebook_id: notebookId, updated_at: new Date().toISOString() })
    .eq("athlete_id", athleteId).eq("provider", PROVIDER).eq("provider_event_id", eventId);
  if (error) throw new Error(`calendar link update: ${error.message}`);
  return { ok: true, notebookId };
}

export async function declineProposal(athleteId: string, eventId: string): Promise<boolean> {
  const { data, error } = await db
    .from("calendar_event_links")
    .update({ state: "declined", updated_at: new Date().toISOString() })
    .eq("athlete_id", athleteId).eq("provider", PROVIDER).eq("provider_event_id", eventId).eq("state", "proposed")
    .select("provider_event_id");
  if (error) throw new Error(`calendar link decline: ${error.message}`);
  return (data?.length ?? 0) > 0;
}
```

- [ ] **Step 6: Routes** — in `api/routes/notebook.ts` add imports `import { acceptProposal, declineProposal, listProposals, syncCalendar } from "../../data/intervals/calendarSync.js";` and `import { INTERRUPTION_SUBTYPES } from "../../agents/notebook/types.js";`, then before `export default notebook;`:

```ts
const AcceptSchema = z.object({
  kind: z.enum(["event", "constraint"]),
  subtype: z.enum(INTERRUPTION_SUBTYPES).optional(),
  unavailable: z.boolean().optional(),
  summary: z.string().trim().min(1).max(280).optional(),
});

/** POST /notebook/:athleteId/sync-calendar — pull the Intervals calendar now (the cron also does this daily). */
notebook.post("/:athleteId/sync-calendar", async (c) => {
  try {
    return c.json(await syncCalendar(c.req.param("athleteId")));
  } catch (e) {
    if (isUnknownAthlete(e)) return c.json({ error: "athlete not found" }, 404);
    throw e;
  }
});

/** GET /notebook/:athleteId/proposals — calendar notes waiting for the athlete's decision. */
notebook.get("/:athleteId/proposals", async (c) => c.json({ proposals: await listProposals(c.req.param("athleteId")) }));

/** POST /notebook/:athleteId/proposals/:eventId/accept */
notebook.post("/:athleteId/proposals/:eventId/accept", async (c) => {
  const parsed = AcceptSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "body must be { kind: 'event'|'constraint', subtype?, unavailable?, summary? }" }, 400);
  const r = await acceptProposal(c.req.param("athleteId"), c.req.param("eventId"), parsed.data);
  if (!r.ok) return c.json({ error: r.reason }, r.reason === "no_such_proposal" ? 404 : 422);
  return c.json(r);
});

/** POST /notebook/:athleteId/proposals/:eventId/decline */
notebook.post("/:athleteId/proposals/:eventId/decline", async (c) => {
  const ok = await declineProposal(c.req.param("athleteId"), c.req.param("eventId"));
  return ok ? c.json({ ok: true }) : c.json({ error: "no_such_proposal" }, 404);
});
```

- [ ] **Step 7: Cron** — in `agents/dailyCycle.ts` import `syncCalendar` and add, before the extraction catch-up block:

```ts
  try {
    const cal = await syncCalendar(athleteId);
    if (cal.ingested || cal.updated || cal.resolved || cal.proposed) console.log(`[dailyCycle] Calendar sync:`, cal);
  } catch (err) {
    // Best effort: a calendar or table problem must never block the daily analysis.
    console.warn("[dailyCycle] calendar sync skipped:", err instanceof Error ? err.message : err);
  }
```

- [ ] **Step 8: Verify and commit**

Run: `pnpm test && npx tsc --noEmit` → green. Live (owner, after the migration): `curl -s -X POST $API_URL/notebook/$ATHLETE_ID/sync-calendar` → counts (expect `proposed: 0` today: the only athlete note, "OOO", ended in March; all analysis/phase notes are past or long). Then `GET …/proposals` → `{"proposals":[]}`.

```bash
git add -A apps/backend
git commit -m "feat(calendar): ingest Intervals calendar events into the notebook, with NOTE proposals and edit/delete sync"
```

---

### Task 10: "What your coach knows" panel (frontend)

**Files:**
- Create: `apps/frontend/app/[locale]/(protected)/notebook/page.tsx`
- Modify: `apps/frontend/components/Sidebar.tsx` (nav link), `apps/frontend/messages/en.json` (`nav.notebook` and a `notebook` namespace)

**Interfaces:**
- Consumes (backend, camelCase JSON): `GET /notebook/:athleteId?all=1` → `{ items: NotebookItem[] }` (active + changed in the last 30 days); `POST /notebook/:athleteId` body `{ ops }` → `{ applied, rejected, failed }` (HTTP 200, or 207 when `failed` is non-empty); `GET /notebook/:athleteId/proposals` → `{ proposals: { eventId, category, name, startsOn, endsOn }[] }`; `POST …/proposals/:eventId/accept|decline`; `POST …/sync-calendar`.
- No frontend test runner exists: verification is `npx tsc --noEmit` plus the manual check in Step 5.

> First read the "Frontend" constraint above (`apps/frontend/AGENTS.md`). Copy the structure of `app/[locale]/(protected)/plan/page.tsx` (client component, `useSWR`, `useTranslations`); use the same Tailwind tokens as the dashboard (`bg-bg`, `text-text`, `text-muted`, `border-border`, `text-teal`, `text-orange`).

- [ ] **Step 1: Strings** — in `messages/en.json` add `"notebook": "Notebook"` inside `nav`, and a top-level namespace:

```json
"notebook": {
  "title": "What your coach knows",
  "subtitle": "Everything here shapes how you are coached. Edit or clear anything that is wrong or out of date.",
  "empty": "Nothing recorded yet. Tell your coach about injuries, travel or plans in chat, or add a note below.",
  "sections": { "health": "Health", "constraint": "Constraints", "intent": "Planned sessions", "event": "Events", "preference": "Preferences" },
  "source": { "chat": "From chat", "extractor": "From chat", "ui": "Added by you", "intervals_calendar": "From Intervals calendar", "system": "System" },
  "resolve": "No longer applies",
  "edit": "Edit",
  "save": "Save",
  "cancel": "Cancel",
  "quote": "You said",
  "recentlyCleared": "Recently cleared",
  "addTitle": "Add a note",
  "summary": "What should your coach know?",
  "kind": "Type",
  "from": "From",
  "to": "To",
  "add": "Add",
  "unavailable": "Can't train on these days",
  "proposalsTitle": "From your Intervals calendar",
  "proposalsHint": "These calendar notes might matter for your training. Add the ones that do.",
  "accept": "Add to notebook",
  "decline": "Ignore",
  "refresh": "Check calendar now",
  "refreshing": "Checking…",
  "error": "That didn't work. Please try again."
}
```

- [ ] **Step 2: Sidebar** — in `components/Sidebar.tsx` add to the `links` array, after the settings entry's predecessor (before settings): `{ href: \`/${locale}/notebook\`, label: t("notebook") },`.

- [ ] **Step 3: The page** — `app/[locale]/(protected)/notebook/page.tsx`:

```tsx
"use client";

import { useState } from "react";
import useSWR from "swr";
import { useTranslations } from "next-intl";
import { API_URL, ATHLETE_ID, fetcher } from "@/lib/api";

type Effect =
  | { type: "unavailable" }
  | { type: "max_duration"; minutes: number }
  | { type: "no_intensity"; levels: string[] }
  | { type: "avoid_sport"; sports: string[] }
  | { type: "planned_session"; sport: string; durationMin: number; intensity: string };

interface Item {
  id: string;
  kind: "constraint" | "health" | "event" | "intent" | "preference";
  summary: string;
  startsOn: string | null;
  endsOn: string | null;
  status: "active" | "resolved" | "expired";
  severity: number | null;
  trend: string | null;
  effects: Effect[];
  subtype: string | null;
  sport: string | null;
  evidence: string | null;
  source: string;
  resolvedAt: string | null;
}
interface Proposal {
  eventId: string;
  category: string;
  name: string;
  startsOn: string;
  endsOn: string;
}

const KINDS: Item["kind"][] = ["health", "constraint", "intent", "event", "preference"];
const ADDABLE: Item["kind"][] = ["constraint", "event", "preference", "health"];

function describeEffect(e: Effect): string {
  switch (e.type) {
    case "unavailable":
      return "Unavailable";
    case "max_duration":
      return `Max ${e.minutes} min`;
    case "no_intensity":
      return `No ${e.levels.join("/")} intensity`;
    case "avoid_sport":
      return `Avoid ${e.sports.join("/")}`;
    case "planned_session":
      return `Planned: ${e.durationMin} min ${e.intensity} ${e.sport}`;
  }
}

function window_(i: Pick<Item, "startsOn" | "endsOn">): string {
  if (i.startsOn && i.endsOn) return i.startsOn === i.endsOn ? i.startsOn : `${i.startsOn} → ${i.endsOn}`;
  if (i.startsOn) return `since ${i.startsOn}`;
  if (i.endsOn) return `until ${i.endsOn}`;
  return "";
}

const inputCls = "w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-text";
const btn = "rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-text hover:border-teal transition-colors disabled:opacity-50";

export default function NotebookPage() {
  const t = useTranslations("notebook");
  const base = `${API_URL}/notebook/${ATHLETE_ID}`;
  const { data, mutate } = useSWR<{ items: Item[] }>(`${base}?all=1`, fetcher, { revalidateOnFocus: false });
  const { data: propData, mutate: mutateProposals } = useSWR<{ proposals: Proposal[] }>(`${base}/proposals`, fetcher, { revalidateOnFocus: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const items = data?.items ?? [];
  const active = items.filter((i) => i.status === "active");
  const cleared = items.filter((i) => i.status !== "active");
  const proposals = propData?.proposals ?? [];

  async function send(url: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const json = await res.json().catch(() => ({}));
      const failed = Array.isArray(json.failed) ? json.failed.length : 0;
      const rejected = Array.isArray(json.rejected) ? json.rejected.length : 0;
      if (!res.ok && res.status !== 207) throw new Error("request failed");
      if (failed || rejected) setError(t("error"));
      await Promise.all([mutate(), mutateProposals()]);
      return !failed && !rejected;
    } catch {
      setError(t("error"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const ops = (o: unknown[]) => send(base, { ops: o });

  return (
    <div className="min-h-screen bg-bg px-4 py-8">
      <div className="max-w-2xl mx-auto space-y-6">
        <header>
          <h1 className="text-xl font-bold text-text">{t("title")}</h1>
          <p className="text-sm text-muted mt-1">{t("subtitle")}</p>
        </header>

        {error && <p className="text-sm text-orange">{error}</p>}

        {proposals.length > 0 && (
          <section className="rounded-xl border border-border p-4 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-widest text-muted">{t("proposalsTitle")}</h2>
            <p className="text-xs text-muted">{t("proposalsHint")}</p>
            {proposals.map((p) => (
              <ProposalCard key={p.eventId} p={p} busy={busy} t={t} onAccept={(choice) => send(`${base}/proposals/${p.eventId}/accept`, choice)} onDecline={() => send(`${base}/proposals/${p.eventId}/decline`)} />
            ))}
          </section>
        )}

        {active.length === 0 && <p className="text-sm text-muted">{t("empty")}</p>}

        {KINDS.map((kind) => {
          const list = active.filter((i) => i.kind === kind);
          if (!list.length) return null;
          return (
            <section key={kind} className="space-y-2">
              <h2 className="text-xs font-semibold uppercase tracking-widest text-muted">{t(`sections.${kind}`)}</h2>
              {list.map((i) =>
                editing === i.id ? (
                  <EditCard key={i.id} item={i} busy={busy} t={t} onCancel={() => setEditing(null)} onSave={async (patch) => { if (await ops([{ op: "update", id: i.id, patch }])) setEditing(null); }} />
                ) : (
                  <article key={i.id} className="rounded-xl border border-border p-4 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm font-semibold text-text">{i.summary}</p>
                      <span className="shrink-0 text-[10px] uppercase tracking-wider text-muted">{t(`source.${i.source}` as never)}</span>
                    </div>
                    <p className="text-xs text-muted">
                      {[window_(i), i.severity !== null ? `severity ${i.severity}/10` : "", i.trend && i.trend !== "same" ? i.trend : "", ...i.effects.map(describeEffect)].filter(Boolean).join(" · ")}
                    </p>
                    {i.evidence && <p className="text-xs text-muted italic">{t("quote")}: “{i.evidence}”</p>}
                    <div className="flex gap-2 pt-1">
                      <button className={btn} disabled={busy} onClick={() => setEditing(i.id)}>{t("edit")}</button>
                      <button className={btn} disabled={busy} onClick={() => ops([{ op: "resolve", id: i.id }])}>{t("resolve")}</button>
                    </div>
                  </article>
                ),
              )}
            </section>
          );
        })}

        <AddForm busy={busy} t={t} onAdd={(item) => ops([{ op: "add", item: { ...item, source: "ui" } }])} />

        <div>
          <button className={btn} disabled={busy} onClick={() => send(`${base}/sync-calendar`)}>{busy ? t("refreshing") : t("refresh")}</button>
        </div>

        {cleared.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-xs font-semibold uppercase tracking-widest text-muted">{t("recentlyCleared")} ({cleared.length})</summary>
            <ul className="mt-2 space-y-1">
              {cleared.map((i) => (
                <li key={i.id} className="text-xs text-muted">{i.summary} <span className="opacity-70">({i.status}{i.resolvedAt ? ` ${i.resolvedAt.slice(0, 10)}` : ""})</span></li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}

type T = ReturnType<typeof useTranslations>;

function EditCard({ item, busy, t, onSave, onCancel }: { item: Item; busy: boolean; t: T; onSave: (patch: Record<string, unknown>) => void; onCancel: () => void }) {
  const [summary, setSummary] = useState(item.summary);
  const [startsOn, setStartsOn] = useState(item.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(item.endsOn ?? "");
  return (
    <article className="rounded-xl border border-teal p-4 space-y-2">
      <input className={inputCls} value={summary} maxLength={280} onChange={(e) => setSummary(e.target.value)} />
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-muted">{t("from")}<input type="date" className={inputCls} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></label>
        <label className="text-xs text-muted">{t("to")}<input type="date" className={inputCls} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></label>
      </div>
      <div className="flex gap-2">
        <button className={btn} disabled={busy || !summary.trim()} onClick={() => onSave({ summary: summary.trim(), startsOn: startsOn || null, endsOn: endsOn || null })}>{t("save")}</button>
        <button className={btn} disabled={busy} onClick={onCancel}>{t("cancel")}</button>
      </div>
    </article>
  );
}

function AddForm({ busy, t, onAdd }: { busy: boolean; t: T; onAdd: (item: Record<string, unknown>) => void }) {
  const [summary, setSummary] = useState("");
  const [kind, setKind] = useState<Item["kind"]>("constraint");
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  return (
    <section className="rounded-xl border border-border p-4 space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-widest text-muted">{t("addTitle")}</h2>
      <input className={inputCls} placeholder={t("summary")} value={summary} maxLength={280} onChange={(e) => setSummary(e.target.value)} />
      <div className="grid grid-cols-3 gap-2">
        <label className="text-xs text-muted">{t("kind")}
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as Item["kind"])}>
            {ADDABLE.map((k) => <option key={k} value={k}>{t(`sections.${k}`)}</option>)}
          </select>
        </label>
        <label className="text-xs text-muted">{t("from")}<input type="date" className={inputCls} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></label>
        <label className="text-xs text-muted">{t("to")}<input type="date" className={inputCls} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></label>
      </div>
      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={unavailable} onChange={(e) => setUnavailable(e.target.checked)} />{t("unavailable")}</label>
      <button
        className={btn}
        disabled={busy || !summary.trim()}
        onClick={() => {
          onAdd({ kind, summary: summary.trim(), startsOn: startsOn || null, endsOn: endsOn || null, effects: unavailable ? [{ type: "unavailable" }] : [] });
          setSummary(""); setStartsOn(""); setEndsOn(""); setUnavailable(false);
        }}
      >{t("add")}</button>
    </section>
  );
}

function ProposalCard({ p, busy, t, onAccept, onDecline }: { p: Proposal; busy: boolean; t: T; onAccept: (choice: Record<string, unknown>) => void; onDecline: () => void }) {
  const [kind, setKind] = useState<"event" | "constraint">("constraint");
  const [unavailable, setUnavailable] = useState(false);
  return (
    <div className="rounded-lg bg-bg p-3 space-y-2">
      <p className="text-sm font-semibold text-text">{p.name} <span className="text-xs font-normal text-muted">{p.startsOn === p.endsOn ? p.startsOn : `${p.startsOn} → ${p.endsOn}`}</span></p>
      <div className="flex flex-wrap items-center gap-3">
        <select className="rounded-lg border border-border bg-bg px-2 py-1 text-xs text-text" value={kind} onChange={(e) => setKind(e.target.value as "event" | "constraint")}>
          <option value="constraint">{t("sections.constraint")}</option>
          <option value="event">{t("sections.event")}</option>
        </select>
        <label className="flex items-center gap-1 text-xs text-muted"><input type="checkbox" checked={unavailable} onChange={(e) => setUnavailable(e.target.checked)} />{t("unavailable")}</label>
        <button className={btn} disabled={busy} onClick={() => onAccept({ kind, unavailable })}>{t("accept")}</button>
        <button className={btn} disabled={busy} onClick={onDecline}>{t("decline")}</button>
      </div>
    </div>
  );
}
```
If `t(\`source.${i.source}\` as never)` or the typed-key `t(\`sections.${kind}\`)` calls fail type-checking under the project's next-intl typing, cast the key (`as never`) the same way; do not change the message structure.

- [ ] **Step 4: Verify types**

Run (in `apps/frontend`): `npx tsc --noEmit` → clean.

- [ ] **Step 5: Manual check (controller asks the owner, or runs the dev server)** — `pnpm dev` (backend and frontend), open `/en/notebook`: the page loads with "What your coach knows"; add a constraint for tomorrow with "Can't train" ticked → it appears under Constraints with source "Added by you"; Edit changes the summary; "No longer applies" moves it into "Recently cleared"; reloading keeps the state. Then in chat say "my left knee has been sore since Sunday" → after the reply, reload `/en/notebook` → a Health item "From chat" appears (this verifies Tasks 5–7 end to end; it needs the Task 1 migration and an LLM key).

- [ ] **Step 6: Commit**

```bash
git add -A apps/frontend
git commit -m "feat(frontend): 'What your coach knows' notebook page with edit, resolve, add and calendar proposals"
```

---

### Task 11: Legacy-notes seeding script, docs, final verification

**Files:**
- Create: `apps/backend/scripts/proposeNotebookFromNotes.ts`
- Modify: `apps/backend/package.json` (`seed:notebook-from-notes`), `apps/backend/ARCHITECTURE.md`, `docs/superpowers/next-steps.md`

- [ ] **Step 1: Seeding script** (one-off; prints proposals for the owner to review — nothing is written unless `--apply <file>` is given). 77 legacy `note` memories exist and are no longer retrieved by chat after Task 5.

```ts
// apps/backend/scripts/proposeNotebookFromNotes.ts
// One-off: turn the legacy `note` memories (saved by the old saveMemory tool) into proposed notebook items.
//   pnpm seed:notebook-from-notes --out <file.json>      print + save proposals (writes nothing to the database)
//   pnpm seed:notebook-from-notes --apply <file.json>    add the (hand-edited) proposals through the notebook write path
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { db } from "../db/client.js";
import { loadProfile } from "../db/loaders.js";
import { structured } from "../agents/llm/adapter.js";
import { NOTEBOOK_VOCABULARY } from "../agents/notebook/extractor.js";
import { applyNotebookOps } from "../agents/notebook/store.js";
import { todayFor } from "../utils/dates.js";

const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");
const arg = (name: string) => process.argv[process.argv.indexOf(name) + 1];
const Output = z.object({ items: z.array(z.record(z.string(), z.unknown())).max(40) });

if (process.argv.includes("--apply")) {
  const items = JSON.parse(readFileSync(arg("--apply"), "utf8")) as Record<string, unknown>[];
  const r = await applyNotebookOps(athleteId, items.map((item) => ({ op: "add", item: { ...item, source: "ui" } })), { actor: "athlete_ui" });
  console.log(`applied ${r.applied.length}, rejected ${r.rejected.length} (${r.rejected.map((x) => x.reason).join(", ")}), failed ${r.failed.length}`);
  process.exit(0);
}

const out = arg("--out");
if (!out) throw new Error("usage: --out <file.json> | --apply <file.json>");
const profile = await loadProfile(athleteId);
const today = todayFor(profile.timezone ?? "UTC");
const { data: notes, error } = await db.from("agent_memories").select("content, created_at").eq("athlete_id", athleteId).eq("memory_type", "note").order("created_at", { ascending: true });
if (error) throw new Error(error.message);

const proposals: Record<string, unknown>[] = [];
for (let i = 0; i < (notes ?? []).length; i += 20) {
  const batch = (notes ?? []).slice(i, i + 20).map((n) => `[saved ${String(n.created_at).slice(0, 10)}] ${n.content}`).join("\n");
  const r = await structured(
    [
      {
        role: "system",
        content: `Convert durable facts about an athlete (saved by an earlier assistant) into structured notebook items. Output {"items":[...]} only. Today is ${today}.
${NOTEBOOK_VOCABULARY}
Skip anything already expired (dated windows that ended before today), duplicates, and trivia. Resolve relative dates against the saved date. Never invent dates.`,
      },
      { role: "user", content: batch },
    ],
    Output,
    { label: "seed-notes" },
  );
  proposals.push(...r.items);
}
writeFileSync(out, JSON.stringify(proposals, null, 2));
console.log(`${notes?.length ?? 0} notes → ${proposals.length} proposed items written to ${out}. Review/edit the file, then run with --apply.`);
process.exit(0);
```
Add `"seed:notebook-from-notes": "tsx scripts/proposeNotebookFromNotes.ts",` to `package.json`. (`NOTEBOOK_VOCABULARY` is exported by Task 6.)

- [ ] **Step 2: Architecture doc** — in `apps/backend/ARCHITECTURE.md` add a "Phase 2 — capture and visibility" section covering: the write path (`recordAthleteFact` → `toNotebookOps` → `applyNotebookOps`), the extractor (`extractor.ts` pure; `extractionRunner.ts` lease + watermark; triggers: after `done` in `api/routes/chat.ts`, `startNewThread`, `runFullDailyCycle` catch-up), the notebook block in the chat volatile message and the interim planner context, `calendarIngest.ts`/`calendarSync.ts` and `calendar_event_links`, the new routes, `LLM_EXTRACT_MODEL`, `pnpm check:schema:p2`, `pnpm check:extraction-lease`, `pnpm eval:extractor`, and the evidence rules (verbatim quote AND shared content word; default LLM health severity). Keep the existing style of that file.

- [ ] **Step 3: Next steps** — in `docs/superpowers/next-steps.md` replace the "Phase 2" section with a short "Phase 2 built — what is left to verify live" list: apply the migration + `pnpm check:schema:p2`; `pnpm check:extraction-lease`; `pnpm eval:extractor` pass rate (≥85%); set the owner's calendar ignore list (`INSERT INTO athlete_settings (athlete_id, calendar_ignore_names) VALUES ('<athlete id>', ARRAY['<name of your old coach-notes events>']) ON CONFLICT (athlete_id) DO UPDATE SET calendar_ignore_names = EXCLUDED.calendar_ignore_names;`); review and apply the seeded notes (`seed:notebook-from-notes`); chat check ("my left knee has been sore since Sunday" → item on `/notebook`). Keep the Phase 3a–3c section, and note that Phase 3b must now also remove the interim notebook block from `loadConversationContext` and pass effects into caps.

- [ ] **Step 4: Final verification (whole branch)**

Run: `cd apps/backend && pnpm test && npx tsc --noEmit && pnpm test:tz` and `cd ../frontend && npx tsc --noEmit` → all green. `grep -rn "saveMemory" apps/backend --include="*.ts" --exclude-dir=node_modules` → no live references. `git status` clean.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "docs+scripts: legacy notes seeding script, phase 2 architecture notes, next steps"
```

---

## Self-review (run by the plan author)

**Spec coverage (Phase 2 in section 4, section 3.3, section 3.12):** `recordAthleteFact` replacing `saveMemory` with `{saved, conflicts}` → Task 5; extractor (aliased/dated items, ignores `kind='proactive'`, after-`done`, CAS, catch-up in cron and `startNewThread`) → Tasks 6–7 (R3; proactive lines are excluded by the runner's `kind = 'chat'` filter); summaries conversation-only with notebook in the fold prompt and date headers → Task 7 Step 3; legacy `note` exclusion + optional seeding → Tasks 5, 11; notebook in chat (volatile slot) → Task 5; "What your coach knows" panel → Task 10; calendar ingest with NOTE proposals, edit/delete semantics, name-list ignore → Task 9; fixture eval (≥15, incl. relative dates across midnight/tz, resolution-with-quote, correction, declined suggestion, travel, illness, planned session) → Task 8; "concurrent extractions yield one set; killed extraction recovered by catch-up" → Task 7 lease + `check:extraction-lease` + catch-up. Carried-over safety items: evidence tie, severity gating, `isMissingTableError`, concurrent add race, per-op failures, `normText`, add-dedupe working copy, `sourceMessageAt` → Tasks 2, 3 (+ migration index in Task 1).

**Known gaps, deliberately out of Phase 2:** the daily planner still does not apply effects (Phase 3b); `decision_trace`/explainability (3a); the frontend has no automated tests; the unique-index guard only catches *exact* concurrent duplicates (near-duplicates are caught by the pure check when sequential); NOTE-event name filtering for the first athlete needs the one-off `calendar_ignore_names` row (Task 11 Step 3).

**Placeholder scan:** none left; every code step contains the code. The only judgment calls delegated to the implementer are mechanical (repairing existing test fixtures in Task 2 Step 5; removing now-unused imports flagged by `tsc`).

**Type consistency:** `applyNotebookOps` returns `{ applied, rejected, failed }` (Task 3) and every later consumer (`recordAthleteFact`, `extractionRunner`, `calendarSync`, routes, seeding script) uses those names; `ToolOpInput`/`toNotebookOps`/`resolveRef` (Task 4) are used by Tasks 5 and 6; `refFor`/`describeItem` (Task 4) by Tasks 5 and 6; `renderNotebookBlock(items, header?)` (Task 4) by Task 5; `ExtractArgs`/`extractOps`/`NOTEBOOK_VOCABULARY` (Task 6) by Tasks 7, 8, 11; `EventMeta`/`EventLink`/`proposalToItem` (Task 9 pure) by Task 9 glue; `calendar_event_links` columns (Task 1) match `calendarSync.ts`.

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-12-01-phase-2-capture-and-visibility.md`. Two execution options:

1. **Subagent-Driven (recommended)** — a fresh subagent per task with a review after each, as in Phases 0 and 1. Eleven tasks; the owner must apply the Task 1 migration before Tasks 7 and 9 are exercised live.
2. **Inline Execution** — execute the tasks in one session with checkpoints.
