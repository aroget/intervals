# Post-merge review fixes (Phases 2 / 3a / 3b / 3c) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the defects that two independent post-merge reviews of the live Phases 2/3a/3b/3c found: first the safety gaps (Group A), then the behaviour problems (Group B), then the minor items in one batch (Group C). No new features.

**Architecture:** Every fix keeps the existing seams. Pure logic stays in pure modules, with unit tests. Glue (`store.ts`, `*Deps.ts`, `*Runner.ts`, routes, `daily.ts`) only loads data and calls the pure functions. Where a glue bug cannot be unit-tested (no `vi.mock` in this repo, and `db/client.ts` throws at import), the fix moves the decision into a pure helper. A small source-scan guard test (the same pattern as `noOwnerLiterals.test.ts`) then pins the glue to that helper.

**Tech Stack:** TypeScript ESM (`.js` import suffixes), vitest, Hono, Supabase, Next.js 16 (copy patterns from an existing page).

**Spec:** `docs/superpowers/specs/2026-11-30-athlete-notebook-and-proactive-coaching.md` (safety principles §3.11, write paths §3.x). **Input:** the reviewer reports for Phases 3a/3b and 2/3c, dated 2026-12-02. Every finding below was re-checked in the code on branch `fix/post-merge-review` (= `main` at `8504328`).

## Findings triage

"R1" is the 3a/3b review and "R2" is the 2/3c review. "Verified" means the code at the cited lines does what the reviewer says.

| # | Finding | Verified | Evidence | Decision |
|---|---|---|---|---|
| R1-1 / R2-1 | Illness return ramp lost once an illness is resolved | yes | `planning/athleteContext.ts:26` calls `loadNotebook(athleteId)`; `notebook/store.ts:21` filters on `status='active'`; the ramp in `notebook/effects.ts:85-92` needs resolved rows. `tools/recordAthleteFact.ts:74` (`findConflicts`) has the same gap. | **A1** |
| R1-2 | Symptom detector misses and false stops | yes | `safety/symptoms.ts`: `never` counts as a negator (l.29); `can'?t` does not match `couldn't`; DE pattern is plural `schmerzen` only; `/\bcollaps\w+/`; `hard (to )?breathe` with no exertion context; NEGATOR needs a verb after `didn't`; there is no `Herz … gerast` / `zusammengebrochen` pattern. | **A2** |
| R1-3 | Safety replacement depends on the coach LLM succeeding | yes | `coach/agent.ts:92-98` falls back only on `StructuredValidationError`; `daily.ts:479` lets any other error propagate. The recovery agent at `daily.ts:233` uses the same provider, has no try/catch, and runs before `runPhysioRedFlags` (l.266) and before the coach, so an outage aborts the run first. | **A3**, which also covers the recovery agent (plan review point 1) |
| R1-4 | Chat stop does not change today's workout, but the notice says it does | yes | `api/routes/chat.ts:103-123` only writes the notebook item; `SYMPTOM_NOTICE` says "I have paused all intense workouts". | **A7** |
| R1-5 | Validator checks only the label fields; sport names compared exactly | yes | `prescriptions/constraints.ts:23-31` reads only `sport`, `durationMin`, `intensity`; `coach/schema.ts:20` has `sport: z.string()`. | **A4** |
| R1-6 | A cleared hard red flag is re-added every morning | yes | `safety/redFlags.ts:92-95` sees only items that apply today; `redFlagRunner.ts:24` loads active items only. | **A6** (OWNER DECISION) |
| R1-m1 | Lapsed `red_flag_soft` items never expire | yes | `notebook/ops.ts:218-220`: `expiredItemIds` skips every `kind='health'`. | **C** (item C3) |
| R1-m2 | A partial wellness row disables red-flag detection | yes | `redFlags.ts:48` anchors on `byDate.has(today)` even when today has neither rhr nor hrv. Moved into **A6**: it turns a safety check off. | **A6** |
| R1-m3 | "Today" in UTC in routes | partly | Commit `cbc2350` already fixed `analysis.ts` (it now uses `loadAthleteToday`) and `workout.ts:50` (`todayFor`). Left: `daily.ts:179-181`, `daily.ts:595-598` and `tools/regenerateWorkout.ts:38-47` step dates with local `Date#setDate`, which is TZ- and DST-dependent. | **C** (item C1), remaining lines only |
| R1-m4 | Push writes to the DB before Intervals; no constraint check on an ad-hoc push | yes | `api/routes/workout.ts:122-160` | **Not fixed** (noted in next-steps). Reordering needs a row for `saveCommit`, and the athlete's explicit push is athlete intent. |
| R1-m5 | Regenerate trace hard-codes `committed: false` | yes | `tools/regenerateWorkout.ts:138` | **C** (item C2) |
| R1-m6 | No compare-and-set on lock writes | yes | `prescriptionDeps.updateRow` has no `committed_at` guard; `commitDeps.saveCommit` always clears `provider_sync_pending`. | **Deferred**: the window is milliseconds, there is a single athlete, and the fix changes the deps interface used by every write test. Recorded in next-steps. |
| R2-2 | Evidence gate satisfied by generic words | yes | `ops.ts:75` builds the item's words from summary, tags, sport and subtype; "pain", "run" and "left" all count. | **A5** |
| R2-3 | Tapped missed day re-appears (memo) | yes | `progressData.ts:236` memoises for 60 s; `GET /unresolved` reads through it. Per-process memo on serverless: invalidation alone would not reach other instances. | **B1** (fresh read + invalidation) |
| R2-m2 | `/unresolved` ignores `bundle.incomplete` | yes | `adherence.ts` route uses `loadAdherenceResults` (results only) | **B1** |
| R2-4 | Ladder compounds for 28 days; `interrupted()` regresses after any pain | yes | `progression.ts:46-49` (median of prescribed × 0.85 feeds back); `progressLogic.ts:28` (pain of any severity) | **B2** (OWNER DECISION) |
| R2-5a | Short-rep sessions never advance; a null FTP counts as 0 | yes | `progressData.ts:98` uses `gte(moving_time, 120)`; `progression.ts:50` uses `(k.workMinActual ?? 0)` | **B3** |
| R2-5b | Missing IF lets an easy run "match" a hard prescription | yes | `sessionMatch.ts:46`: neutral 0.5 → (0.4 + 0.15) / 0.7 = 0.786 ≥ 0.75 | **B4** |
| R2-6 | Extractor partial-failure retry adds reworded duplicates; retries unbounded | yes | `extractionRunner.ts:73` keeps the watermark; dedupe is exact-summary only (`ops.ts:131-139`) | **B5** |
| R2-m1 | `did_differently` per day marks both sessions of a two-session day; duplicate React key | yes | `data/processors/adherence.ts:52-54`; `dashboard/page.tsx:333` uses `key={d.date}`; route `rxMin` is keyed by date | **C** (item C5) |
| R2-m3 | `ftpTestSection` promises a ladder reset that no code does | yes | `progressContext.ts:66` | **C** (item C6) |
| R2-m4 | Timed multi-day calendar event loses its last day | yes (code) | `calendarIngest.ts:32` subtracts a day from every `end_date_local`. The Intervals semantics of a timed end could not be checked offline. | **C** (item C7) |
| R2-m5 | Past SICK/INJURED markers become never-expiring health items | yes | same root cause as R1-m1 | **C** (item C3, same fix) |
| R2-m6 | `loadEfforts` pages without a total order | yes | `.order("activity_id")` only | **Not fixed**: needs more than 1000 WORK rows per 10 activities. B3 raises the row count about 3×, which is still far below that. |
| R2-m7 | Dashboard ignores the sick-tap `warning` | yes | `page.tsx:299` never reads the response body | **C** (item C8) |
| R2-m8 | Extractor fixtures have no negative gate cases | yes | `extractor.fixtures.test.ts` asserts `rejected: []` only | **C** (item C9) |

### Plan review (2026-12-02): "go with fixes"; each point re-checked in the code

| # | Point | Verified | Evidence | Change in this plan |
|---|---|---|---|---|
| P1 | An outage never reaches A3, because the recovery agent throws first | yes | `daily.ts:233` `await runRecoveryAgent(...)` has no try/catch; `runPhysioRedFlags` is at l.266; the coach call comes later | **A3** now also moves the red flags above the recovery agent, and falls back to readiness `low` without inserting `daily_analyses` |
| P2 | The A5 strict tie should apply only to loosening changes | yes | `ops.ts:183-196` requires evidence for any `trend` patch, including `worse` | **A5**: the strict tie applies to resolves and loosening patches only; a tightening patch keeps the old tie. Tests added; the DE/EN limit is listed |
| P3 | B5: advancing on partial failure loses facts; `sameSource` is too broad | yes | `extractor.ts:119` stamps every add with the batch's last athlete `createdAt` | **B5**: the watermark holds on any failure (bounded at 48 h); `sameSource` also needs a shared identity word. Achilles-vs-knee test added |
| P4 | B4 changes no decision | yes | `adherence.ts:64-69` returns `done_estimated` for `probable` too; `confidence` has no consumer | **B4** adds a new state, `unverified`: not done, not missed, tappable. All consumers are updated (rates, tap, ladder, funnel, weekday profile). Now **risky glue** and an OWNER DECISION |
| P5 | B3 silently changes Phase 4 | yes | `review/reviewDeps.ts:189` reads `bundle.efforts` for the shortfall | **B3** filters there with `forAdherence`; every reader is listed; now **risky glue** |
| P6 | B2: an overshoot can anchor the target too high | yes | the B2 draft took `max(workMinActual)` uncapped | **B2** caps achieved work at prescribed work; the run-without-power limit is in the Rulings |
| P7 | A7 blocks the notice on Intervals; the cron can overwrite rest on an unlocked row | yes | `reconcileCommitted` calls the Intervals API; `planDailyWrite` regenerates an unlocked row for today (`decide.ts:55`) | **A7**: reconcile is raced against 5 s; the notice wording is now true after a cron run ("easy at most"); a sequence test was added; the concurrent-writer note goes to next-steps |
| P8 | The A2 exertion downgrade loosens a recent symptom | yes | the A2 draft made exertional "hard to breathe" a check-in unconditionally | **A2**: OWNER DECISION. Default is tighter: still a stop with `even/easy/worse/never/like this` or a recency marker; EXERTION narrowed; new patterns added |
| Pm | Minor: A6 local clear day; C5 effect; C1 extra site; reviewer classes | yes | `resolvedAt` is UTC (`store.ts:85`); `regenerateWorkout.ts:38-47` uses `setDate` | All applied (A6, C1, C5, risk classes) |

There is no point I disagree with. One adjustment on P7: the notice is not streamed in two parts. The replace runs first, and only its Intervals step is raced against 5 s. Splitting the notice would show a "paused" claim before the pause is recorded.

## Global Constraints
- Run from `apps/backend`: `pnpm test`, `npx tsc --noEmit`, and `pnpm test:tz` whenever dates are touched. **vitest does not typecheck**: always run both. For frontend edits, also run `npx tsc --noEmit` in `apps/frontend`.
- Unit-tested modules must not import `db/client.ts`. New pure files: `utils/sport.ts`, `agents/recovery/fallback.ts`, `agents/safety/stopRx.ts`, `agents/notebook/extractionPolicy.ts`. Add `utils/sport.ts` and `agents/recovery/fallback.ts` to `TARGETS` in `agents/notebook/noOwnerLiterals.test.ts`; the other two live in directories already listed there.
- One write path per entity: prescriptions only through `savePrescription` (A3, A7); notebook only through `applyNotebookOps` / `store.ts` (A6, C3). Never delete-then-insert.
- Safety can only tighten. There are two deliberate, bounded exceptions, both OWNER DECISIONS: A6 (acknowledging a cleared physiological flag; the setting can only be shortened) and the A2 exertion rule (a narrow check-in instead of a stop; its default is the tighter variant).
- LLM writers cannot touch `red_flag` / `red_flag_soft` items (unchanged). Planners fail closed (unchanged).
- Never log message or notebook text. Log counts, 8-char ids and error class names only (`err instanceof Error ? err.name : "error"`).
- "Today" is `todayFor(profile.timezone ?? "UTC", now)`. Step dates with `addDays`, never `Date#setDate`.
- macOS: never `sed -i`. Migrations are plain SQL, run **manually by the owner**; agents never run them.
- Commit after each task with the message given. End every commit message with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Risk classes:** tasks marked **risky glue** get a review by a stronger model before the next task starts (A1-A7, B2, B3, B4, B5, and item C3 of the C batch). Tasks marked **mechanical** get the normal spec/quality review.

## Rulings (decisions with defaults; OWNER DECISION items list the alternatives)

**Owner decisions in this plan:** A6 (acknowledgement), A2 (exertion downgrade), B2 (ladder policy), C3 (health-item expiry), B4 (the `unverified` state). The plan builds the recommended default for each.

1. **A1 load window:** load inactive items with `updated_at >= date - (illnessReturnDays + 1)`. The extra day covers the UTC timestamp vs local date. Only the effects and conflict computations see inactive items. The coach notebook text, FTP-test detection and the red-flag tier keep using active items only.
2. **A2 exertion rule — OWNER DECISION.**
   - What it does: "hard/difficult to breathe", "could barely breathe" and the German "Herz hat gerast" become a **check-in** instead of a stop.
   - When: only if the sentence names a just-finished hard bout (interval, rep, sprint, climb, threshold, VO2, "last set/km/lap", Intervall, Sprint, Berg/Anstieg, Vollgas) and has none of these:
     - a rest marker (at rest, last night, in bed …);
     - a recency marker (today, this morning, an hour ago …);
     - a red-flag qualifier (`even|easy|worse|never|like this|so bad|schlimmer|sogar|leicht`).
   - "effort", "tempo", "race" and "hill(s)" are not exertion words (too vague).
   - This is a bounded loosening of the old stop. The default is the tighter variant above.
   - Alternatives: no downgrade at all (always a stop; more false stops on interval reports), or the broader word list.
   - Everything else that is new is a stop. A `never`/`nie` negation is void when the sentence marks novelty ("like this", "before", "such", "so starke"). Bare auxiliary negations ("didn't", "haven't", "nicht") count only when they sit **immediately** before the phrase.
3. **A3 scope:** fall back on **any** coach error only in the daily run, and only when `intent === "safety"` or the day has limits. Athlete-initiated routes (`/generate`, regenerate) and replan keep surfacing errors, so the athlete is never handed a silent fallback.
   - Physiological red flags now run **before** the recovery agent: they need only the logs and today.
   - If the recovery agent fails, the daily run continues with a deterministic recovery of readiness `low` (no hard intensity). It does **not** insert `daily_analyses`, so the next run (the cron catch-up or a manual run) retries the analysis.
4. **A4 step bands (PLACEHOLDERS pending coach review):** a structure step counts as moderate/hard at FTP-% ≥ 76/91, Pace-% ≥ 88/95, LTHR-% ≥ 90/95, HR-% ≥ 82/90, or Z3/Z4+. Absolute watts and absolute pace cannot be classified without the athlete's thresholds and are ignored (the label and `phases` are still checked). Duration = max(label, sum of phases, structure total).
5. **A5 identity words (decided):** for a **loosening** change, a quote must share a *specific* word with the item. Loosening changes are: resolve, lower severity, trend away from `worse`, setting or moving `endsOn` earlier, moving `startsOn` later, removing or changing effects or tags, and editing the summary. Tightening-only patches (higher severity, trend `worse`, added effects/tags) keep the old tie, where any content word counts. Generic words do not count: kind/subtype names, sports, sides, "pain/hurt/sick/fine/better/again" (EN/DE). If an item has no specific word at all (e.g. a calendar marker named "Sick"), the LLM can no longer relax it; the athlete clears it on /notebook or in Intervals.
   - **Known limit:** a German quote cannot tie to an English summary ("Knie" vs "knee"), and the reverse. The athlete must clear such items on /notebook.
6. **A6 acknowledgement — OWNER DECISION.** Default: after the athlete clears a *physiological* hard flag, no red-flag item (soft or hard) is re-added for `redflag.ack_days` = 3 days, as long as today's markers are not worse than on the clear day (resting HR not more than 2 bpm higher, HRV not more than 10% lower). If either marker is missing, the markers count as not comparable and the flag is re-added. Symptom flags (chat stop) are never acknowledged this way. All three keys are `lower_is_safer`, so a setting can only shorten the window or tighten the margins. Setting `ack_days` to 0 restores today's behaviour (re-add every morning).
   - The clear day is the athlete's **local** date: `todayFor(profile.timezone, resolvedAt)`.
   - The bound applies **per clear**: an athlete who re-clears the flag every 4th morning keeps it away while the markers stay flat. This is visible on /notebook and accepted.
   - Alternative: keep re-adding and only change the wording.
7. **A7 decided:** do the re-plan, not just a wording change. It is deterministic (no LLM): if today's prescription exists and is not rest, replace it with **rest** through `savePrescription(intent "safety", source "safety_stop")`, then reconcile Intervals before the stream closes.
   - The Intervals step is raced against 5 s. On timeout the outcome is `replaced_sync_pending`, and the row stays `provider_sync_pending` for the cron to retry.
   - The notice states exactly what happened (replaced / calendar pending / could not change it). It promises only what stays true after the morning cron: the cron may turn an unlocked rest row into an **easy** session (`planDailyWrite` regenerates unlocked rows for today), so the notice says "today's workout is now rest, and until you are cleared any plan will be easy at most". Why this is safe enough for one task: it uses no model, it is a single write through the one write path with an existing intent, and rest is the strictest content. **Needs migration** `post_review_rx_source.sql` (a new `source` value). Until the owner applies it, the write fails and the notice truthfully says today's workout could not be changed. Future days that are already prescribed are replaced by the next cron through `planDailyWrite` (safety intent), as today.
