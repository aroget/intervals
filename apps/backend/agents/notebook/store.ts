// apps/backend/agents/notebook/store.ts
// The ONLY writer of athlete_notebook. All validation lives in the pure planNotebookOps.
import { db } from "../../db/client.js";
import { loadProfile } from "../../db/loaders.js";
import { getThreshold, loadAthleteSettings } from "../../settings/loadSettings.js";
import { thresholdValue } from "../../settings/thresholds.js";
import { todayFor } from "../../utils/dates.js";
import { rampLoadSince, type EffectThresholds } from "./effects.js";
import { classifyWriteError } from "./writeErrors.js";
import { fromNotebookRow, toNotebookPatchRow, toNotebookRow } from "./mapper.js";
import { expiredItemIds, planNotebookOps, type Actor, type RejectedOp } from "./ops.js";
import type { NotebookItem } from "./types.js";

/** Items that can shape a plan for `date`: active ones plus those resolved/expired recently enough to drive the illness return ramp. */
export async function loadPlanningNotebook(athleteId: string, date: string, th: EffectThresholds): Promise<NotebookItem[]> {
  return loadNotebook(athleteId, { includeInactiveSince: rampLoadSince(date, th) });
}

export async function loadNotebook(athleteId: string, opts: { includeInactiveSince?: string } = {}): Promise<NotebookItem[]> {
  if (opts.includeInactiveSince !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(opts.includeInactiveSince)) {
    throw new Error("loadNotebook: includeInactiveSince must be YYYY-MM-DD");
  }
  const base = db.from("athlete_notebook").select("*").eq("athlete_id", athleteId);
  const filtered = opts.includeInactiveSince
    ? base.or(`status.eq.active,updated_at.gte.${opts.includeInactiveSince}`)
    : base.eq("status", "active");
  const { data, error } = await filtered.order("priority", { ascending: false }).order("created_at", { ascending: false });
  if (error) throw new Error(`loadNotebook: ${error.message}`);
  return (data ?? []).map(fromNotebookRow);
}

export async function applyNotebookOps(
  athleteId: string,
  ops: unknown[],
  opts: { actor: Actor; athleteMessages?: string[]; today?: string; extractionWindowStart?: string | null },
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
    extractionWindowStart: opts.extractionWindowStart ?? null,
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

export async function expireNotebook(athleteId: string, today: string): Promise<number> {
  const items = await loadNotebook(athleteId);
  const th = await loadEffectThresholds(athleteId);
  const ids = expiredItemIds(items, today, th.illnessReturnDays);
  if (!ids.length) return 0;
  const now = new Date().toISOString();
  const { data, error } = await db
    .from("athlete_notebook")
    .update({ status: "expired", updated_at: now })
    .in("id", ids)
    .eq("athlete_id", athleteId)
    .eq("status", "active")
    .select("id");
  if (error) throw new Error(`notebook expire: ${error.message}`);
  return data?.length ?? 0;
}
