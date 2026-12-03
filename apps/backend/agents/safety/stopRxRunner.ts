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
