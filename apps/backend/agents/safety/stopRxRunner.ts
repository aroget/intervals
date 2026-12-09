// apps/backend/agents/safety/stopRxRunner.ts
// Glue: apply the stop replacement through the single prescription write path, then try to update Intervals for at most
// RECONCILE_WAIT_MS so the safety notice is never held up by the provider (the row stays sync-pending for the cron).
import { prescriptionDeps, reconcileDeps } from "../prescriptions/prescriptionDeps.js";
import { savePrescription } from "../prescriptions/save.js";
import { reconcileCommitted } from "../prescriptions/reconcile.js";
import { db } from "../../db/client.js";
import { planStopReplacement, sessionDoneToday, STOP_REASON } from "./stopRx.js";
import type { StopReplace } from "./stopNotice.js";

const RECONCILE_WAIT_MS = 5_000;

/** A stop must fail towards safety: on a lookup error treat the day as not done (and replace). */
async function doneToday(athleteId: string, today: string, rxSport: string | null, rxMin: number | null): Promise<boolean> {
  try {
    const { data, error } = await db.from("activities").select("sport, duration_secs").eq("athlete_id", athleteId).eq("activity_date", today);
    if (error) throw new Error("lookup");
    const acts = ((data ?? []) as { sport: string | null; duration_secs: number | null }[]).map((a) => ({ sport: a.sport, minutes: a.duration_secs === null ? null : a.duration_secs / 60 }));
    return sessionDoneToday(rxSport, rxMin, acts);
  } catch (e) {
    console.warn("[chat] stop done-today lookup failed:", e instanceof Error ? e.name : "error");
    return false;
  }
}

export async function replaceTodayForStop(athleteId: string, today: string): Promise<StopReplace> {
  try {
    const deps = prescriptionDeps();
    const row = await deps.loadRow(athleteId, today);
    if (!row || row.intensity === null || row.intensity === "rest") return "none";
    const done = await doneToday(athleteId, today, row.sport, row.durationMin);
    const content = planStopReplacement(row, new Date().toISOString(), done);
    if (!content) return done ? "done_already" : "none";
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
