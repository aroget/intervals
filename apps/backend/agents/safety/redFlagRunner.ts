// apps/backend/agents/safety/redFlagRunner.ts
// Glue: evaluate the physiological tiers for today and persist the red-flag notebook item through the single write path.
import type { WellnessLog } from "@intervals/shared/types";
import { loadAthleteSettings } from "../../settings/loadSettings.js";
import { thresholdValue } from "../../settings/thresholds.js";
import { loadNotebook, applyNotebookOps } from "../notebook/store.js";
import { addDays } from "../../utils/dates.js";
import { acknowledgedFlag, evaluatePhysio, planRedFlagItem, type AckThresholds, type RedFlagThresholds, type Tier } from "./redFlags.js";

export async function loadRedFlagThresholds(athleteId: string): Promise<RedFlagThresholds> {
  const s = await loadAthleteSettings(athleteId);
  return {
    rhrSoftDelta: thresholdValue("redflag.rhr_soft_delta_bpm", s), rhrSoftDays: thresholdValue("redflag.rhr_soft_days", s),
    rhrHardDelta: thresholdValue("redflag.rhr_hard_delta_bpm", s), rhrHardDays: thresholdValue("redflag.rhr_hard_days", s),
    hrvSoftSd: thresholdValue("redflag.hrv_soft_sd", s), hrvSoftDays: thresholdValue("redflag.hrv_soft_days", s),
    softToHardDays: thresholdValue("redflag.soft_to_hard_days", s),
  };
}

export async function loadAckThresholds(athleteId: string): Promise<AckThresholds> {
  const s = await loadAthleteSettings(athleteId);
  return { days: thresholdValue("redflag.ack_days", s), rhrMarginBpm: thresholdValue("redflag.ack_rhr_margin_bpm", s), hrvMarginPct: thresholdValue("redflag.ack_hrv_margin_pct", s) };
}

export async function runPhysioRedFlags(athleteId: string, logs: WellnessLog[], today: string, timeZone: string): Promise<{ tier: Tier; added: boolean; acknowledged: boolean }> {
  try {
    const th = await loadRedFlagThresholds(athleteId);
    const points = logs.map((l) => ({ date: l.logDate, hrv: l.hrv, rhr: l.rhr }));
    const { tier, reasons } = evaluatePhysio(points, today, th);
    if (tier === "none") return { tier, added: false, acknowledged: false };
    // Fail closed: any error in the acknowledgement lookup means "not acknowledged", so the flag is re-added.
    let acknowledged = false;
    let items: Awaited<ReturnType<typeof loadNotebook>>;
    try {
      const ack = await loadAckThresholds(athleteId);
      items = await loadNotebook(athleteId, { includeInactiveSince: addDays(today, -(ack.days + 1)) });
      acknowledged = acknowledgedFlag(items, points, today, ack, timeZone);
      if (acknowledged) console.log(`[redflag] tier ${tier}: not re-added, cleared by the athlete within ${ack.days} days and markers not worse`);
    } catch (err) {
      console.warn("[redflag] acknowledgement skipped:", err instanceof Error ? err.name : "error");
      items = await loadNotebook(athleteId);
    }
    const item = planRedFlagItem(items, tier, today, reasons, { acknowledged });
    if (!item) return { tier, added: false, acknowledged };
    const r = await applyNotebookOps(athleteId, [{ op: "add", item }], { actor: "system", today });
    console.log(`[redflag] tier ${tier}: ${r.applied.length} item(s) added`); // no notebook text in logs
    return { tier, added: r.applied.length > 0, acknowledged: false };
  } catch (err) {
    console.warn("[redflag] skipped:", err instanceof Error ? err.name : "error"); // never blocks the daily step
    return { tier: "none", added: false, acknowledged: false };
  }
}
