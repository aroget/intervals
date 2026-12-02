/**
 * Daily Cycle — the single orchestrator for "sync, then analyze".
 *
 * Before this existed, that two-step sequence was reimplemented three
 * different ways with three different failure behaviors:
 *   - `pnpm morningsync` (`sync && analyze`) — shell short-circuit, correct.
 *   - `POST /sync` (api/routes/sync.ts) — chained inline with try/catch, correct.
 *   - GitHub Actions cron — two SEPARATE scheduled workflows 30 minutes apart
 *     (daily-sync.yml, daily-analysis.yml), with no dependency between them.
 *     If sync failed or ran long, analysis still fired on stale/partial data.
 *
 * Every entry point (CLI, HTTP route, cron) should call `runFullDailyCycle`
 * instead of re-chaining `runSync`/`runDailyAnalysis` itself, so sync and
 * analysis are always sequenced the same way and analysis never runs
 * against a sync that didn't succeed.
 *
 * Called by: `pnpm daily-cycle` (CLI), `POST /sync` (api/routes/sync.ts),
 * and the `daily-cycle` GitHub Actions workflow.
 * Calls: runSync (data/sync/pipeline.ts) → runDailyAnalysis (agents/daily.ts).
 */
import "dotenv/config";
import { runSync } from "../data/sync/pipeline.js";
import { runDailyAnalysis } from "./daily.js";
import { expireNotebook } from "./notebook/store.js";
import { runExtractionCatchUp } from "./notebook/extractionRunner.js";
import { syncCalendar } from "../data/intervals/calendarSync.js";
import { reconcileCommitted } from "./prescriptions/reconcile.js";
import { reconcileDeps } from "./prescriptions/prescriptionDeps.js";
import { loadProfile } from "../db/loaders.js";
import { todayFor } from "../utils/dates.js";
import { runWeekBoundary } from "./review/weekBoundaryRunner.js";
import { shouldRunBoundary } from "./review/weekBoundary.js";

const ATHLETE_ID = process.env.INTERVALS_ATHLETE_ID!;

export async function runFullDailyCycle(
  athleteId: string = ATHLETE_ID,
  opts: { full?: boolean; force?: boolean; boundary?: boolean } = {},
): Promise<void> {
  console.log("[dailyCycle] Starting sync...");
  await runSync({ full: opts.full });
  console.log("[dailyCycle] Sync complete — starting analysis...");
  try {
    const profile = await loadProfile(athleteId);
    const expired = await expireNotebook(athleteId, todayFor(profile.timezone ?? "UTC", new Date()));
    if (expired) console.log(`[dailyCycle] Expired ${expired} notebook item(s)`);
  } catch (err) {
    // Best effort: the notebook table may not exist yet, and expiry must never block the daily analysis.
    console.warn("[dailyCycle] notebook expiry skipped:", err instanceof Error ? err.message : err);
  }
  try {
    const r = await reconcileCommitted(reconcileDeps(), athleteId);
    if (r.pushed || r.deleted || r.failed) console.log("[dailyCycle] Intervals reconcile:", r);
  } catch (err) {
    console.warn("[dailyCycle] reconcile skipped:", err instanceof Error ? err.message : err); // best effort
  }
  try {
    const cal = await syncCalendar(athleteId);
    if (cal.ingested || cal.updated || cal.resolved || cal.proposed) console.log(`[dailyCycle] Calendar sync:`, cal);
  } catch (err) {
    // Best effort: a calendar or table problem must never block the daily analysis.
    console.warn("[dailyCycle] calendar sync skipped:", err instanceof Error ? err.message : err);
  }
  try {
    const caughtUp = await runExtractionCatchUp(athleteId);
    if (caughtUp) console.log(`[dailyCycle] Extraction catch-up applied ${caughtUp} notebook change(s)`);
  } catch (err) {
    // Best effort: must never block the daily analysis.
    console.warn("[dailyCycle] extraction catch-up skipped:", err instanceof Error ? err.message : err);
  }
  try {
    await runDailyAnalysis(
      athleteId,
      undefined,
      undefined,
      undefined,
      opts.force,
    );
  } finally {
    // Weekly review runs even if analysis threw; a review failure must never mask the analysis error.
    try {
      if (shouldRunBoundary(opts)) {
        const r = await runWeekBoundary(athleteId);
        console.log(`[dailyCycle] Week boundary: computed=${r.computed} finalized=${r.finalized} superseded=${r.superseded} incomplete=${r.incomplete} skipped=${r.skipped ?? "no"}`);
      }
    } catch (err) {
      console.warn("[dailyCycle] week boundary skipped:", err instanceof Error ? err.name : "error");
    }
  }
  console.log("[dailyCycle] Complete");
}

// Only run if this file is executed directly (not imported)
if (import.meta.url === `file://${process.argv[1]}`) {
  const full = process.argv.includes("--full");
  const force = process.argv.includes("--force");
  const boundary = !process.argv.includes("--no-boundary");
  runFullDailyCycle(undefined, { full, force, boundary }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