8. **B2 ladder policy — OWNER DECISION.** Default:
   - The target is anchored on the **best work minutes the athlete achieved** in the 28-day window, each session **capped at its own prescribed work** (fallback: median prescribed). A lower target therefore never feeds back into the next one, and an overshoot (a race, extra surges) cannot anchor the target at max × 1.12 for 28 days.
   - **Accepted limit:** run-only athletes without power, or any athlete without an FTP, are "unmeasured" (B3) and **hold** forever. Their ladder only regresses (RPE, tired miss, two misses, interruption) and never advances automatically.
   - **Regress** on any RPE ≥ 9 key session, a miss with reason `tired`, ≥ 2 unexcused misses, or an interruption.
   - A single miss with no reason or `other` → **hold**.
   - `interrupted()` counts pain only at stop severity, when worse, or when the item has a restrictive effect. Illness is unchanged.
   - Alternatives: keep the median of prescribed with a cap of one step per 14 days; or regress on any miss.
9. **B3:** an unmeasurable key session (no power efforts or no FTP) is "no evidence": it is excluded from the ratio, never counted as a failure. The ladder loads WORK intervals ≥ 20 s. Adherence matching, the FTP check and the Phase 4 shortfall (`reviewDeps.ts:189`) keep the ≥ 120 s filter through `forAdherence`. Phase 4 semantics therefore do not change.
10. **B4 `unverified` state — OWNER DECISION.**
    - When it applies: the activity has no IF, there is no structure score, the prescription is moderate/hard, and duration alone would make it a `match` or `probable`.
    - What it means: the day is `unverified`, which is neither done nor missed.
    - It appears in the tap list with the activity as a candidate. Tapping "I did something else" (did_differently) makes it `done_manual`. Another reason makes it `excused` or `missed` as usual.
    - Consumers:
      - adherence rates: excluded from `due`;
      - ladder: no evidence, like `pending`; it does **not** count toward `REGRESS_MISSES`;
      - week funnel: excluded from the denominator and from `missedCommitted`; reported as its own count;
      - weekday profile: excluded.
    - Effect on Phase 4: week reviews show fewer "done" sessions for unpowered hard sessions until they are tapped, without counting them as missed.
    - Alternatives: label only (keep `done_estimated`, buys nothing but a log line), or count as `missed` (lowers adherence and can regress the ladder).
11. **B5:**
    - An extractor `add` is a near-duplicate when an active extractor item has the same thread, the same source-message time (the batch's last athlete message, so it is shared by every add in the batch), the same kind, subtype and sport, **and** at least one shared A5 identity word. "Achilles pain" is not a duplicate of "knee pain".
    - After **any** failure (partial or total), the watermark **holds** so no health fact is lost. The retry re-proposes the failed ops; the applied ones are rejected as duplicates.
    - Once the batch's oldest message is 48 h old, the watermark advances and the skipped message count is logged. The messages stay in `chat_messages`.
12. **C3 expiry — OWNER DECISION.** Default: health items created by `system`, `intervals_calendar` or `ui` expire `illnessReturnDays` days after their `endsOn`. Health items from chat/extractor and open-ended items (every hard red flag) never expire. Alternative: expire only `red_flag_soft` and calendar items.

## File Structure
- Modify `agents/notebook/effects.ts` (+test), `agents/notebook/store.ts`, `agents/planning/athleteContext.ts`, `agents/tools/recordAthleteFact.ts`; create `agents/planning/planningLoad.test.ts` (source guard). — A1
- Modify `agents/safety/symptoms.ts` (+test). — A2
- Modify `agents/prescriptions/fallback.ts` (+test), `agents/recovery/fallback.ts` (new, pure, +test), `agents/coach/agent.ts`, `agents/daily.ts`. — A3
- Create `utils/sport.ts` (+test); modify `agents/prescriptions/constraints.ts` (+test), `validate.ts`, `decide.ts`, `prescriptionDeps.ts`, `agents/notebook/conflicts.ts`. — A4
- Modify `agents/notebook/ops.ts` (+test). — A5
- Modify `agents/safety/redFlags.ts` (+test), `redFlagRunner.ts`, `settings/thresholds.ts` (+test), `agents/daily.ts`. — A6
- Create `agents/safety/stopRx.ts` (+test), `agents/safety/stopRxRunner.ts`, `db/migrations/post_review_rx_source.sql`; modify `stopNotice.ts` (+test), `api/routes/chat.ts`, `prescriptions/decide.ts`, `prescriptions/trace.ts`. — A7
- Modify `agents/progression/progressLogic.ts` (+test), `progressData.ts`, `data/processors/adherence.ts` (+test), `api/routes/adherence.ts`. — B1
- Modify `agents/progression/progression.ts` (+test), `progressLogic.ts` (+test), `progressData.ts`. — B2
- Modify `agents/progression/progressLogic.ts` (+test), `progressData.ts`, `agents/review/reviewDeps.ts`. — B3
- Modify `data/processors/sessionMatch.ts` (+test), `data/processors/adherence.ts` (+test), `data/processors/weekFunnel.ts` (+test), `agents/progression/progression.ts` (+test), frontend `messages/en.json`. — B4
- Create `agents/notebook/extractionPolicy.ts` (+test); modify `ops.ts` (+test), `extractionRunner.ts`. — B5
- C batch: `agents/daily.ts`, `agents/tools/regenerateWorkout.ts`, `agents/notebook/ops.ts` + `store.ts`, `data/processors/adherence.ts`, `agents/progression/progressData.ts`, `api/routes/adherence.ts`, frontend `dashboard/page.tsx` + `messages/en.json`, `agents/progression/progressContext.ts`, `data/intervals/calendarIngest.ts`, `agents/notebook/extractor.fixtures.test.ts` (+ tests).
- Final: `docs/superpowers/next-steps.md`, `apps/backend/ARCHITECTURE.md`.

---

## Group A — safety

### Task A1: Illness return ramp reaches the planner and the conflict check — **risky glue**

**Files:** Modify `agents/notebook/effects.ts`, `agents/notebook/effects.test.ts`, `agents/notebook/store.ts`, `agents/planning/athleteContext.ts`, `agents/tools/recordAthleteFact.ts`. Create `agents/planning/planningLoad.test.ts`.

**Interfaces:**
```ts
// effects.ts (pure)
export function rampLoadSince(date: string, th: Pick<EffectThresholds, "illnessReturnDays">): string;
// store.ts (glue)
export async function loadPlanningNotebook(athleteId: string, date: string, th: EffectThresholds): Promise<NotebookItem[]>;
```

- [ ] **Step 1: Failing tests.** In `effects.test.ts` add:
```ts
import { applicableItems, rampLoadSince, resolveDayEffects, excusedDates, type EffectThresholds } from "./effects.js";

describe("rampLoadSince + the planning load window", () => {
  it("reaches back illnessReturnDays + 1 so a just-resolved illness is loaded", () => {
    expect(rampLoadSince("2026-12-10", th)).toBe("2026-12-06");
  });
  it("an illness resolved yesterday still ramps when loaded through the window (DB filter simulated)", () => {
    const flu = item({ id: "f", kind: "health", subtype: "illness", tags: ["illness"], status: "resolved", startsOn: "2026-12-05", resolvedAt: "2026-12-09T18:00:00Z", updatedAt: "2026-12-09T18:00:00Z" });
    const since = rampLoadSince("2026-12-10", th);
    // what loadNotebook(…, { includeInactiveSince }) returns: active OR updated_at >= since
    const loaded = [flu].filter((i) => i.status === "active" || i.updatedAt.slice(0, 10) >= since);
    const fx = resolveDayEffects(loaded, "2026-12-10", th);
    expect(fx.noIntensity).toEqual(["moderate", "hard"]);
    expect(fx.durationFractionCap).toBe(0.6);
  });
});
```
Create `agents/planning/planningLoad.test.ts` (a guard: the bug was in glue that unit tests cannot load):
```ts
// Guard: planning glue must load the notebook through loadPlanningNotebook (active + recently inactive), never active-only.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("planning glue loads recently resolved items (illness return ramp)", () => {
  it("athleteContext uses loadPlanningNotebook and never an active-only loadNotebook", () => {
    const s = src("agents/planning/athleteContext.ts");
    expect(s).toContain("loadPlanningNotebook(");
    expect(s).not.toMatch(/loadNotebook\(/);
  });
  it("recordAthleteFact computes conflicts from loadPlanningNotebook", () => {
    expect(src("agents/tools/recordAthleteFact.ts")).toContain("loadPlanningNotebook(");
  });
});
```
- [ ] **Step 2:** `pnpm test agents/notebook/effects.test.ts agents/planning/planningLoad.test.ts` → FAIL (`rampLoadSince` missing; guard fails).
- [ ] **Step 3: Implement.** `effects.ts`:
```ts
/** First date whose resolved/expired items can still shape `date` (the illness return ramp); +1 day absorbs UTC timestamps vs local dates. */
export function rampLoadSince(date: string, th: Pick<EffectThresholds, "illnessReturnDays">): string {
  return addDays(date, -(Math.max(0, Math.ceil(th.illnessReturnDays)) + 1));
}
```
`store.ts` (import `rampLoadSince` and the `EffectThresholds` type from `./effects.js`):
```ts
/** Items that can shape a plan for `date`: active ones plus those resolved/expired recently enough to drive the illness return ramp. */
export async function loadPlanningNotebook(athleteId: string, date: string, th: EffectThresholds): Promise<NotebookItem[]> {
  return loadNotebook(athleteId, { includeInactiveSince: rampLoadSince(date, th) });
}
```
`athleteContext.ts`: replace the `Promise.all` block and the `composeDayContext` line:
```ts
  const [th, tail] = await Promise.all([loadEffectThresholds(athleteId), loadChatTail(athleteId).catch(() => null)]);
  // Recently resolved/expired items only feed the effects (illness return ramp); everything shown or counted uses active items.
  const all = await loadPlanningNotebook(athleteId, date, th);
  const items = all.filter((i) => i.status === "active");
  const day = composeDayContext(all, th, date, readiness, todayMaxMin);
```
Update the import to `import { loadEffectThresholds, loadPlanningNotebook } from "../notebook/store.js";`. The rest of the function keeps using `items`, which stays active-only.
`recordAthleteFact.ts` (conflict block): load the thresholds first, then the planning notebook:
```ts
        const [prescribed, th] = await Promise.all([
          loadPrescribedWorkouts(athleteId, { from: today, to: addDays(today, 14) }),
          loadEffectThresholds(athleteId),
        ]);
        const after = await loadPlanningNotebook(athleteId, today, th);
```
and import `loadPlanningNotebook`. The first `loadNotebook(athleteId)` at l.63 (ref mapping) stays active-only.
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit` pass.
- [ ] **Step 5:** Commit `fix(planning): load recently resolved items so the illness return ramp applies (planner and conflicts)`.

### Task A2: Symptom detector misses and false stops — **risky glue** (exertion rule: OWNER DECISION, Ruling 2)

**Files:** Modify `agents/safety/symptoms.ts`, `agents/safety/symptoms.test.ts`.

**Interfaces:** unchanged: `detectSymptoms(text): { level: "stop" | "checkin" | null; matched: string | null }`.

- [ ] **Step 1: Failing tests.** Append to `symptoms.test.ts` (all existing tests stay unchanged and must still pass):
```ts
  it("stops on the reviewers' missed recent symptoms (F)", () => {
    for (const t of [
      "I've never had chest pain like this before", "Never felt chest pressure like this, started an hour ago", "I never had such chest pain",
      "My chest felt tight this morning", "chest was tight", "I couldn't breathe last night", "couldn't catch my breath", "my left arm hurts",
      "Ich hatte heute Schmerz in der Brust", "Die Brust tat weh", "Mein Herz hat gerast", "bin heute zusammengebrochen", "noch nie so starke Brustschmerzen gehabt",
      "it was hard to breathe last night", "hard to breathe while sitting on the sofa",
      "could barely breathe last night", "my chest felt heavy", "heavy chest since lunch", "Ich konnte nicht atmen", "ich bekam kaum Luft",
    ]) expect(detectSymptoms(t).level, t).toBe("stop");
  });
  it("the exertion downgrade is narrow: recency, red-flag qualifiers and vague words keep the stop (I, OWNER DECISION)", () => {
    for (const t of [
      "the last interval today was hard to breathe", "the last interval was hard to breathe even though it was easy", "hard to breathe on the climb, worse than ever",
      "never been that hard to breathe on a sprint", "it was hard to breathe during the race", "hard to breathe on the tempo effort", "hard to breathe on the hills",
    ]) expect(detectSymptoms(t).level, t).toBe("stop");
  });
  it("does not stop on the reviewers' false positives (G)", () => {
    expect(detectSymptoms("I collapsed on the sofa after the long ride").level).toBeNull();
    expect(detectSymptoms("I didn't faint").level).toBeNull();
    expect(detectSymptoms("ich bin nicht ohnmächtig geworden").level).toBeNull();
    expect(detectSymptoms("the last interval was hard to breathe").level).toBe("checkin");
    expect(detectSymptoms("could barely breathe on the last sprint").level).toBe("checkin");
    expect(detectSymptoms("mein Herz hat beim Sprint gerast").level).toBe("checkin");
  });
  it("keeps the old negation behaviour where there is no novelty marker (H)", () => {
    expect(detectSymptoms("I never had chest pain").level).toBeNull();
    expect(detectSymptoms("I didn't expect chest pain on an easy run").level).toBe("stop"); // a bare auxiliary only negates when adjacent
    expect(detectSymptoms("I almost collapsed").level).toBe("stop");
  });
```
- [ ] **Step 2:** `pnpm test agents/safety/symptoms.test.ts` → FAIL.
- [ ] **Step 3: Implement** in `symptoms.ts`:
  - In `STOP`, replace the chest, arm, consciousness, breathing and German groups with:
```ts
  // chest
  /chest (pain|pressure|tightness|heaviness|hurts?|hurting|discomfort|ache[ds]?)/i, /chest (?:is|was|feels|felt|gets|got|went|has been)(?: \w+){0,2} (?:tight|heavy)/i,
  /\b(?:tight|heavy) chest\b/i, /pain in (my )?chest/i, /(pain|pressure|tightness|squeezing) (in|on) (my |the )?(left )?chest/i,
  // arm / jaw
  /pain (in|down) (my )?(left )?arm/i, /\bleft arm (?:hurts?|hurting|aches?|ached|is numb|went numb|feels numb|is tingling)/i, /\bjaw pain\b/i,
  // consciousness (collapsing onto furniture after a session is tiredness, not syncope)
  /\b(faint(ed|ing)?|passed out|blacked out)\b/i, /\bblack(ed)? ?out\b/i, /\bblackout\b/i,
  /\bcollaps\w*\b(?! (?:on|onto|into|in) (?:the |my |our )?(?:sofa|couch|bed)\b)/i, /lost consciousness/i, /\bpass(ing)? out\b/i,
  // (heart patterns unchanged)
  // breathing
  /(can'?t|cannot|couldn'?t|could not|struggl\w+ to|unable to) breathe/i, /(can'?t|cannot|couldn'?t|could not|unable to) (catch my breath|get (any )?air)/i,
  /(trouble|difficulty) (to )?breath(e|ing)/i,
  // German
  /brustschmerz\w*/i, /schmerz(en)? in (der|meiner) brust/i, /brust (tut|tat|schmerzt\w*)/i, /(druck|enge|stechen) (in|auf) (der|meiner) brust/i, /brustenge/i,
  /kollabiert/i, /zusammengebrochen/i, /zusammenbruch/i, /bewusstlos/i, /herzklopfen/i, /luftnot/i, /keine luft/i, /kaum (?:noch )?luft/i,
  /(?:konnte|kann|könnte)(?: \w+){0,2} (?:nicht|kaum) (?:mehr )?atmen/i, /schwarz vor (den )?augen/i,
  /ohnm[aä]cht\w*/i, /herzrasen/i, /herzstolpern/i, /atemnot/i,
```
  - Add a group that is a stop, or a check-in when the sentence names exertion and no rest:
```ts
// OWNER DECISION (Ruling 2): breathlessness / a racing heart right after a named hard bout is a check-in, not a stop.
// Narrow on purpose: any rest/recency marker or red-flag qualifier in the sentence keeps the stop.
const EXERTIONAL = [/(hard|difficult) (to )?breath(e|ing)/i, /(?:could|can|couldn'?t) barely breathe/i, /herz (?:rast|raste|hat(?: \w+){0,3} gerast)/i];
const EXERTION = /\b(?:intervals?|reps?|repeats?|sprints?|sprinting|climb\w*|threshold|vo2\w*|all[- ]out|last (?:one|set|km|mile|lap)|intervall\w*|sprint\w*|berg\w*|anstieg\w*|vollgas)\b/i;
const AT_REST = /\b(?:at rest|resting|while (?:sitting|lying|resting)|in bed|lying down|sitting|last night|at night|asleep|in ruhe|im liegen|im sitzen|nachts)\b/i;
const RED_QUALIFIER = /\b(?:even|easy|worse|never|like this|so bad|schlimmer|sogar|leicht\w*)\b/i;
```
  - Add `RECENT` alternatives: `this (?:afternoon|evening)|(?:an? |\d+ )(?:hours?|minutes?) ago`.
  - Negation: capture the negator, add adjacent bare auxiliaries, and void `never`/`nie` on novelty:
```ts
const NEGATION = new RegExp(`(?:^|[^\\p{L}])(${NEGATOR})(?![\\p{L}])[^.!?]{0,12}$`, "iu");
// Bare auxiliaries negate only when they sit right before the phrase ("I didn't faint"), never across words ("didn't expect chest pain").
const BARE_NEG = /(?:^|[^\p{L}])(didn'?t|did not|haven'?t|have not|hasn'?t|has not|wasn'?t|was not|nicht)\s+$/iu;
// "never had chest pain like this (before)" reports a NEW symptom: a never/nie negation is void with a novelty marker.
const NOVELTY_AFTER = /\b(?:like (?:this|that|it|today|now)|before|this bad|so bad|until (?:now|today)|bis (?:jetzt|heute)|wie (?:jetzt|heute|diesmal|gerade))\b/i;
const NOVELTY_BETWEEN = /\b(?:so|solche\w*|such|this|that)\b/i;

function negator(before: string): { word: string; tail: string } | null {
  let win = before;
  let cut = -1;
  let m: RegExpExecArray | null;
  WINDOW_CUT.lastIndex = 0;
  while ((m = WINDOW_CUT.exec(win))) cut = m.index + m[0].length;
  if (cut >= 0) win = win.slice(cut);
  const hit = NEGATION.exec(win) ?? BARE_NEG.exec(win);
  if (!hit) return null;
  const word = hit[1].toLowerCase();
  return { word, tail: win.slice(win.toLowerCase().lastIndexOf(word) + word.length) };
}
```
  - In `scan`, replace the `negated:` line:
```ts
      const after = text.slice(idx + m[0].length, end);
      const neg = negator(text.slice(Math.max(start, idx - 40), idx));
      const novel = !!neg && /^(?:never|nie)$/.test(neg.word) && (NOVELTY_AFTER.test(after) || NOVELTY_BETWEEN.test(neg.tail));
      hits.push({ phrase: m[0], negated: !!neg && !novel, past: DISTANT.test(sentence) && !RECENT.test(sentence), exertional: EXERTION.test(sentence) && !AT_REST.test(sentence) && !RECENT.test(sentence) && !RED_QUALIFIER.test(sentence) });
```
   Add `exertional: boolean` to `Hit`.
  - `detectSymptoms`: scan `EXERTIONAL` too. A non-negated, non-past exertional hit with `exertional === false` is a stop. With `exertional === true` it is a check-in:
```ts
  const stops = [...scan(t, STOP), ...scan(t, EXERTIONAL).filter((h) => !h.exertional)].filter((h) => !h.negated);
  ...
  const soft = [...scan(t, EXERTIONAL).filter((h) => h.exertional), ...scan(t, CHECKIN)].find((h) => !h.negated);
```
  - Update the header comment: "A stop is suppressed only by a negation right before the phrase (a never/nie negation is void when the sentence marks the symptom as new), by an explicit 'long ago' marker, or, for breathlessness/racing heart, by a just-finished hard bout named in the same sentence with no rest/recency marker and no red-flag qualifier (→ check-in; OWNER DECISION)."
- [ ] **Step 4:** `pnpm test` (the whole of `symptoms.test.ts` must pass, old tests included) + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `fix(safety): symptom detector catches past-tense/new/German phrasings; no stop for sofa collapse, exertional breathlessness or "didn't faint"`.

### Task A3: A due safety replacement never depends on an LLM (recovery or coach) — **risky glue**

**Files:** Modify `agents/prescriptions/fallback.ts`, `agents/prescriptions/fallback.test.ts`, `agents/coach/agent.ts`, `agents/daily.ts`. Create `agents/recovery/fallback.ts`, `agents/recovery/fallback.test.ts`.

**Interfaces:**
```ts
export function hasLimits(c: DayConstraints): boolean;
export function shouldUseFallback(err: unknown, opts: { constraints?: DayConstraints; anyError: boolean }): boolean;
// runCoachAgent params gain: fallbackOnAnyError?: boolean
// agents/recovery/fallback.ts (pure)
export function fallbackRecovery(): RecoveryOutput; // readiness "low", confidence 0, flags ["recovery analysis unavailable"]
```

- [ ] **Step 0: Failing test** `agents/recovery/fallback.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { fallbackRecovery } from "./fallback.js";
import { RecoveryOutputSchema } from "./schema.js";
import { constraintsFromReadiness } from "../prescriptions/constraints.js";
describe("fallbackRecovery", () => {
  it("is a schema-valid, conservative readiness that bans hard intensity", () => {
    const r = fallbackRecovery();
    expect(RecoveryOutputSchema.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({ readiness: "low", confidence: 0 });
    expect(constraintsFromReadiness(r.readiness).noIntensity).toEqual(["hard"]);
  });
});
```
Implement:
```ts
// apps/backend/agents/recovery/fallback.ts
// Pure: the recovery stand-in when the recovery LLM fails. Conservative (no hard intensity) and never stored, so a later run retries.
import type { RecoveryOutput } from "./schema.js";
export function fallbackRecovery(): RecoveryOutput {
  return {
    readiness: "low", confidence: 0, flags: ["recovery analysis unavailable"],
    summary: "The recovery analysis is unavailable right now, so today is planned conservatively.",
    yesterdayImpact: "Not assessed (analysis unavailable).",
    trainingImplication: "No hard intensity today until the analysis is available again.",
    recommendation: "Prescribe an easy session within the day's limits.",
  };
}
```
Then make these changes in `daily.ts`:
  - **(a)** Move `const redFlag = await runPhysioRedFlags(athleteId, logs, today);` (l.266) to just above the "Recovery Agent" block (l.225). It needs only `logs` and `today`, and it never throws.
  - **(b)** Declare `let recoveryFailed = false;` next to `let recovery: RecoveryOutput;`, before `if (existingAnalysis)`. Then wrap the recovery call in the `else` branch:
```ts
    try {
      recovery = await runRecoveryAgent(/* unchanged args */);
    } catch (err) {
      console.warn("[daily] Recovery agent failed; planning with conservative readiness:", err instanceof Error ? err.name : "error");
      recovery = fallbackRecovery();
      recoveryFailed = true;
    }
    if (!recoveryFailed) {
      await db.from("daily_analyses").insert({ /* unchanged */ });
    }
```
     `recovery` keeps its `let recovery: RecoveryOutput;` declaration. No `daily_analyses` row means the next run (cron catch-up, or a manual or forced run) re-runs the analysis, because the idempotency check at l.123 only skips when a row exists.
  - **(c)** Pass `fallbackOnAnyError: recoveryFailed || plan.intent === "safety" || hasLimits(constraints)` to the coach. With readiness `low`, `hasLimits` is already true, but the explicit flag documents the intent.
  - **(d)** `memorySummary` storage: skip it when `recoveryFailed` (the text would be a stand-in).

  **No unit test for (a)-(d):** this is `daily.ts` glue. Add to `planningLoad.test.ts` (A1's guard) a source check that the red flags run before the recovery agent:
```ts
  it("daily runs physiological red flags before the recovery LLM and catches its failure", () => {
    const s = src("agents/daily.ts");
    expect(s.indexOf("runPhysioRedFlags(athleteId")).toBeLessThan(s.indexOf("await runRecoveryAgent("));
    expect(s).toContain("fallbackRecovery()");
  });
```

- [ ] **Step 1: Failing tests** in `fallback.test.ts`:
```ts
import { hasLimits, safeFallbackPrescription, shouldUseFallback } from "./fallback.js";

describe("shouldUseFallback", () => {
  const svErr = Object.assign(new Error("x"), { name: "StructuredValidationError" });
  const net = new Error("503 upstream");
  const free = constraintsFromReadiness("high");
  const low = constraintsFromReadiness("low");
  it("always falls back on a validation failure when constraints exist", () => {
    expect(shouldUseFallback(svErr, { constraints: free, anyError: false })).toBe(true);
    expect(shouldUseFallback(svErr, { constraints: undefined, anyError: true })).toBe(false);
  });
  it("falls back on any other error only when the caller asks (daily: safety intent or limits)", () => {
    expect(shouldUseFallback(net, { constraints: low, anyError: false })).toBe(false);
    expect(shouldUseFallback(net, { constraints: low, anyError: true })).toBe(true);
    expect(shouldUseFallback("weird", { constraints: low, anyError: true })).toBe(true);
  });
  it("hasLimits is true only when the day restricts something", () => {
    expect(hasLimits(free)).toBe(false);
    expect(hasLimits(low)).toBe(true);
    expect(hasLimits({ ...free, avoidSports: ["run"] })).toBe(true);
    expect(hasLimits({ ...free, sportRestrictions: { run: ["hard"] } })).toBe(true);
    expect(hasLimits({ ...free, maxDurationMin: 30 })).toBe(true);
  });
});
```
- [ ] **Step 2:** FAIL (exports missing).
- [ ] **Step 3: Implement.** `fallback.ts`:
```ts
/** The day restricts something (rest, a cap, banned intensity, a sport rule). */
export function hasLimits(c: DayConstraints): boolean {
  return c.restOnly || c.maxDurationMin !== null || c.noIntensity.length > 0 || c.avoidSports.length > 0 || Object.keys(c.sportRestrictions).length > 0;
}

/**
 * Use the deterministic safe prescription instead of failing? Always after the model could not satisfy the validator;
 * on any other error (provider 5xx, malformed JSON) only when the caller says a safe plan is needed regardless.
 * Matched by name so this pure file does not import the LLM adapter.
 */
export function shouldUseFallback(err: unknown, opts: { constraints?: DayConstraints; anyError: boolean }): boolean {
  if (!opts.constraints) return false;
  if (err instanceof Error && err.name === "StructuredValidationError") return true;
  return opts.anyError;
}
```
`coach/agent.ts`: add `fallbackOnAnyError?: boolean;` to params; replace the catch body:
```ts
  } catch (err) {
    if (shouldUseFallback(err, { constraints: params.constraints, anyError: params.fallbackOnAnyError ?? false })) {
      console.warn(`[coach] ${err instanceof Error ? err.name : "error"}; using the safe fallback`); // class only, never model text
      params.onFallback?.();
      return safeFallbackPrescription(params.constraints!, params.profile.disciplines?.[0] ?? null);
    }
    throw err;
  }
```
Drop the now-unused `StructuredValidationError` import. `daily.ts` (`runCoachAgent` call in `runDailyAnalysis`): add `fallbackOnAnyError: recoveryFailed || plan.intent === "safety" || hasLimits(constraints),` (see Step 0 (c)) and import `hasLimits` from `./prescriptions/fallback.js`. Do not change replan, regenerate or `/generate` (Ruling 3).
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `fix(daily): red flags before the recovery LLM; conservative recovery on its failure (not stored); safe prescription on any coach error when a safety replacement is due or limits apply`.

### Task A4: The validator checks what gets pushed, and sport names are normalised — **risky glue**

**Files:** Create `utils/sport.ts`, `utils/sport.test.ts`. Modify `agents/prescriptions/constraints.ts`, `constraints.test.ts`, `validate.ts`, `fallback.test.ts`, `decide.ts`, `prescriptionDeps.ts`, `agents/notebook/conflicts.ts`, `agents/notebook/noOwnerLiterals.test.ts` (add `"utils/sport.ts"` to `TARGETS`).

**Interfaces:**
```ts
// utils/sport.ts
export function canonicalSport(s: string | null | undefined): string | null; // run | bike | swim | strength | <lowercased input>
// constraints.ts
export interface RxForCheck { sport: string | null; durationMin: number | null; intensity: string | null; structure?: string | null; phases?: { durationMin: number; intensityPct: number }[] | null }
export function structureLevel(structure: string | null | undefined): "easy" | "moderate" | "hard" | null;
export function structureMinutes(structure: string | null | undefined): number | null;
export function violations(rx: RxForCheck, c: DayConstraints): string[];
// decide.ts ExistingRx gains: structure?: string | null; phases?: { durationMin: number; intensityPct: number }[] | null;
```

- [ ] **Step 1: Failing tests.** `utils/sport.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { canonicalSport } from "./sport.js";
describe("canonicalSport", () => {
  it.each([["Run", "run"], ["running", "run"], ["TrailRun", "run"], ["VirtualRun", "run"], ["Ride", "bike"], ["VirtualRide", "bike"], ["cycling", "bike"], ["bike", "bike"],
    ["Swim", "swim"], ["OpenWaterSwim", "swim"], ["WeightTraining", "strength"], ["strength", "strength"], ["rest", "rest"], ["Rowing", "rowing"]])("%s → %s", (a, b) => expect(canonicalSport(a)).toBe(b));
  it("keeps null/empty as null", () => { expect(canonicalSport(null)).toBeNull(); expect(canonicalSport("  ")).toBeNull(); });
});
```
In `constraints.test.ts` add:
```ts
import { constraintsFromReadiness, structureLevel, structureMinutes, violations } from "./constraints.js";

describe("violations: what gets pushed", () => {
  const stop = { ...constraintsFromReadiness("high"), noIntensity: ["moderate", "hard"] as ("moderate" | "hard")[] };
  it("rejects a hard structure under an easy label", () => {
    expect(violations({ sport: "bike", durationMin: 60, intensity: "easy", structure: "- 15m 60%\n\n5x\n- 4m 120%\n- 3m 50%\n\n- 10m 55%" }, stop).join(";")).toMatch(/structure is hard/);
    expect(violations({ sport: "run", durationMin: 50, intensity: "easy", structure: "-10m 75-80% Pace\n4x\n-8m 95-100% Pace\n-2m 70% Pace" }, stop)).not.toEqual([]);
    expect(violations({ sport: "bike", durationMin: 60, intensity: "easy", phases: [{ durationMin: 20, intensityPct: 112 }] }, stop)).not.toEqual([]);
  });
  it("accepts a genuinely easy structure (fallback shapes, HR-based)", () => {
    for (const structure of ["- 45m 60%", "- 45m 70% Pace", "- 45m Z2", "-10m 60-70% LTHR\n-40m 65-75% LTHR", "-15m 55-65% HR"])
      expect(violations({ sport: "bike", durationMin: 45, intensity: "easy", structure }, stop), structure).toEqual([]);
  });
  it("uses the longest of label, phases and structure for the cap", () => {
    const c = { ...constraintsFromReadiness("high"), maxDurationMin: 45 };
    expect(violations({ sport: "bike", durationMin: 40, intensity: "easy", structure: "- 15m 60%\n4x\n- 8m 65%\n- 2m 55%\n\n- 10m 60%" }, c)).toEqual(["65 min exceeds the 45 min cap"]);
    expect(violations({ sport: "bike", durationMin: 40, intensity: "easy", phases: [{ durationMin: 30, intensityPct: 60 }, { durationMin: 20, intensityPct: 60 }] }, c)).toEqual(["50 min exceeds the 45 min cap"]);
  });
  it("normalises sport names for avoid_sport and sport restrictions", () => {
    const c = { ...constraintsFromReadiness("high"), avoidSports: ["run"], sportRestrictions: { bike: ["hard"] as ("moderate" | "hard")[] } };
    expect(violations({ sport: "Run", durationMin: 30, intensity: "easy" }, c)).toEqual(["Run should be avoided"]);
    expect(violations({ sport: "running", durationMin: 30, intensity: "easy" }, c)).toEqual(["running should be avoided"]);
    expect(violations({ sport: "Ride", durationMin: 30, intensity: "hard" }, c)).toEqual(["hard Ride is not allowed"]);
  });
  it("parses levels and minutes", () => {
    expect(structureLevel("- 10m 82%")).toBe("moderate");
    expect(structureLevel("- 5m 105-110% FTP")).toBe("hard");
    expect(structureLevel("- 4:50-5:10 Pace")).toBeNull(); // absolute pace cannot be classified
    expect(structureMinutes("-15m 75%\n\n4x\n-8m 95%\n-2m 70%\n\n-10m 75%")).toBe(65);
    expect(structureMinutes("- 1h30m 60%")).toBe(90);
    expect(structureMinutes("- 2km Z2")).toBeNull();
  });
});
```
Note: the existing assertion `toEqual(["moderate run is not allowed"])` keeps passing.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.** `utils/sport.ts`:
```ts
// apps/backend/utils/sport.ts
// Pure: one name per sport family, so "Run", "running" and Intervals' "VirtualRide" compare equal to the notebook's "run"/"bike".
export function canonicalSport(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = s.toLowerCase().replace(/[\s_-]+/g, "");
  if (!t) return null;
  if (t.includes("run") || t === "jog" || t === "jogging") return "run";
  if (t.includes("ride") || t.includes("bike") || t.includes("cycl")) return "bike";
  if (t.includes("swim")) return "swim";
  if (t.includes("strength") || t.includes("weight") || t === "gym") return "strength";
  return t;
}
```
`constraints.ts`: add below `constraintsFromReadiness`, and replace `violations`:
```ts
import { canonicalSport } from "../../utils/sport.js";

type Lvl = "rest" | "easy" | "moderate" | "hard";
const LEVELS: Lvl[] = ["rest", "easy", "moderate", "hard"];
const RANK: Record<string, number> = { rest: 0, easy: 1, moderate: 2, hard: 3 };
// PLACEHOLDER bands pending coach review: % at which a step counts as moderate / hard, per Intervals.icu target unit.
const STEP_BANDS: Record<string, [number, number]> = { ftp: [76, 91], pace: [88, 95], lthr: [90, 95], hr: [82, 90] };
const PCT_RE = /(\d{2,3})(?:\s*-\s*(\d{2,3}))?\s*%\s*(ftp|pace|lthr|hr|mmp)?/gi;
const ZONE_RE = /\bz([1-7])\b/gi;
const TIME_TOKEN = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i;
const levelOf = (pct: number, [mod, hard]: [number, number]): Lvl => (pct >= hard ? "hard" : pct >= mod ? "moderate" : "easy");

/** Hardest step of an Intervals.icu workout code (percent targets and zones only; absolute watts/pace are not classifiable). */
export function structureLevel(structure: string | null | undefined): "easy" | "moderate" | "hard" | null {
  if (!structure) return null;
  let r = -1;
  for (const m of structure.matchAll(PCT_RE)) {
    const unit = (m[3] ?? "ftp").toLowerCase();
    r = Math.max(r, RANK[levelOf(Number(m[2] ?? m[1]), STEP_BANDS[unit === "mmp" ? "ftp" : unit])]);
  }
  for (const m of structure.matchAll(ZONE_RE)) r = Math.max(r, Number(m[1]) >= 4 ? 3 : Number(m[1]) === 3 ? 2 : 1);
  return r < 1 ? null : (LEVELS[r] as "easy" | "moderate" | "hard");
}

/** Total minutes of an Intervals.icu workout code ("4x" repeats the following steps until a blank line); null without time steps. */
export function structureMinutes(structure: string | null | undefined): number | null {
  if (!structure) return null;
  let total = 0;
  let mult = 1;
  let found = false;
  for (const raw of structure.split("\n")) {
    const line = raw.trim();
    if (!line) { mult = 1; continue; }
    const rep = /(?:^|\s)(\d+)\s*x$/i.exec(line);
    if (rep) { mult = Number(rep[1]); continue; }
    if (!line.startsWith("-")) { mult = 1; continue; }
    for (const tok of line.slice(1).trim().split(/\s+/)) {
      const t = TIME_TOKEN.exec(tok);
      if (!t || (!t[1] && !t[2] && !t[3])) continue;
      total += mult * (Number(t[1] ?? 0) * 60 + Number(t[2] ?? 0) + Number(t[3] ?? 0) / 60);
      found = true;
      break;
    }
  }
  return found ? Math.round(total) : null;
}

export interface RxForCheck {
  sport: string | null;
  durationMin: number | null;
  intensity: string | null;
  /** The workout code that is pushed to Intervals: its hardest step and total time count too. */
  structure?: string | null;
  phases?: { durationMin: number; intensityPct: number }[] | null;
}

function effectiveLevel(rx: RxForCheck): string | null {
  const phasePct = rx.phases?.length ? Math.max(...rx.phases.map((p) => p.intensityPct)) : null;
  const cands = [rx.intensity, rx.intensity === "rest" ? null : structureLevel(rx.structure), phasePct === null ? null : levelOf(phasePct, STEP_BANDS.ftp)];
  let best: string | null = null;
  for (const l of cands) if (l && (best === null || (RANK[l] ?? 0) > (RANK[best] ?? 0))) best = l;
  return best;
}

function effectiveMinutes(rx: RxForCheck): number | null {
  const phaseSum = rx.phases?.length ? rx.phases.reduce((a, p) => a + p.durationMin, 0) : null;
  const known = [rx.durationMin, phaseSum, structureMinutes(rx.structure)].filter((m): m is number => m !== null);
  return known.length ? Math.max(...known) : null;
}

export function violations(rx: RxForCheck, c: DayConstraints): string[] {
  const out: string[] = [];
  const label = rx.intensity;
  const level = effectiveLevel(rx);
  const minutes = effectiveMinutes(rx);
  const sport = canonicalSport(rx.sport);
  const levels = [...new Set([label, level].filter((l): l is string => !!l))];
  const say = (l: string) => (l === label ? `${l}` : `the workout structure is ${l};`);
  if (c.restOnly && level !== null && level !== "rest") out.push("a rest day is required");
  if (c.maxDurationMin !== null && minutes !== null && minutes > c.maxDurationMin) out.push(`${minutes} min exceeds the ${c.maxDurationMin} min cap`);
  for (const l of levels) if ((c.noIntensity as string[]).includes(l)) out.push(l === label ? `${l} intensity is not allowed` : `${say(l)} ${l} intensity is not allowed`);
  const restricted = new Set(Object.entries(c.sportRestrictions).filter(([s]) => canonicalSport(s) === sport).flatMap(([, l]) => l as string[]));
  for (const l of levels) if (sport && restricted.has(l)) out.push(l === label ? `${l} ${rx.sport} is not allowed` : `${say(l)} ${l} ${rx.sport} is not allowed`);
  if (sport && level !== "rest" && c.avoidSports.some((s) => canonicalSport(s) === sport)) out.push(`${rx.sport} should be avoided`);
  return out;
}
```
`validate.ts`:
```ts
export function validatePrescription(out: Pick<CoachOutput, "sport" | "durationMin" | "intensity" | "workoutStructure" | "phases">, c: DayConstraints): string | null {
  const v = violations({ sport: out.sport, durationMin: out.durationMin, intensity: out.intensity, structure: out.workoutStructure, phases: out.phases }, c);
  return v.length ? v.join("; ") : null;
}
```
`decide.ts` `ExistingRx`: add `structure?: string | null; phases?: { durationMin: number; intensityPct: number }[] | null;`. `prescriptionDeps.loadRow`: add
```ts
        structure: typeof data.structure === "string" ? data.structure : null,
        phases: ((data.agent_output as { phases?: { durationMin: number; intensityPct: number }[] } | null)?.phases ?? null),
```
so a locked row whose structure breaks a new limit triggers the safety replacement. `conflicts.ts`: compare via `canonicalSport` (`avoidSports.some((s) => canonicalSport(s) === canonicalSport(rx.sport))`, and the same for the `sportRestrictions` lookup). In `fallback.test.ts` add an assertion that every fallback passes `validatePrescription` under `{ ...constraintsFromReadiness("high"), noIntensity: ["moderate", "hard"] }` for sports `run`, `bike`, `swim`.
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `fix(prescriptions): validate workout structure/phases and normalise sport names against the day's limits`.

### Task A5: Evidence for loosening must name the item, not a generic word — **risky glue** (Ruling 5)

**Files:** Modify `agents/notebook/ops.ts`, `agents/notebook/ops.test.ts`.

**Interfaces:**
```ts
export function evidenceTiedToItem(evidence: string | null | undefined, item: Pick<NotebookItem, "summary" | "tags" | "sport" | "subtype">, opts?: { strict?: boolean }): boolean; // strict defaults to true
export function isLoosening(original: NotebookItem, patch: NotebookItemPatch): boolean;
```
The strict (identity-word) tie is used for resolves and loosening patches. A tightening-only patch uses `strict: false`, which is the old content-word tie.

- [ ] **Step 1: Failing tests** in `ops.test.ts`, block `evidenceTiedToItem / isHealthLike`:
```ts
  it("generic words (subtype, sport, side, pain/fine) never tie a quote to an item", () => {
    expect(evidenceTiedToItem("no pain in my shoulder today", base)).toBe(false);
    expect(evidenceTiedToItem("my left shoulder is fine", base)).toBe(false);
    expect(evidenceTiedToItem("running feels normal again", base)).toBe(false); // strict: sport words alone no longer tie
    expect(evidenceTiedToItem("running feels normal again", base, { strict: false })).toBe(true); // the old tie, kept for tightening patches
    expect(evidenceTiedToItem("no pain in my knee today", base)).toBe(true);
    expect(evidenceTiedToItem("Kein Schmerz mehr im Knie", { ...base, summary: "Schmerzen im Knie" })).toBe(true);
  });
  it("an item with no specific word cannot be relaxed by a quote", () => {
    expect(evidenceTiedToItem("not sick anymore, illness is over", { summary: "Sick", tags: ["illness"], sport: null, subtype: "illness" })).toBe(false);
    expect(evidenceTiedToItem("The fever is gone", { summary: "Flu with fever", tags: ["illness"], sport: null, subtype: "illness" })).toBe(true);
  });
```
and in the planner block:
```ts
  it("does not resolve knee pain from a quote about the shoulder (R2-2)", () => {
    const knee = item({ kind: "health", subtype: "pain", summary: "Left knee pain", severity: 6, sport: "run", startsOn: "2026-11-29", endsOn: null });
    const r = planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: "no pain in my shoulder today" }], { ...ctx, athleteMessages: ["no pain in my shoulder today"] });
    expect(r.rejected[0]?.reason).toBe("evidence_required");
  });
  it("a tightening patch keeps the old tie: 'the pain is worse now' marks the knee worse", () => {
    const knee = item({ kind: "health", subtype: "pain", summary: "Left knee pain", severity: 6, sport: "run", startsOn: "2026-11-29", endsOn: null });
    const msgs = { ...ctx, athleteMessages: ["the pain is worse now", "the pain is better now", "the knee is better now"] };
    expect(planNotebookOps([knee], [{ op: "update", id: ID1, patch: { trend: "worse", evidence: "the pain is worse now" } }], msgs).rejected).toEqual([]);
    expect(planNotebookOps([knee], [{ op: "update", id: ID1, patch: { severity: 2, evidence: "the pain is better now" } }], msgs).rejected[0]?.reason).toBe("evidence_required");
    expect(planNotebookOps([knee], [{ op: "update", id: ID1, patch: { severity: 2, evidence: "the knee is better now" } }], msgs).rejected).toEqual([]);
  });
  it("isLoosening classifies patches", () => {
    const knee = item({ kind: "health", subtype: "pain", summary: "Left knee pain", severity: 6, trend: "worse", startsOn: "2026-11-29", endsOn: null, effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }], tags: ["knee"] });
    for (const p of [{ severity: 3 }, { trend: "same" as const }, { endsOn: "2026-12-05" }, { startsOn: "2026-12-03" }, { effects: [] }, { tags: [] }, { summary: "Knee niggle" }])
      expect(isLoosening(knee, p), JSON.stringify(p)).toBe(true);
    for (const p of [{ severity: 8 }, { trend: "worse" as const }, { effects: [...knee.effects, { type: "avoid_sport" as const, sports: ["run" as const] }] }, { tags: ["knee", "acute"] }, { startsOn: "2026-11-20" }])
      expect(isLoosening(knee, p), JSON.stringify(p)).toBe(false);
  });
```
Delete the old `expect(evidenceTiedToItem("running feels normal again", base)).toBe(true);` line (it is replaced above), and add `isLoosening` to the `./ops.js` import.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement** in `ops.ts` after `contentWords`:
```ts
// Words that name a category, a sport, a side or a general state, not a specific complaint (EN + DE). They cannot tie a quote
// to an item on their own: "no pain in my shoulder" must not resolve "Left knee pain".
const GENERIC = new Set(
  ("pain pains painful hurt hurts hurting sore soreness ache aches aching injury injured illness ill sick sickness health healthy " +
    "better worse fine good great okay normal again gone left right both " +
    "run runs running ran bike biking ride rides riding cycling swim swimming swam strength training train trained workout workouts session sessions other " +
    "constraint event intent preference travel work family equipment weather cycle " +
    "schmerz schmerzen weh krank verletzt verletzung gesund besser schlechter gut wieder links rechts laufen lauf radfahren rad schwimmen")
    .split(" "),
);
const identityWords = (s: string) => new Set([...contentWords(s)].filter((w) => !GENERIC.has(w)));

/**
 * The quote must be about this item. Strict (resolve / loosening): it shares a specific (non-generic) word with the item.
 * Non-strict (tightening-only patches): any shared content word, as before.
 */
export function evidenceTiedToItem(
  evidence: string | null | undefined,
  item: Pick<NotebookItem, "summary" | "tags" | "sport" | "subtype">,
  opts: { strict?: boolean } = {},
): boolean {
  if (!evidence) return false;
  const words = opts.strict === false ? contentWords : identityWords;
  const have = words([item.summary, item.tags.join(" "), item.sport ?? "", item.subtype ?? ""].join(" "));
  if (have.size === 0) return false; // nothing specific to tie a quote to: only the athlete (notebook page) can relax it
  for (const w of words(evidence)) if (have.has(w)) return true;
  return false;
}

const effKey = (e: unknown) => JSON.stringify(e);
/** Does this patch relax the item in any way? (Anything not provably tightening counts as loosening.) */
export function isLoosening(original: NotebookItem, patch: NotebookItemPatch): boolean {
  if (patch.severity !== undefined && (patch.severity ?? 0) < (original.severity ?? 0)) return true;
  if (patch.trend !== undefined && original.trend === "worse" && patch.trend !== "worse") return true;
  if (patch.endsOn !== undefined && patch.endsOn !== null && (original.endsOn === null || patch.endsOn < original.endsOn)) return true;
  if (patch.startsOn !== undefined && patch.startsOn !== null && original.startsOn !== patch.startsOn && (original.startsOn === null || patch.startsOn > original.startsOn)) return true;
  if (patch.effects !== undefined) {
    const kept = new Set(patch.effects.map(effKey));
    if (original.effects.some((e) => !kept.has(effKey(e)))) return true;
  }
  if (patch.tags !== undefined && original.tags.some((t) => !patch.tags!.includes(t))) return true;
  if (patch.summary !== undefined && patch.summary !== original.summary) return true;
  return false;
}
```
Change `evidenceOk` to take the mode, and use it:
```ts
const evidenceOk = (evidence: string | null | undefined, messages: string[], item: NotebookItem, strict = true) =>
  evidenceQuoted(evidence, messages) && evidenceTiedToItem(evidence, item, { strict });
```
In the update branch: `if (touchesSafety && !evidenceOk(patch.evidence, ctx.athleteMessages, original, isLoosening(original, patch)))`. The resolve branch keeps the default `strict = true`. Import the `NotebookItemPatch` type from `./types.js` if it is not already imported.
(German "Knie" and "knie" normalise to the same word; "Kein/mehr/im" are stopwords or shorter than 3 characters.)
- [ ] **Step 4:** `pnpm test` (all extractor fixtures must still pass; their resolve quotes name "knee" and "fever") + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `fix(notebook): resolving or loosening a health item needs a quote with a specific word; tightening keeps the old tie`.

### Task A6: A cleared physiological red flag is acknowledged for a bounded time; a partial wellness row no longer disables detection — **risky glue** (OWNER DECISION, Ruling 6)

**Files:** Modify `agents/safety/redFlags.ts`, `redFlags.test.ts`, `redFlagRunner.ts`, `settings/thresholds.ts`, `settings/thresholds.test.ts`, `agents/daily.ts`.

**Interfaces:**
```ts
export interface AckThresholds { days: number; rhrMarginBpm: number; hrvMarginPct: number }
export function markersOn(points: WellnessPoint[], date: string): { rhr: number | null; hrv: number | null };
export function acknowledgedFlag(existing: NotebookItem[], points: WellnessPoint[], today: string, ack: AckThresholds, timeZone: string): boolean;
export function planRedFlagItem(existing: NotebookItem[], tier: Tier, today: string, reasons: string[], opts?: { acknowledged?: boolean }): NewNotebookItem | null;
// runner: runPhysioRedFlags(...) => Promise<{ tier: Tier; added: boolean; acknowledged: boolean }>
```

- [ ] **Step 1: Failing tests** in `redFlags.test.ts`:
```ts
import { acknowledgedFlag, evaluatePhysio, markersOn, maxTier, planRedFlagItem, redFlagFromItems, stopItem, type AckThresholds, type RedFlagThresholds, type WellnessPoint } from "./redFlags.js";

describe("evaluatePhysio: partial rows", () => {
  it("a today row without rhr/hrv (e.g. sleep synced first) anchors at yesterday instead of zeroing the run", () => {
    expect(evaluatePhysio(series((a) => (a === 0 ? { rhr: null, hrv: null } : a <= 3 ? { rhr: 61 } : {})), TODAY, th).tier).toBe("hard");
  });
});

describe("acknowledgedFlag", () => {
  const ack: AckThresholds = { days: 3, rhrMarginBpm: 2, hrvMarginPct: 10 };
  const flag = (o: Partial<NotebookItem> = {}): NotebookItem => ({
    id: "11111111-1111-4111-8111-111111111111", athleteId: "a", kind: "health", summary: "x", startsOn: "2026-12-15", endsOn: null, status: "resolved",
    resolvedAt: "2026-12-18T09:00:00Z", priority: 10, effects: [], tags: ["red_flag"], subtype: "other", severity: null, sport: null, trend: null, evidence: null,
    source: "system", sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-12-15T05:00:00Z", updatedAt: "2026-12-18T09:00:00Z", ...o,
  });
  const elevated = series((a) => (a <= 6 ? { rhr: 61 } : {}));
  it("holds a physiological clear for ack.days while markers are not worse", () => {
    expect(acknowledgedFlag([flag()], elevated, TODAY, ack, "UTC")).toBe(true); // cleared 12-18, today 12-20
    expect(planRedFlagItem([flag()], "hard", TODAY, ["x"], { acknowledged: true })).toBeNull();
  });
  it("ends after ack.days, and with ack.days 0", () => {
    expect(acknowledgedFlag([flag({ resolvedAt: "2026-12-16T09:00:00Z" })], elevated, TODAY, ack, "UTC")).toBe(false);
    expect(acknowledgedFlag([flag()], elevated, TODAY, { ...ack, days: 0 }, "UTC")).toBe(false);
  });
  it("uses the athlete's local clear day, not the UTC date", () => {
    // 23:30 UTC on 12-16 is already 12-17 in Berlin: still within 3 days of 12-20 there, but not in UTC.
    const late = flag({ resolvedAt: "2026-12-16T23:30:00Z" });
    expect(acknowledgedFlag([late], elevated, TODAY, ack, "UTC")).toBe(false);
    expect(acknowledgedFlag([late], elevated, TODAY, ack, "Europe/Berlin")).toBe(true);
  });
  it("re-adds when markers got worse or are missing", () => {
    const worse = series((a) => (a <= 6 ? { rhr: a === 0 ? 65 : 61 } : {}));
    expect(acknowledgedFlag([flag()], worse, TODAY, ack, "UTC")).toBe(false);
    const lowHrv = series((a) => (a <= 6 ? { rhr: 61, hrv: a === 0 ? 50 : 72 } : {}));
    expect(acknowledgedFlag([flag()], lowHrv, TODAY, ack, "UTC")).toBe(false);
    const gone = series((a) => (a <= 1 ? { rhr: null, hrv: null } : a <= 6 ? { rhr: 61 } : {}));
    expect(acknowledgedFlag([flag()], gone, TODAY, ack, "UTC")).toBe(false);
  });
  it("never acknowledges a symptom stop, an active flag, or a non-system item", () => {
    expect(acknowledgedFlag([flag({ tags: ["red_flag", "symptom"] })], elevated, TODAY, ack, "UTC")).toBe(false);
    expect(acknowledgedFlag([flag({ status: "active", resolvedAt: null })], elevated, TODAY, ack, "UTC")).toBe(false);
    expect(acknowledgedFlag([flag({ source: "chat" })], elevated, TODAY, ack, "UTC")).toBe(false);
  });
  it("markersOn falls back to yesterday when today has no markers", () => {
    expect(markersOn(series((a) => (a === 0 ? { rhr: null, hrv: null } : {})), TODAY)).toEqual({ rhr: 50, hrv: 74 });
  });
});
```
`thresholds.test.ts`: `expect(thresholdValue("redflag.ack_days")).toBe(3)`, and a test that an override of 5 is ignored (tighten-only) while 1 is accepted. Copy the existing override-test pattern in that file.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.**
  - `thresholds.ts`, after the `redflag.*` keys:
```ts
  // How long an athlete's clear of a PHYSIOLOGICAL hard flag holds while markers do not get worse (0 = never; settings can only shorten).
  "redflag.ack_days": { default: 3, bounds: [0, 7], safety: "lower_is_safer" },
  "redflag.ack_rhr_margin_bpm": { default: 2, bounds: [0, 5], safety: "lower_is_safer" },
  "redflag.ack_hrv_margin_pct": { default: 10, bounds: [0, 20], safety: "lower_is_safer" },
```
  - `redFlags.ts`:
```ts
const hasMarkers = (p: WellnessPoint | undefined): p is WellnessPoint => !!p && (p.rhr !== null || p.hrv !== null);
```
   In `evaluatePhysio`, replace the anchor line with `const anchor = hasMarkers(byDate.get(today)) ? today : addDays(today, -1);` and update its comment ("a missing or marker-less row for today …"). Then add:
```ts
export interface AckThresholds { days: number; rhrMarginBpm: number; hrvMarginPct: number }

/** The morning markers used for `date`: that day's row if it has rhr/hrv, else the day before (sync lag). */
export function markersOn(points: WellnessPoint[], date: string): { rhr: number | null; hrv: number | null } {
  const byDate = new Map(points.map((p) => [p.date, p]));
  const p = hasMarkers(byDate.get(date)) ? byDate.get(date) : byDate.get(addDays(date, -1));
  return { rhr: p?.rhr ?? null, hrv: p?.hrv ?? null };
}

/**
 * The athlete cleared a PHYSIOLOGICAL hard flag within the last ack.days days and today's markers are not worse than on
 * the clear day: do not re-add a flag yet. Never for symptom stops; anything worse or not comparable re-adds at once.
 * The bound is per clear: re-clearing starts a new window (visible on /notebook; owner-accepted).
 */
export function acknowledgedFlag(existing: NotebookItem[], points: WellnessPoint[], today: string, ack: AckThresholds, timeZone: string): boolean {
  if (ack.days <= 0) return false;
  const clears = existing
    .filter((i) => i.status === "resolved" && i.resolvedAt && i.source === "system" && i.tags.includes("red_flag") && !i.tags.includes("symptom"))
    .map((i) => todayFor(timeZone, new Date(i.resolvedAt!))) // the athlete's local clear day
    .filter((d) => d <= today && today <= addDays(d, ack.days))
    .sort();
  const clearedOn = clears[clears.length - 1];
  if (!clearedOn) return false;
  const then = markersOn(points, clearedOn);
  const now = markersOn(points, today);
  let compared = 0;
  if (then.rhr !== null && now.rhr !== null) {
    if (now.rhr > then.rhr + ack.rhrMarginBpm) return false;
    compared++;
  }
  if (then.hrv !== null && now.hrv !== null) {
    if (now.hrv < then.hrv * (1 - ack.hrvMarginPct / 100)) return false;
    compared++;
  }
  return compared > 0;
}
```
   In `planRedFlagItem`, add the parameter `opts: { acknowledged?: boolean } = {}` and, after `if (tier === "none") return null;`, add `if (opts.acknowledged) return null; // athlete cleared it recently and nothing got worse (bounded)`.
  - `redFlagRunner.ts`: `loadRedFlagThresholds` stays. Add a loader for the three ack keys (from the same `loadAthleteSettings` result) and change the body:
```ts
    const points = logs.map((l) => ({ date: l.logDate, hrv: l.hrv, rhr: l.rhr }));
    const { tier, reasons } = evaluatePhysio(points, today, th);
    if (tier === "none") return { tier, added: false, acknowledged: false };
    const items = await loadNotebook(athleteId, { includeInactiveSince: addDays(today, -(ack.days + 1)) });
    const acknowledged = acknowledgedFlag(items, points, today, ack, timeZone);
    if (acknowledged) console.log(`[redflag] tier ${tier}: not re-added, cleared by the athlete within ${ack.days} days and markers not worse`);
    const item = planRedFlagItem(items, tier, today, reasons, { acknowledged });
    if (!item) return { tier, added: false, acknowledged };
```
   Return `acknowledged: false` from the remaining paths, including the catch. Add a `timeZone: string` parameter to `runPhysioRedFlags`; `daily.ts` passes `profile.timezone ?? "UTC"`. In `redFlags.ts`, import `todayFor` from `../../utils/dates.js` (it is pure).
  - `daily.ts` `traceBase`: `redFlag: redFlag.acknowledged ? ctx.redFlag : maxTier(redFlag.tier, ctx.redFlag),`. Without this the explanation would claim a pause that is not in force.
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit` + `pnpm test:tz`.
- [ ] **Step 5:** Commit `fix(safety): bounded acknowledgement of a cleared physiological red flag; a marker-less today row no longer disables detection`.

### Task A7: A chat symptom stop replaces today's workout with rest — **risky glue** (migration)

**Files:** Create `agents/safety/stopRx.ts`, `agents/safety/stopRx.test.ts`, `agents/safety/stopRxRunner.ts`, `db/migrations/post_review_rx_source.sql`. Modify `agents/safety/stopNotice.ts`, `stopNotice.test.ts`, `api/routes/chat.ts`, `agents/prescriptions/decide.ts` (`Source` gains `"safety_stop"`), `agents/prescriptions/trace.ts` (`SOURCE_TEXT.safety_stop`).

**Interfaces:**
```ts
// stopNotice.ts
export type StopReplace = "replaced" | "replaced_sync_pending" | "none" | "failed";
export function stopNotice(result: OpsResult | null, replace?: StopReplace): string;
// stopRx.ts (pure)
export const STOP_REASON: string;
export function planStopReplacement(row: ExistingRx | null, at: string): PrescriptionContent | null;
// stopRxRunner.ts (glue)
export async function replaceTodayForStop(athleteId: string, today: string): Promise<StopReplace>;
```

- [ ] **Step 1: Failing tests.** `stopRx.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { planStopReplacement, STOP_REASON } from "./stopRx.js";
import type { ExistingRx } from "../prescriptions/decide.js";

const row = (o: Partial<ExistingRx> = {}): ExistingRx => ({ committedAt: null, athleteConfirmedAt: null, providerEventId: null, sport: "bike", durationMin: 60, intensity: "hard", ...o });

describe("planStopReplacement", () => {
  it("replaces any non-rest session today with rest, pushed or not", () => {
    for (const r of [row(), row({ intensity: "easy" }), row({ committedAt: "2026-12-02T06:00:00Z", providerEventId: "e1" })]) {
      const c = planStopReplacement(r, "2026-12-02T12:00:00Z")!;
      expect(c).toMatchObject({ sport: "rest", intensity: "rest", durationMin: 0, structure: "" });
      expect(c.decisionTrace).toMatchObject({ source: "safety_stop", intent: "safety", adaptedReason: STOP_REASON, redFlag: "hard" });
    }
    expect(planStopReplacement(row({ committedAt: "x", providerEventId: "e1" }), "t")!.decisionTrace).toMatchObject({ lock: "pushed" });
  });
  it("does nothing without a row or when today is already rest", () => {
    expect(planStopReplacement(null, "t")).toBeNull();
    expect(planStopReplacement(row({ intensity: "rest" }), "t")).toBeNull();
    expect(planStopReplacement(row({ intensity: null }), "t")).toBeNull();
  });
  it("sequence: after a stop, the morning cron may regenerate the unlocked rest row, but only as easy (what the notice promises)", () => {
    const afterStop = row({ sport: "rest", durationMin: 0, intensity: "rest" }); // unlocked (a pushed row is unlocked once reconcile deletes the event)
    const stopLimits = { ...constraintsFromReadiness("high"), noIntensity: ["moderate", "hard"] as ("moderate" | "hard")[] };
    expect(planDailyWrite(afterStop, stopLimits, { force: false, isToday: true })).toMatchObject({ generate: true, intent: "system" });
    expect(violations({ sport: "bike", durationMin: 60, intensity: "moderate" }, stopLimits)).not.toEqual([]); // the validator rejects moderate/hard
    expect(safeFallbackPrescription(stopLimits, "bike").intensity).toBe("easy"); // and the fallback is easy
  });
});
```
(Imports for this test: `planDailyWrite` from `../prescriptions/decide.js`; `constraintsFromReadiness`, `violations` from `../prescriptions/constraints.js`; `safeFallbackPrescription` from `../prescriptions/fallback.js`.)
`stopNotice.test.ts` (add):
```ts
  it("says exactly what happened to today's workout", () => {
    const ok = { applied: [{}], rejected: [] };
    expect(stopNotice(ok, "replaced")).toMatch(/today's workout is now rest/);
    expect(stopNotice(ok, "replaced")).toMatch(/easy at most/);
    expect(stopNotice(ok, "replaced")).not.toMatch(/no training|stays rest/i); // a later cron may plan an easy session
    expect(stopNotice(ok, "replaced_sync_pending")).toMatch(/Intervals calendar will update/);
    expect(stopNotice(ok, "failed")).toMatch(/could not change today's workout/);
    expect(stopNotice(ok, "none")).toBe(SYMPTOM_NOTICE);
    expect(stopNotice(null, "replaced")).toMatch(/I could not record a pause/);
  });
```
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.**
  - Migration `db/migrations/post_review_rx_source.sql`:
```sql
-- Post-merge review fixes: the chat symptom stop writes today's prescription with source 'safety_stop'.
-- Check the constraint name first: SELECT conname FROM pg_constraint WHERE conrelid = 'prescribed_workouts'::regclass AND contype = 'c';
-- DOWN: ALTER TABLE prescribed_workouts DROP CONSTRAINT IF EXISTS prescribed_workouts_source_check; ALTER TABLE prescribed_workouts ADD CONSTRAINT prescribed_workouts_source_check CHECK (source IS NULL OR source IN ('daily','force','run','replan','regenerate','push'));
BEGIN;
ALTER TABLE prescribed_workouts DROP CONSTRAINT IF EXISTS prescribed_workouts_source_check;
ALTER TABLE prescribed_workouts ADD CONSTRAINT prescribed_workouts_source_check
  CHECK (source IS NULL OR source IN ('daily','force','run','replan','regenerate','push','safety_stop'));
COMMIT;
```
  - `decide.ts`: `export type Source = "daily" | "force" | "run" | "replan" | "regenerate" | "push" | "safety_stop";`. In `trace.ts` add `safety_stop: "Replaced after a symptom you reported in chat.",` to `SOURCE_TEXT`.
  - `stopRx.ts`:
```ts
// apps/backend/agents/safety/stopRx.ts
// Pure: what today's prescription becomes after a chat symptom stop. Deterministic (no LLM): rest, the strictest content.
import type { ExistingRx } from "../prescriptions/decide.js";
import type { PrescriptionContent } from "../prescriptions/save.js";
import { safeFallbackPrescription } from "../prescriptions/fallback.js";
import { buildTrace } from "../prescriptions/trace.js";

export const STOP_REASON = "a symptom was reported in chat";

export function planStopReplacement(row: ExistingRx | null, at: string): PrescriptionContent | null {
  if (!row || row.intensity === null || row.intensity === "rest") return null;
  const rest = safeFallbackPrescription({ restOnly: true, maxDurationMin: null, noIntensity: [], sportRestrictions: {}, avoidSports: [], reasons: [STOP_REASON] });
  return {
    sport: rest.sport, durationMin: rest.durationMin, intensity: rest.intensity, sessionType: rest.sessionType, energySystem: rest.energySystem,
    structure: rest.workoutStructure, rationale: rest.rationale, agentOutput: rest, modelUsed: null,
    decisionTrace: buildTrace({
      at, source: "safety_stop", intent: "safety", outcome: "updated", committed: !!row.committedAt, confirmed: !!row.athleteConfirmedAt,
      readiness: null, limits: ["REST ONLY — symptom reported in chat"], applied: [], plannedSession: false, fallbackUsed: false,
      adaptedReason: STOP_REASON, redFlag: "hard", model: null,
    }),
  };
}
```
  - `stopRxRunner.ts`:
```ts
// apps/backend/agents/safety/stopRxRunner.ts
// Glue: apply the stop replacement through the single prescription write path, then try to update Intervals for at most
// RECONCILE_WAIT_MS so the safety notice is never held up by the provider (the row stays sync-pending for the cron).
import { prescriptionDeps, reconcileDeps } from "../prescriptions/prescriptionDeps.js";
import { savePrescription } from "../prescriptions/save.js";
import { reconcileCommitted } from "../prescriptions/reconcile.js";
import { planStopReplacement, STOP_REASON } from "./stopRx.js";
import type { StopReplace } from "./stopNotice.js";

const RECONCILE_WAIT_MS = 5_000;

export async function replaceTodayForStop(athleteId: string, today: string): Promise<StopReplace> {
  try {
    const deps = prescriptionDeps();
    const content = planStopReplacement(await deps.loadRow(athleteId, today), new Date().toISOString());
    if (!content) return "none";
    const saved = await savePrescription(deps, athleteId, today, content, { intent: "safety", source: "safety_stop", adaptedReason: STOP_REASON });
    if (saved.result === "skipped") return "failed";
    if (!saved.syncPending) return "replaced";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), RECONCILE_WAIT_MS); });
    const r = await Promise.race([reconcileCommitted(reconcileDeps(), athleteId, { date: today }).catch(() => null), timeout]);
    clearTimeout(timer);
    return r && !r.failed ? "replaced" : "replaced_sync_pending";
  } catch (e) {
    console.warn("[chat] stop replacement failed:", e instanceof Error ? e.name : "error");
    return "failed";
  }
}
```
  - `stopNotice.ts`: keep `SYMPTOM_NOTICE` and `SYMPTOM_NOTICE_NO_PAUSE` as they are, and add:
```ts
export type StopReplace = "replaced" | "replaced_sync_pending" | "none" | "failed";
const PAUSED = " I have paused all intense workouts until you tell me you are cleared";
const END = " I am not a medical service.";

export function stopNotice(result: OpsResult | null, replace: StopReplace = "none"): string {
  if (!pauseRecorded(result)) return SYMPTOM_NOTICE_NO_PAUSE;
  // Only promise what stays true after the morning cron: it may turn an unlocked rest row into an EASY session, never harder.
  const NOW_REST = ": today's workout is now rest, and until then any plan will be easy at most.";
  if (replace === "replaced") return `${BASE}${PAUSED}${NOW_REST}${END}`;
  if (replace === "replaced_sync_pending") return `${BASE}${PAUSED}${NOW_REST} Your Intervals calendar will update at the next sync.${END}`;
  if (replace === "failed") return `${BASE}${PAUSED} (any new plan will be easy at most), but I could not change today's workout: please do not do it.${END}`;
  return SYMPTOM_NOTICE;
}
```
   Remove the old `stopNotice` const. Keep `pauseRecorded`. The `none` case keeps `SYMPTOM_NOTICE` ("paused all intense workouts"). That is true: there was no workout today, and every later plan respects the no-moderate/hard stop.
  - `chat.ts` stop branch: compute `today` once, run the replacement before writing the notice:
```ts
        const today = todayFor(tz, new Date());
        const opsResult = await applyNotebookOps(thread.athlete_id as string, [{ op: "add", item: stopItem(today) }], { actor: "system" }).catch(/* unchanged */);
        ...
        const replaced = await replaceTodayForStop(thread.athlete_id as string, today);
        console.log(`[chat] stop replacement: ${replaced}`);
        const notice = stopNotice(opsResult, replaced);
```
   Import `replaceTodayForStop`. The notice is written once, after the replacement. It is not streamed in two parts, because a "paused" claim must not appear before the pause is recorded. The wait is bounded: one DB load and one DB update, plus at most 5 s for Intervals.
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `fix(chat): a symptom stop replaces today's workout with rest through savePrescription and says what happened (needs migration post_review_rx_source.sql)`.

---

## Group B — behaviour

### Task B1: The tap list reads fresh data and respects incomplete inputs — mechanical

**Files:** Modify `agents/progression/progressLogic.ts` (+test), `agents/progression/progressData.ts`, `data/processors/adherence.ts` (+test), `api/routes/adherence.ts`.

**Interfaces:**
```ts
// progressLogic.ts
export const adherenceMemoKey: (athleteId: string, asOf: string, from: string) => string;
export const isAdherenceKeyOf: (key: string, athleteId: string) => boolean;
// progressData.ts
export function loadAdherenceBundle(athleteId: string, opts: { asOf: string; from?: string; fresh?: boolean }): Promise<AdherenceBundle>;
export function invalidateAdherence(athleteId: string): number;
// adherence.ts (pure)
export function tapDays(bundle: { results: DayResult[]; incomplete: string[] }, today: string, days: number, max: number): DayResult[];
```

- [ ] **Step 1: Failing tests.** `progressLogic.test.ts`:
```ts
it("adherence memo keys are per athlete and recognisable for invalidation", () => {
  const k = adherenceMemoKey("ath-1", "2026-12-02", "2026-09-03");
  expect(isAdherenceKeyOf(k, "ath-1")).toBe(true);
  expect(isAdherenceKeyOf(k, "ath-12")).toBe(false);
  expect(isAdherenceKeyOf(`ftp|ath-1|2026-12-02`, "ath-1")).toBe(false);
});
```
`adherence.test.ts` (data/processors):
```ts
it("offers no tap days when the adherence inputs are incomplete", () => {
  const missed = { date: "2026-11-30", state: "missed", reason: null, activityId: null, actualMin: null, confidence: null, sessionType: "key", sport: "bike", intensity: "hard" } as DayResult;
  expect(tapDays({ results: [missed], incomplete: [] }, "2026-12-02", 14, 3)).toHaveLength(1);
  expect(tapDays({ results: [missed], incomplete: ["day_reasons"] }, "2026-12-02", 14, 3)).toEqual([]);
});
```
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.** `progressLogic.ts`:
```ts
export const adherenceMemoKey = (athleteId: string, asOf: string, from: string) => `adh|${athleteId}|${asOf}|${from}`;
export const isAdherenceKeyOf = (key: string, athleteId: string) => key.startsWith(`adh|${athleteId}|`);
```
`progressData.ts`:
```ts
/** The full adherence bundle for an explicit window (`from` defaults to asOf - 90 days). Memoised per (athlete, asOf, from); `fresh` bypasses the memo. */
export function loadAdherenceBundle(athleteId: string, opts: { asOf: string; from?: string; fresh?: boolean }): Promise<AdherenceBundle> {
  const from = opts.from ?? addDays(opts.asOf, -WINDOW_DAYS);
  const key = adherenceMemoKey(athleteId, opts.asOf, from);
  if (opts.fresh) memo.delete(key);
  return memoised(key, () => computeAdherence(athleteId, { asOf: opts.asOf, from }));
}

/** Drop this athlete's memoised adherence (after a reason tap). Per process only: other serverless instances expire within the TTL. */
export function invalidateAdherence(athleteId: string): number {
  let n = 0;
  for (const k of [...memo.keys()]) if (isAdherenceKeyOf(k, athleteId)) { memo.delete(k); n++; }
  return n;
}
```
`adherence.ts` (pure):
```ts
/** Days to offer for the tap. Nothing when inputs are incomplete: a failed reasons read would re-offer days already answered. */
export function tapDays(bundle: { results: DayResult[]; incomplete: string[] }, today: string, days: number, max: number): DayResult[] {
  if (bundle.incomplete.length) return [];
  return unresolvedDays(bundle.results, today, days).slice(0, max);
}
```
Route `GET /unresolved`: `const bundle = await loadAdherenceBundle(athleteId, { asOf: today, fresh: true }); const missed = tapDays(bundle, today, window, MAX_DAYS);`. If `bundle.incomplete.length`, return `c.json({ days: [], incomplete: true })`. Route `POST /reason`: call `invalidateAdherence(athleteId)` right after a successful `day_reasons` upsert. Update the imports (`loadAdherenceResults` is no longer used here).
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `fix(adherence): tap list reads fresh data, hides itself on incomplete inputs, and a reason drops the memo`.

### Task B2: A ladder that cannot ratchet — **risky glue** (OWNER DECISION, Ruling 8)

**Files:** Modify `agents/progression/progression.ts`, `progression.test.ts`, `progressLogic.ts`, `progressLogic.test.ts`, `progressData.ts`.

**Interfaces:**
```ts
// progression.ts: KeySession gains
reason?: "tired" | "busy" | "sick" | "planned_rest" | "did_differently" | "other" | null;
export const REGRESS_MISSES = 2;
// progressLogic.ts
export function interrupted(items: NotebookItem[], today: string, opts: { windowDays: number; painStopSeverity: number }): boolean;
```

- [ ] **Step 1: Failing tests.** In `progression.test.ts`, replace the test "regresses one step after a missed key session" with:
```ts
  it("regresses on a miss because of fatigue, or two misses; a single unexplained miss only holds", () => {
    expect(computeLadder([s(), s({ state: "missed", reason: "tired", workMinActual: null })], opts)[0]).toMatchObject({ state: "regress", targetWorkMin: 17 });
    expect(computeLadder([s(), s({ state: "missed", reason: null, workMinActual: null })], opts)[0]).toMatchObject({ state: "hold", targetWorkMin: 20 });
    expect(computeLadder([s(), s({ state: "missed", reason: "other", workMinActual: null })], opts)[0]).toMatchObject({ state: "hold" });
    expect(computeLadder([s(), s({ state: "missed", workMinActual: null }), s({ state: "missed", workMinActual: null })], opts)[0]).toMatchObject({ state: "regress", targetWorkMin: 17 });
  });
  it("anchors on the best achieved work, so following a lower target does not ratchet it down (repeated days)", () => {
    const hist: KeySession[] = [s({ date: "2026-11-02" }), s({ date: "2026-11-09", state: "missed", reason: "tired", workMinActual: null })];
    const targets: number[] = [];
    for (let i = 0; i < 6; i++) {
      const [e] = computeLadder(hist, opts);
      targets.push(e.targetWorkMin!);
      hist.push(s({ date: `2026-11-${String(10 + i * 3).padStart(2, "0")}`, workMinPrescribed: e.targetWorkMin, workMinActual: e.targetWorkMin }));
    }
    expect(Math.min(...targets)).toBe(17); // one step below the best achieved (20), never compounding
  });
  it("caps each session's achieved work at its prescription, so an overshoot does not anchor the target", () => {
    const [e] = computeLadder([s({ workMinActual: 35 }), s({ date: "2026-11-27" }), s({ date: "2026-12-01" })], opts);
    expect(e).toMatchObject({ state: "advance", targetWorkMin: 22 }); // 20 × 1.12, not 35 × 1.12
  });
  it("does not let unmeasurable sessions count as failures", () => {
    expect(computeLadder([s({ workMinActual: null }), s({ workMinActual: null })], opts)[0]).toMatchObject({ state: "hold", targetWorkMin: 20 });
  });
```
In `progressLogic.test.ts` (update existing `interrupted` calls to the new signature `{ windowDays: 14, painStopSeverity: 4 }`):
```ts
it("mild pain (below stop severity, no restriction, not worse) is not an interruption", () => {
  const mild = item({ subtype: "pain", severity: 2, startsOn: "2026-11-28" });
  expect(interrupted([mild], "2026-12-02", { windowDays: 14, painStopSeverity: 4 })).toBe(false);
  expect(interrupted([{ ...mild, severity: 5 }], "2026-12-02", { windowDays: 14, painStopSeverity: 4 })).toBe(true);
  expect(interrupted([{ ...mild, trend: "worse" }], "2026-12-02", { windowDays: 14, painStopSeverity: 4 })).toBe(true);
  expect(interrupted([{ ...mild, effects: [{ type: "no_intensity", levels: ["hard"] }] }], "2026-12-02", { windowDays: 14, painStopSeverity: 4 })).toBe(true);
});
```
(Use or create an `item(...)` helper in that test file with the full `NotebookItem` shape, as in `effects.test.ts`.)
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.** In `progression.ts`, add `reason?` to `KeySession` (import `Reason` from `../../data/processors/adherence.js`) and `export const REGRESS_MISSES = 2;`. Replace the loop body of `computeLadder`:
```ts
  for (const [system, list] of bySystem) {
    const prescribed = list.map((k) => k.workMinPrescribed).filter((m): m is number => m !== null && m > 0);
    const done = list.filter((k) => DONE_STATES.includes(k.state));
    // A done session with hard structure but no measurement (no power/FTP) is no evidence either way.
    const measured = done.filter((k) => k.workMinPrescribed === null || k.workMinActual !== null);
    const missed = list.filter((k) => k.state === "missed");
    // Each session counts at most its prescribed work: an overshoot (race, extra surges) must not anchor the target.
    const achieved = measured
      .map((k) => (k.workMinActual !== null && k.workMinPrescribed !== null ? Math.min(k.workMinActual, k.workMinPrescribed) : k.workMinActual))
      .filter((m): m is number => m !== null && m > 0);
    // Anchor on what the athlete actually achieved, not on earlier targets: a lower prescription cannot feed back into the next one.
    const base = achieved.length ? Math.max(...achieved) : prescribed.length ? median(prescribed) : null;
    const center = ENERGY_CENTER_PCT[system];
    const band: [number, number] | null = center ? [center - BAND, center + BAND] : null;
    const tooHard = done.some((k) => k.rpe !== null && k.rpe >= HARD_RPE);
    const regressWhy = tooHard
      ? "a key session felt too hard (RPE 9+)"
      : missed.some((k) => k.reason === "tired")
        ? "a key session was missed because of fatigue"
        : missed.length >= REGRESS_MISSES
          ? `${missed.length} key sessions were missed`
          : opts.interrupted
            ? "an illness or injury interrupted training"
            : null;
    const asPrescribed = measured.filter((k) => (k.workMinPrescribed === null || (k.workMinActual ?? 0) >= 0.9 * k.workMinPrescribed) && (k.rpe === null || k.rpe <= 8)).length;
    const judged = measured.length + missed.length;
    let state: LadderState;
    let reason: string;
    if (regressWhy) {
      state = "regress";
      reason = regressWhy;
    } else if (judged === 0) {
      state = "hold";
      reason = "no measurable key session yet (no power data or very short reps)";
    } else if (asPrescribed / judged >= ADVANCE_RATIO) {
      state = "advance";
      reason = `${asPrescribed} of ${judged} key sessions went as prescribed`;
    } else {
      state = "hold";
      reason = `only ${asPrescribed} of ${judged} key sessions went as prescribed`;
    }
    const factor = state === "advance" ? ADVANCE_FACTOR : state === "regress" ? REGRESS_FACTOR : 1;
    out.push({
      energySystem: system, state, targetWorkMin: base === null ? null : Math.round(base * factor), intensityBandPct: band,
      intensityHold: opts.ftpDiverged, reason: opts.ftpDiverged ? `${reason}; intensity is held until the FTP number is confirmed` : reason,
    });
  }
```
Update the header comment: "Target = best achieved work minutes in the window (median prescribed when nothing was measured) × step; a regress is one step below what was achieved and cannot compound." In `progressLogic.ts`:
```ts
const RESTRICTIVE = new Set(["unavailable", "max_duration", "no_intensity", "avoid_sport"]);
/**
 * Was training interrupted recently? Illness overlapping the window, or SIGNIFICANT pain (at stop severity, worsening,
 * or restricting training) that started within it. Mild soreness is not an interruption.
 */
export function interrupted(items: NotebookItem[], today: string, opts: { windowDays: number; painStopSeverity: number }): boolean {
  const from = addDays(today, -opts.windowDays);
  return items.some((i) => {
    const start = i.startsOn ?? datePart(i.createdAt);
    if (i.subtype === "pain") {
      const significant = (i.severity ?? 0) >= opts.painStopSeverity || i.trend === "worse" || i.effects.some((e) => RESTRICTIVE.has(e.type));
      return significant && start >= from && start <= today;
    }
    if (i.subtype !== "illness") return false;
    const end = i.endsOn ?? (i.status === "resolved" && i.resolvedAt ? datePart(i.resolvedAt) : today);
    return start <= today && end >= from;
  });
}
```
`progressData.ts` (ladder block): add `reason: r.reason,` to the `keys.push({...})` object. Load the threshold once with `const painStopSeverity = await loadEffectThresholds(athleteId).then((t) => t.painStopSeverity).catch(() => thresholdValue("notebook.pain_stop_severity"));` (import from `../notebook/store.js` and `../../settings/thresholds.js`), then call `interrupted(bundle.items, asOf, { windowDays: INTERRUPTION_DAYS, painStopSeverity })`. Fix any other `interrupted(` callers that `tsc` reports.
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `fix(progression): anchor the ladder on achieved work so it cannot ratchet; one unexplained miss holds; mild pain is not an interruption`.

### Task B3: Short reps and unknown FTP are "no evidence", not failure — **risky glue** (depends on B2)

**Files:** Modify `agents/progression/progressLogic.ts`, `progressLogic.test.ts`, `progressData.ts`, `agents/review/reviewDeps.ts`.

**Every reader of loaded efforts:** verified with `grep -rn "bundle.efforts\|\.efforts\b"`.

| Reader | Location | What B3 does there |
|---|---|---|
| ladder | `progressData.ts:320` | uses all efforts ≥ 20 s |
| adherence matching | `progressData.ts` `computeAdherence`, `AdherenceAct.efforts` → `sessionMatch.structureScore` | `forAdherence` |
| Phase 4 shortfall | `review/reviewDeps.ts:189` | `forAdherence` |
| FTP trust | `loadFtpEvidence` | own `loadEfforts` call with 120 s; `ftpTrust.ts:42` reads that list |

**Interfaces:**
```ts
export const MIN_LADDER_EFFORT_SEC = 20;
export const MIN_ADHERENCE_EFFORT_SEC = 120;
export function forAdherence<T extends { seconds: number }>(efforts: T[]): T[];
export function ladderWorkMinutes(phases: { label: string; durationMin: number; intensityPct: number }[], efforts: { minutes: number; watts: number }[], ftp: number | null): number | null;
```

- [ ] **Step 1: Failing tests** (`progressLogic.test.ts`):
```ts
import { forAdherence, ladderWorkMinutes } from "./progressLogic.js";
it("keeps short reps for the ladder but not for adherence matching", () => {
  const e = [{ minutes: 1, watts: 400, seconds: 60 }, { minutes: 4, watts: 300, seconds: 240 }];
  expect(forAdherence(e)).toEqual([e[1]]);
});
it("ladder work is null (unmeasured) without efforts or FTP, and counts 1-min reps", () => {
  const phases = [{ label: "Main Set", durationMin: 1, intensityPct: 120 }];
  expect(ladderWorkMinutes(phases, [], 250)).toBeNull();
  expect(ladderWorkMinutes(phases, [{ minutes: 1, watts: 300 }], null)).toBeNull();
  expect(ladderWorkMinutes(phases, Array.from({ length: 6 }, () => ({ minutes: 1, watts: 300 })), 250)).toBe(6);
});
```
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement** in `progressLogic.ts` (import `workMinutesAchieved` from `../../data/processors/sessionMatch.js`, which is pure):
```ts
export const MIN_LADDER_EFFORT_SEC = 20;
export const MIN_ADHERENCE_EFFORT_SEC = 120;
/** Session matching and the FTP check use only efforts of at least 2 minutes (as before). */
export const forAdherence = <T extends { seconds: number }>(efforts: T[]): T[] => efforts.filter((e) => e.seconds >= MIN_ADHERENCE_EFFORT_SEC);
/** Work minutes for the ladder; null = unmeasured (no power efforts or no FTP), which the ladder treats as no evidence. */
export function ladderWorkMinutes(phases: { label: string; durationMin: number; intensityPct: number }[], efforts: { minutes: number; watts: number }[], ftp: number | null): number | null {
  if (ftp === null || efforts.length === 0) return null;
  return workMinutesAchieved(phases, efforts, ftp);
}
```
`progressData.ts`:
  - Delete the local `MIN_ADHERENCE_EFFORT_SEC`.
  - Give `loadEfforts(activityIds, minSeconds)` a parameter and use `.gte("moving_time", minSeconds)`.
  - `computeAdherence`: `loadEfforts(ids, MIN_LADDER_EFFORT_SEC)`. The `AdherenceAct.efforts` mapping uses `forAdherence(efforts.get(a.id) ?? [])`.
  - `loadFtpEvidence`: `loadEfforts(ids, MIN_ADHERENCE_EFFORT_SEC)`, so the FTP check is unchanged.
  - Ladder block: `workMinActual: act ? ladderWorkMinutes(rx.phases, actualEfforts, ftp) : null`.
  - `review/reviewDeps.ts:189`: `const efforts = forAdherence(bundle.efforts.get(r.activityId as string) ?? []).map((e) => ({ minutes: e.minutes, watts: e.watts }));`. Phase 4 shortfall semantics stay exactly as before; `shortfallEvaluable(…, minRepSec)` still decides which sessions are evaluated.
  - Re-run the grep. Any new reader that is not the ladder must use `forAdherence(...)`.
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `fix(progression): short reps count for the ladder; unmeasured sessions are no evidence instead of a failure`.

### Task B4: Duration alone cannot complete a demanding session (`unverified` state) — **risky glue** (OWNER DECISION, Ruling 10)

**Files:** Modify:
- `data/processors/sessionMatch.ts` (+test)
- `data/processors/adherence.ts` (+test)
- `data/processors/weekFunnel.ts` (+test)
- `agents/progression/progression.ts` (+test)
- `api/routes/adherence.ts`
- frontend `dashboard/page.tsx` and `messages/en.json`

**Interfaces:**
```ts
// sessionMatch.ts: MatchResult gains
intensityUnknown: boolean; // no IF and no structure score
// adherence.ts
export type DayState = "done_manual" | "done_paired" | "done_named" | "done_estimated" | "excused" | "missed" | "pending" | "unverified";
// adherenceRates(...) gains `unverified: number`; weekFunnel's WeekFunnel gains `unverified: number`
```
**Why the cap alone is not enough (verified):** `classifyDay` (`adherence.ts:64-69`) returns `done_estimated` for `match` and `probable` alike, and `confidence` has no consumer. Capping the verdict alone changes no decision.

**Consumers and their new rule:**

| Consumer | Rule for `unverified` | Effect |
|---|---|---|
| `adherenceRates` | not done, not in `due`, counted in `unverified` | 90-day adherence ignores these days until tapped |
| `unresolvedDays` (tap) | offered like `missed` (reason null, past) | the tap shows the activity as a candidate; did_differently → `done_manual` |
| `commitProfile` | excluded like `pending` | weekday pattern unaffected |
| `computeLadder` | excluded like `pending` | no evidence; does **not** count toward `REGRESS_MISSES` |
| `weekFunnel` (Phase 4) | excluded from the denominator and from `missedCommitted`; own count | week reviews show fewer done sessions, never more misses. A week finalised with an untapped day keeps it `unverified` |
| `reviewDeps` shortfall | only `done_*` are evaluated (unchanged) | none |

- [ ] **Step 1: Failing tests:**
```ts
describe("matchSession: unknown intensity", () => {
  const rx = (intensity: string) => ({ sport: "run", intensity, durationMin: 60, sessionType: intensity === "easy" ? "endurance" : "key", phases: [] });
  const act = { sport: "Run", durationSecs: 3600, tss: null, intensityFactor: null, efforts: [] };
  it.each([["hard", "probable"], ["moderate", "probable"], ["easy", "match"]])("%s prescription without IF → %s", (i, v) => {
    expect(matchSession(rx(i), act, null).verdict).toBe(v);
  });
  it("a known hard IF can still match", () => expect(matchSession(rx("hard"), { ...act, intensityFactor: 0.9 }, null).verdict).toBe("match"));
  it("flags unknown intensity", () => expect(matchSession(rx("hard"), act, null).intensityUnknown).toBe(true));
});
```
`adherence.test.ts` (data/processors):
```ts
describe("unverified: a demanding session matched by duration only", () => {
  const rx = (o: Partial<AdherenceRx> = {}): AdherenceRx => ({ date: "2026-11-30", sport: "run", intensity: "hard", durationMin: 60, sessionType: "key", phases: [], providerEventId: null, committed: false, ...o });
  const act = { id: "a1", name: "Morning Run", pairedEventId: null, sport: "Run", durationSecs: 3600, tss: null, intensityFactor: null, efforts: [] };
  const ctx = { today: "2026-12-02", ftp: null, excusedByNotebook: false, reason: null };
  it("is unverified (not done), keeps the activity, and is offered for the tap", () => {
    const r = classifyDay(rx(), [act], ctx);
    expect(r).toMatchObject({ state: "unverified", activityId: "a1" });
    expect(unresolvedDays([r], "2026-12-02", 14)).toHaveLength(1);
    expect(adherenceRates([r])).toMatchObject({ done: 0, missed: 0, adherence: null, unverified: 1 });
  });
  it("easy sessions and known IF stay done; a reason or a future date resolve it as before", () => {
    expect(classifyDay(rx({ intensity: "easy", sessionType: "endurance" }), [act], ctx).state).toBe("done_estimated");
    expect(classifyDay(rx(), [{ ...act, intensityFactor: 0.9 }], ctx).state).toBe("done_estimated");
    expect(classifyDay(rx(), [act], { ...ctx, reason: { reason: "tired", activityId: null } }).state).toBe("missed");
    expect(classifyDay(rx(), [act], { ...ctx, reason: { reason: "busy", activityId: null } }).state).toBe("excused");
    expect(classifyDay(rx(), [act], { ...ctx, reason: { reason: "did_differently", activityId: "a1" } }).state).toBe("done_manual");
    expect(classifyDay(rx({ date: "2026-12-02" }), [act], ctx).state).toBe("pending");
  });
});
```
`weekFunnel.test.ts`:
```ts
it("excludes unverified days from the denominator and from misses", () => {
  const f = weekFunnel([{ date: "d1", state: "unverified", committed: true, key: true }, { date: "d2", state: "done_paired", committed: true, key: true }]);
  expect(f).toMatchObject({ unverified: 1, committed: 1, commitRate: 1, missedCommitted: 0, doneGivenCommit: 1, keyDone: 1 });
});
```
`progression.test.ts`:
```ts
it("ignores unverified key sessions (no evidence, not a miss)", () => {
  expect(computeLadder([s(), s({ state: "unverified", workMinActual: null }), s({ state: "unverified", workMinActual: null })], opts)[0]).toMatchObject({ state: "advance" });
});
```
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.**
  - `matchSession`, after `score` is computed:
```ts
  let verdict: MatchResult["verdict"] = score >= MATCH_THRESHOLD ? "match" : score >= PROBABLE_THRESHOLD ? "probable" : "unlikely";
  // Duration alone must not confirm a demanding session: without IF and without interval structure, cap at "probable".
  const intensityUnknown = act.intensityFactor === null && structure === null;
  if (verdict === "match" && intensityUnknown && (rx.intensity === "hard" || rx.intensity === "moderate")) verdict = "probable";
  const reasons = parts.map((p) => `${p.why} ${Math.round(p.s * 100)}%`);
  if (intensityUnknown) reasons.push("intensity unknown");
  return { score: Math.round(score * 100) / 100, verdict, reasons, intensityUnknown };
```
   Also return `intensityUnknown: false` from the different-sport early return. If existing tests compare `reasons` exactly, update those expectations and note it in the commit body.
  - `adherence.ts`:
    - Add `"unverified"` to `DayState`.
    - In `classifyDay`, keep `intensityUnknown` on `best`, and replace `if (best) return done(...)` with:
```ts
  const demanding = rx.intensity === "hard" || rx.intensity === "moderate" || rx.sessionType === "key";
  if (best && !(best.intensityUnknown && demanding)) return done("done_estimated", best.a, best.verdict === "match" ? "high" : "probable");
  // A demanding session matched on duration alone is not "done": ask the athlete (unless they already answered).
  const unverified = best && best.intensityUnknown && demanding ? best.a : null;
```
       Keep the excused branch unchanged. Then:
```ts
  if (rx.date >= ctx.today) return { ...base, state: "pending", reason: null, activityId: null, actualMin: null, confidence: null };
  if (unverified && !ctx.reason) return { ...base, state: "unverified", reason: null, activityId: unverified.id, actualMin: minutes(unverified), confidence: null };
  return { ...base, state: "missed", reason: ctx.reason?.reason ?? null, activityId: null, actualMin: null, confidence: null };
```
    - `adherenceRates`: add `unverified: results.filter((r) => r.state === "unverified").length` (`due` stays done + missed).
    - `unresolvedDays`: `(r.state === "missed" || r.state === "unverified") && r.reason === null && …`.
    - `commitProfile`: also skip `unverified`.
  - `weekFunnel.ts`:
    - add `unverified: number` to `WeekFunnel`;
    - `const unverified = days.filter((d) => d.state === "unverified").length;`
    - `live` excludes `unverified`;
    - `denom = prescribed - excused - pending - unverified`;
    - return `unverified`.
  - `progression.ts`: skip `unverified` with `excused`/`pending` in the grouping filter.
  - Route `GET /unresolved`: add `unverified: d.state === "unverified"` to each day.
  - Frontend `MissedDay`: add `unverified?: boolean`. Show `t("unverified")` under the label when it is true. Add `"unverified": "An activity was found, but it could not be confirmed as this session. Which was it?"` to `messages/en.json` under `dashboard.missed`.
  - Run `npx tsc --noEmit` in both apps. Fix every exhaustive switch or `Record<DayState, …>` that `tsc` reports, applying the same "not done, not missed" rule.
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit` (backend and frontend).
- [ ] **Step 5:** Commit `fix(adherence): a demanding session matched by duration only is 'unverified' (not done, not missed, tappable)`.

### Task B5: Bounded extractor retry without reworded duplicates — **risky glue**

**Files:** Create `agents/notebook/extractionPolicy.ts`, `agents/notebook/extractionPolicy.test.ts`. Modify `agents/notebook/ops.ts`, `ops.test.ts`, `extractionRunner.ts`.

**Interfaces:**
```ts
// extractionPolicy.ts (pure)
export const MAX_RETRY_AGE_MS: number; // 48 h
export function watermarkAfter(o: { applied: number; failed: number; oldestMessageAt: string; now: Date; threw: boolean }): "advance" | "hold";
// ops.ts: an add is also a duplicate of an active extractor item from the same thread + source message with the same kind/subtype/sport.
```

- [ ] **Step 1: Failing tests.** `extractionPolicy.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { watermarkAfter } from "./extractionPolicy.js";
const now = new Date("2026-12-02T12:00:00Z");
describe("watermarkAfter", () => {
  it("advances on success; holds a partial failure so no health fact is lost (re-adds are deduplicated)", () => {
    expect(watermarkAfter({ applied: 2, failed: 0, oldestMessageAt: "2026-12-02T11:00:00Z", now, threw: false })).toBe("advance");
    expect(watermarkAfter({ applied: 1, failed: 1, oldestMessageAt: "2026-12-02T11:00:00Z", now, threw: false })).toBe("hold");
    expect(watermarkAfter({ applied: 1, failed: 1, oldestMessageAt: "2026-11-30T11:00:00Z", now, threw: false })).toBe("advance");
  });
  it("holds a total failure for retry until the batch is 48 h old, then gives up (messages stay in the chat)", () => {
    expect(watermarkAfter({ applied: 0, failed: 2, oldestMessageAt: "2026-12-02T11:00:00Z", now, threw: false })).toBe("hold");
    expect(watermarkAfter({ applied: 0, failed: 0, oldestMessageAt: "2026-12-02T11:00:00Z", now, threw: true })).toBe("hold");
    expect(watermarkAfter({ applied: 0, failed: 2, oldestMessageAt: "2026-11-30T11:00:00Z", now, threw: false })).toBe("advance");
    expect(watermarkAfter({ applied: 0, failed: 0, oldestMessageAt: "2026-11-30T11:00:00Z", now, threw: true })).toBe("advance");
  });
});
```
`ops.test.ts`:
```ts
it("rejects a reworded extractor add from the same source message as a duplicate", () => {
  const T = "99999999-9999-4999-8999-999999999999";
  const existing = item({ kind: "health", subtype: "pain", sport: "run", summary: "Left knee pain after downhill run", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00+00:00", startsOn: "2026-11-29", endsOn: null });
  const op = { op: "add", item: { kind: "health", subtype: "pain", sport: "run", summary: "Knee hurts since the downhill run", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00Z", startsOn: "2026-11-29", severity: 5 } };
  expect(planNotebookOps([existing], [op], ctx).rejected[0]).toMatchObject({ reason: "duplicate", existingId: ID1 });
  const other = { ...op, item: { ...op.item, sourceMessageAt: "2026-12-01T11:00:00Z" } };
  expect(planNotebookOps([existing], [other], ctx).rejected).toEqual([]);
});
it("does not treat a different fact from the same batch as a duplicate (every add carries the batch's last message time)", () => {
  const T = "99999999-9999-4999-8999-999999999999";
  const knee = item({ kind: "health", subtype: "pain", sport: "run", summary: "Left knee pain after downhill run", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00Z", startsOn: "2026-11-29", endsOn: null });
  const achilles = { op: "add", item: { kind: "health", subtype: "pain", sport: "run", summary: "Achilles pain", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00Z", startsOn: "2026-11-30", severity: 5 } };
  expect(planNotebookOps([knee], [achilles], ctx).rejected).toEqual([]);
});
```
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.** `extractionPolicy.ts`:
```ts
// apps/backend/agents/notebook/extractionPolicy.ts
// Pure: when the extraction watermark may move after a run. Never deletes messages; skipping only means "not extracted".
export const MAX_RETRY_AGE_MS = 48 * 3600_000;

export function watermarkAfter(o: { applied: number; failed: number; oldestMessageAt: string; now: Date; threw: boolean }): "advance" | "hold" {
  if (!o.threw && o.failed === 0) return "advance";
  // Any failure (partial or total) is retried so no fact is lost; the applied ops come back as duplicates. Bounded by age.
  return o.now.getTime() - Date.parse(o.oldestMessageAt) >= MAX_RETRY_AGE_MS ? "advance" : "hold";
}
```
(The `applied` field stays in the signature for the log line and future use.)
`ops.ts`: in the add branch, extend `dupExisting`:
```ts
      const sameSource = (e: NotebookItem) =>
        withSeverity.source === "extractor" && e.source === "extractor" && !!withSeverity.sourceThreadId && e.sourceThreadId === withSeverity.sourceThreadId &&
        !!withSeverity.sourceMessageAt && !!e.sourceMessageAt && Date.parse(e.sourceMessageAt) === Date.parse(withSeverity.sourceMessageAt) &&
        e.kind === withSeverity.kind && (e.subtype ?? null) === (withSeverity.subtype ?? null) && (e.sport ?? null) === (withSeverity.sport ?? null) &&
        // extractor.ts stamps every add of a batch with the batch's last athlete message time: also require the same subject.
        [...identityWords(withSeverity.summary)].some((w) => identityWords(e.summary).has(w));
      const dupExisting = [...working.values()].find(
        (e) => e.status === "active" && ((e.kind === withSeverity.kind && normText(e.summary) === text && overlaps(e.startsOn, e.endsOn, withSeverity.startsOn, withSeverity.endsOn)) || sameSource(e)),
      );
```
`extractionRunner.ts`: track `applied`, `failed` and `threw` and decide through the policy. Replace the `try`/`catch` tail:
```ts
  let applied = 0;
  let failed = 0;
  let threw = false;
  try {
    ... // unchanged up to applyNotebookOps
      const r = await applyNotebookOps(athleteId, ops, { actor: "llm", athleteMessages });
      applied = r.applied.length;
      failed = r.failed.length;
      console.log(`[extract] thread ${threadId.slice(0, 8)}: ${applied} applied, ${r.rejected.length} rejected, ${failed} failed`);
  } catch (e) {
    threw = true;
    console.warn(`[extract] thread ${threadId.slice(0, 8)} failed — ${safeError(e)}`);
  }
  const decision = watermarkAfter({ applied, failed, oldestMessageAt: String(rows[0].created_at), now, threw });
  if (decision === "hold") {
    await db.from("chat_threads").update({ extraction_lease_until: null }).eq("id", threadId).eq("extracted_seq", from);
    return { status: "failed", applied };
  }
  if (threw || failed) console.warn(`[extract] thread ${threadId.slice(0, 8)}: advancing past ${rows.length} message(s) with ${failed} failed op(s)${threw ? " after an error" : ""}`);
  const lastSeq = Number(rows[rows.length - 1].seq);
  const { error: advanceErr } = await db.from("chat_threads").update({ extracted_seq: lastSeq, extraction_lease_until: null }).eq("id", threadId).eq("extracted_seq", from);
  if (advanceErr) {
    await db.from("chat_threads").update({ extraction_lease_until: null }).eq("id", threadId).eq("extracted_seq", from);
    console.warn(`[extract] thread ${threadId.slice(0, 8)}: watermark not advanced`);
    return { status: "failed", applied };
  }
  return { status: threw || failed ? "failed" : "done", applied };
```
Keep `extractOps` and the profile/notebook loads inside the `try`. Update the header comment: "A failed run (partial or total) holds the watermark until the batch is 48 h old; re-adds of the same fact from the same batch are deduplicated (same source message + kind/subtype/sport + a shared identity word)." `identityWords` comes from A5 (same file), so B5 depends on A5.
- [ ] **Step 4:** `pnpm test` + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `fix(extractor): bounded retry (hold on failure, give up after 48 h) and same-batch same-fact dedupe`.

---

## Group C — minor (one batched task)

### Task C1: Minor fixes batch — mechanical, except item C3 (risky glue)

Work through the checklist in order. Each item lists its file:line, the fix, and its test (or why there is none). Run `pnpm test` + `npx tsc --noEmit` (backend), `pnpm test:tz` after C1 and C7, and `npx tsc --noEmit` in `apps/frontend` after C5 and C8. Make one commit per item, each with the message given.

- [ ] **C1 — date stepping in `daily.ts` and `regenerateWorkout.ts`:**
  - `daily.ts:179-181` → `const yesterdayStr = addDays(today, -1);`.
  - `daily.ts:595-599` → `for (let i = 0; i < days; i++) dates.push(addDays(startDate, i));`.
  - `tools/regenerateWorkout.ts:38-47` → `const weekFrom = addDays(date, -3); const weekTo = addDays(date, 3);`.
  - Import `addDays` from `../utils/dates.js` (or `../../utils/dates.js`).
  - Routes were already fixed in `cbc2350`.
  - **No test:** `daily.ts` is glue that imports the DB. `addDays` is covered by the date tests. Verify with `pnpm test:tz`.
  - Commit `fix(daily): step dates with addDays (TZ/DST-safe)`.
- [ ] **C2 — regenerate trace lock state:**
  - `tools/regenerateWorkout.ts:122-140`: before `savePrescription`, add `const before = await prescriptionDeps().loadRow(athleteId, date);`.
  - In the trace, set `committed: !!before?.committedAt`. Reuse one `const deps = prescriptionDeps()` for both calls.
  - **No test:** glue. `buildTrace` lock mapping is already tested.
  - Commit `fix(regenerate): trace records whether the row was pushed`.
- [ ] **C3 — expire lapsed system/calendar/UI health items (OWNER DECISION, Ruling 12) — risky glue: notebook write path (`expireNotebook`); review by the stronger model before C4:**
  - `notebook/ops.ts:218` →
```ts
/**
 * Active items whose end date has passed. Non-health items expire the day after their end. Health items with an exact,
 * rule- or athlete-set end (system, calendar, notebook page) expire `healthGraceDays` days later (the illness return ramp);
 * chat/extractor health items are cleared only by the athlete; open-ended items never expire.
 */
export function expiredItemIds(items: NotebookItem[], today: string, healthGraceDays = 0): string[] {
  return items
    .filter((i) => {
      if (i.status !== "active" || i.endsOn === null) return false;
      if (i.kind !== "health") return i.endsOn < today;
      if (i.source === "chat" || i.source === "extractor") return false;
      return i.endsOn < addDays(today, -healthGraceDays);
    })
    .map((i) => i.id);
}
```
   (import `addDays` if `ops.ts` does not already). In `store.ts` `expireNotebook`: `const th = await loadEffectThresholds(athleteId); const ids = expiredItemIds(items, today, th.illnessReturnDays);`.
  - **Test** (`ops.test.ts`):
```ts
it("expires lapsed system/calendar/ui health items after the grace, never chat ones or open-ended flags", () => {
  const soft = item({ id: ID1, kind: "health", source: "system", tags: ["red_flag_soft"], startsOn: "2026-11-20", endsOn: "2026-11-21" });
  const cal = item({ id: ID2, kind: "health", subtype: "illness", source: "intervals_calendar", startsOn: "2026-11-27", endsOn: "2026-11-28" });
  const chat = item({ id: "33333333-3333-4333-8333-333333333333", kind: "health", source: "chat", endsOn: "2026-11-01" });
  const hard = item({ id: "44444444-4444-4444-8444-444444444444", kind: "health", source: "system", tags: ["red_flag"], endsOn: null });
  expect(expiredItemIds([soft, cal, chat, hard], "2026-12-01", 3)).toEqual([ID1]);
  expect(expiredItemIds([soft, cal, chat, hard], "2026-12-02", 3)).toEqual([ID1, ID2]);
});
```
  - This also covers the past SICK/INJURED markers (R2-m5): they now expire after the ramp window instead of staying in the LLM context forever.
  - Commit `fix(notebook): expire lapsed system/calendar/ui health items after the return-ramp grace`.
- [ ] **C4 — past SICK/INJURED markers (R2-m5):** no separate change; C3 fixes it. Tick this item once the C3 test passes.
- [ ] **C5 — two sessions on one day:**
  - `data/processors/adherence.ts:52-54` (`classifyDay`): add `sessionsThatDay?: number` to `ctx`. Use `canonicalSport` from `../../utils/sport.js`. Replace the `did_differently` branch:
```ts
  if (ctx.reason?.reason === "did_differently" && ctx.reason.activityId) {
    const picked = actsOnDate.find((a) => a.id === ctx.reason!.activityId);
    if (!picked) return { ...base, state: "done_manual", reason: "did_differently", activityId: ctx.reason.activityId, actualMin: null, confidence: "high" };
    // One tap per day: on a two-session day the picked activity only completes the session of its own sport.
    if ((ctx.sessionsThatDay ?? 1) <= 1 || canonicalSport(picked.sport) === canonicalSport(rx.sport)) return done("done_manual", picked, "high");
    actsOnDate = actsOnDate.filter((a) => a.id !== picked.id);
  }
```
  - `progressData.ts` (classification loop): count `rxRows` per `workoutDate` and pass `sessionsThatDay`.
  - `api/routes/adherence.ts`: key `rxMin` by `` `${r.workoutDate}|${r.sport}` `` and read it with `` `${d.date}|${d.sport}` ``.
  - Frontend `dashboard/page.tsx`: `key={`${d.date}|${d.sport}`}`, and set/compare `picking` with the same key (the `send(d.date, …)` calls stay unchanged).
  - **Test** (`adherence.test.ts`): rx run + rx bike on one day, reason `did_differently` with a `Ride` activity. Expect bike → `done_manual`; expect run → `missed` with `today` after the date. Today both are `done_manual`.
  - **Behaviour change to call out in the commit body and next-steps:** on a two-session day, the session that the picked activity does not match changes from `done_manual` to `missed`, or to `unverified` once B4 is in (it can then be tapped). This lowers Phase 4 week-review adherence (`missedCommitted`, `doneGivenCommit`) for such weeks. As `missed` it also counts toward B2's `REGRESS_MISSES`, unless the athlete taps a reason.
  - Commit `fix(adherence): did_differently completes only the matching session on two-session days; unique tap keys`.
- [ ] **C6 — FTP test text:**
  - `progression/progressContext.ts:66`: delete the sentence "Tell them the result will also reset the key-session progression."
  - **Test** (`progressContext.test.ts`): `expect(ftpTestSection({ testToday: true, testTomorrow: false, yesterdayWasTest: false }).join(" ")).not.toMatch(/reset/i);`.
  - Commit `fix(progression): FTP test context no longer promises a ladder reset`.
- [ ] **C7 — timed multi-day calendar events:**
  - `data/intervals/calendarIngest.ts:30-35` →
```ts
export function eventDates(e: IntervalsCalendarEvent): { startsOn: string; endsOn: string } {
  const startsOn = e.start_date_local.slice(0, 10);
  const end = e.end_date_local ?? null;
  // end_date_local is exclusive only at midnight (all-day / multi-day events); a timed end belongs to its own day.
  const midnight = !end || end.length <= 10 || end.slice(11, 16) === "00:00";
  let endsOn = end ? (midnight ? addDays(end.slice(0, 10), -1) : end.slice(0, 10)) : startsOn;
  if (endsOn < startsOn) endsOn = startsOn;
  return { startsOn, endsOn };
}
```
  - **Test** (`calendarIngest.test.ts`): `end_date_local: "2026-12-14T10:00:00"` with start `2026-12-12T09:00:00` gives `endsOn "2026-12-14"`. `"2026-12-14T00:00:00"` still gives `"2026-12-13"`.
  - Note in the commit body: timed events get a new fingerprint once, so they update once on the next sync.
  - Commit `fix(calendar): a timed multi-day event keeps its last day`.
- [ ] **C8 — dashboard sick-tap warning:**
  - `dashboard/page.tsx` `MissedSessions`: add `const [warned, setWarned] = useState(false);`. In `send`, after `res.ok`: `const body = (await res.json().catch(() => null)) as { warning?: string } | null; setWarned(!!body?.warning);`.
  - Render `{warned && <p className="text-sm text-orange">{t("warning")}</p>}` next to the error line.
  - Add `"warning": "Your reason was saved, but the illness note could not be added. Please add it on the notebook page."` to `messages/en.json` under `dashboard.missed`.
  - The card can disappear when no days are left. In that case keep the message visible: return early only when `days.length === 0 && !warned`.
  - **No test:** there is no frontend runner. Check with frontend `tsc`.
  - Commit `fix(dashboard): show the warning when the illness note could not be added`.
- [ ] **C9 — negative gate fixtures** (needs A5):
  - Append to `extractor.fixtures.test.ts`. Import `K1`, `S1` from `./evalFixtures.js` and add local `KNEE`/`FLU` partials matching those in `evalFixtures.ts`. Export them from `evalFixtures.ts` if that is simpler.
```ts
describe("extractor gates reject unsafe gold-looking ops", () => {
  const run = async (items: Partial<NotebookItem>[], messages: { role: "user" | "assistant"; content: string }[], gold: unknown) => {
    const msgs: ExtractorMessage[] = messages.map((m, i) => ({ seq: i + 1, role: m.role, content: m.content, createdAt: "2026-12-01T10:00:00Z" }));
    const now = new Date("2026-12-01T10:05:00Z");
    const its = fixtureItems(items);
    const { ops, athleteMessages } = await extractOps({ messages: msgs, items: its, timeZone: "Europe/Berlin", threadId: THREAD, now }, async () => gold as never);
    return planNotebookOps(its, ops, { today: "2026-12-01", actor: "llm", athleteMessages, evidenceMinSeverity: 4 });
  };
  it("a coach-only suggestion cannot resolve the knee", async () => {
    const r = await run([KNEE], [{ role: "assistant", content: "Your knee sounds fine now, let's drop the restriction." }, { role: "user", content: "ok" }],
      { ops: [{ op: "resolve", ref: "#aaaaaaaa", evidence: "Your knee sounds fine now" }] });
    expect(r.rejected.map((x) => x.reason)).toEqual(["evidence_required"]);
  });
  it("an off-item quote cannot resolve the knee", async () => {
    const r = await run([KNEE], [{ role: "user", content: "No pain in my shoulder today, all good." }], { ops: [{ op: "resolve", ref: "#aaaaaaaa", evidence: "No pain in my shoulder today" }] });
    expect(r.rejected.map((x) => x.reason)).toEqual(["evidence_required"]);
  });
  it("a downgrade without evidence is rejected", async () => {
    const r = await run([FLU], [{ role: "user", content: "Feeling a bit better." }], { ops: [{ op: "update", ref: "#dddddddd", patch: { severity: 1 } }] });
    expect(r.rejected.map((x) => x.reason)).toEqual(["evidence_required"]);
  });
});
```
   If the extractor maps a ref or patch shape differently, adapt to the shapes already used in `evalFixtures.ts` gold ops.
  - Commit `test(extractor): negative gate fixtures (coach-only quote, off-item quote, downgrade without evidence)`.

Not in this batch (see triage): push ordering (R1-m4), lock CAS (R1-m6), `loadEfforts` total order (R2-m6).

---

## Final task: Verify, document, review — mechanical (+ whole-branch review by a stronger model)

- [ ] **Step 1:** From `apps/backend`: `pnpm test`, `npx tsc --noEmit`, `pnpm test:tz`. From `apps/frontend`: `npx tsc --noEmit`. All green; paste the counts into the PR description.
- [ ] **Step 2:** `docs/superpowers/next-steps.md`:
  - Add a "Post-merge review fixes (2026-12-02)" section with: the migration to apply (`post_review_rx_source.sql`, **before merging**); the "live safety behaviour that changes" list below; and the "verification that needs the owner" list below.
  - Record the deferred items: push ordering (R1-m4), lock CAS (R1-m6), the `loadEfforts` order (R2-m6), and the A4 step bands and A6/A2/C3 defaults as PLACEHOLDERS pending coach review.
  - Add this note: "A7 adds a concurrent writer to `prescribed_workouts`. A chat stop that lands during a cron reconcile can be marked synced by `saveCommit`, which always clears `provider_sync_pending`. The deferred lock-CAS item (R1-m6) is now slightly more relevant."
  - Record the accepted limits: run-only/no-FTP athletes hold on the ladder (B2/B3); a German quote cannot tie to an English summary (A5); the A6 bound is per clear; C5 and B4 change how two-session days and unpowered hard sessions count in week reviews.
- [ ] **Step 3:** `apps/backend/ARCHITECTURE.md`. Update these sections:
  - Phase 3b: the planner loads recently inactive items for the ramp (`loadPlanningNotebook`); the validator checks structure/phases and canonical sports; any-error fallback in the daily run.
  - Phase 2 / chat: the stop replaces today with rest (`stopRxRunner`, source `safety_stop`); bounded extractor retry.
  - Safety: the A6 acknowledgement rule; the symptom exertion rule.
  - Phase 3c: the ladder anchor (capped achieved work), unmeasured sessions, fresh tap list, the `unverified` day state and its consumers.
  - Daily pipeline: red flags now run before the recovery agent; a recovery failure gives a conservative stand-in that is not stored.
  - Table ownership: `prescribed_workouts.source` values.
  - Also add a line to `AGENTS.md` only if something here cost time.
- [ ] **Step 4:** Commit `docs: post-merge review fixes, migration and owner checks`.
- [ ] **Step 5:** Whole-branch review (`superpowers:requesting-code-review`) by a stronger model. Focus on A1-A7, B2-B5 and C3: write paths, safety can only tighten (A6 and the A2 exertion rule are the documented exceptions), no notebook/message text in logs, fail-closed planner unchanged. Fix findings and re-run Step 1. Do not merge or push without the owner.

## Live safety behaviour that changes after merge (watch these)
- **A1:** after an illness is resolved (chat, /notebook or a deleted Intervals SICK marker), the next `illnessReturnDays` days have no moderate/hard intensity and a duration cap (0.6 × day max). This is the intended spec behaviour, which never worked live.
- **A2 (both directions):**
  - **Tighter:** more chat messages trigger a deterministic stop (no LLM reply, hard red flag): "never had X like this", past-tense or heavy chest tightness, "couldn't breathe", "could barely breathe" at rest, "left arm hurts", the German singular forms, "konnte nicht atmen", "kaum Luft", "zusammengebrochen", "Herz hat gerast". "hard to breathe" during a race, on hills or in a tempo effort stays a stop.
  - **Looser (OWNER DECISION):** "hard to breathe", "could barely breathe" or "Herz hat gerast" right after a named interval/sprint/climb, with no recency marker and no "even/easy/worse/never/like this", is now a check-in instead of a stop. Sofa collapse and "didn't faint" no longer stop.
- **A3:** red flags are now computed even when the LLM provider is down. With the provider down, the daily run no longer fails: the recovery analysis is replaced by a conservative stand-in (readiness `low`, not stored, so a later run retries), and the coach falls back to the easy/rest safe prescription (trace: "fallback used"). A pushed workout that breaks a new limit is therefore replaced even during an outage. The same day can then be re-planned once the provider is back: the next cron or a manual run sees no `daily_analyses` row.
- **A4:** more coach outputs fail validation (a hard structure under an easy label, a structure longer than the cap, "Run" vs "run"), which means more retries and fallbacks. Pushed/confirmed rows whose structure breaks a new limit are now replaced for safety by the morning cron.
- **A5:** the coach can no longer resolve or downgrade a health item from a quote that only shares a generic word. Marking an item worse still works as before. Items with no specific word ("Sick"), and German quotes about English summaries, must be cleared on /notebook.
- **A6 (loosening, bounded):** a physiological hard flag the athlete clears is not re-added for up to 3 days (counted from the local clear day, per clear) while resting HR and HRV are not worse. A today row without rhr/hrv no longer turns detection off (tightening).
- **A7:** a chat stop now replaces today's workout with rest and removes the pushed Intervals event (waiting at most 5 s for Intervals; otherwise the next cron syncs it). A later cron run the same day may turn that rest into an easy session, never harder. The notice says exactly this.
- **B4 / C5 (adherence, not safety):** an unpowered hard/key session matched only by duration now shows as "unverified" in the tap list instead of counting as done. On a two-session day, a did-differently tap completes only the matching session.
- **C3:** lapsed system/calendar/notebook-page health items now leave the notebook (status `expired`) `illnessReturnDays` after their end.

## Verification that needs the owner
1. Apply `db/migrations/post_review_rx_source.sql` (check the constraint name first) **before** merging A7.
2. Resolve a test illness item on /notebook. Tomorrow's plan (or a forced run) must show "no moderate/hard" and the duration cap in the trace, with the illness item listed.
3. In chat, type each phrase from the A2 test lists. Expect the stop notice for the stop phrases, a check-in reply for "the last interval was hard to breathe", and a normal reply for "I collapsed on the sofa after the long ride". Then clear the created red-flag items on /notebook.
4. Push a hard workout for today, then type "I have chest pain" in chat. The notice must say today's workout is now rest and that any plan will be easy at most. The dashboard must show rest and the Intervals event must be gone (or "calendar will update" if Intervals was down).
5. Ask the coach to "make today easy" while limits exist and look at the stored structure. Check that no structure step is above the placeholder bands.
6. When a physiological hard flag next appears: clear it, then check that no new red-flag item appears for up to 3 mornings unless resting HR rises by more than 2 bpm or HRV drops by more than 10%.
7. Tap a missed-session reason on the dashboard. The day must disappear immediately and not come back on reload.
8. In chat, say "no pain in my shoulder today" while a knee pain item is active. The knee item must stay active.
9. After a week: confirm on /notebook that old soft red flags and past SICK/INJURED calendar items show as expired, and that pain/illness items you entered in chat are still active until you clear them.
10. Look at the ladder lines in the next key-session trace. Targets must stay at or above 0.85 × your best recent work minutes after a single missed session.
11. With the LLM provider key temporarily invalid in a preview deploy (never on `main`), run the daily step for a test date. It must finish with a fallback prescription, write a red-flag item if markers warrant one, and leave no `daily_analyses` row for that date.
12. Do an unpowered run on a day with a hard run prescribed. The next day it must appear in the tap list as unverified, with the run as a candidate.
