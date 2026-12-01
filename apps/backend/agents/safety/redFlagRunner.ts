// apps/backend/agents/safety/redFlagRunner.ts
// Glue: evaluate the physiological tiers for today and persist the red-flag notebook item through the single write path.
import type { WellnessLog } from "@intervals/shared/types";
import { loadAthleteSettings } from "../../settings/loadSettings.js";
import { thresholdValue } from "../../settings/thresholds.js";
import { loadNotebook, applyNotebookOps } from "../notebook/store.js";
import { evaluatePhysio, planRedFlagItem, type RedFlagThresholds, type Tier } from "./redFlags.js";

export async function loadRedFlagThresholds(athleteId: string): Promise<RedFlagThresholds> {
  const s = await loadAthleteSettings(athleteId);
  return {
    rhrSoftDelta: thresholdValue("redflag.rhr_soft_delta_bpm", s), rhrSoftDays: thresholdValue("redflag.rhr_soft_days", s),
    rhrHardDelta: thresholdValue("redflag.rhr_hard_delta_bpm", s), rhrHardDays: thresholdValue("redflag.rhr_hard_days", s),
    hrvSoftSd: thresholdValue("redflag.hrv_soft_sd", s), hrvSoftDays: thresholdValue("redflag.hrv_soft_days", s),
    softToHardDays: thresholdValue("redflag.soft_to_hard_days", s),
  };
}

export async function runPhysioRedFlags(athleteId: string, logs: WellnessLog[], today: string): Promise<{ tier: Tier; added: boolean }> {
  try {
    const th = await loadRedFlagThresholds(athleteId);
    const { tier, reasons } = evaluatePhysio(logs.map((l) => ({ date: l.logDate, hrv: l.hrv, rhr: l.rhr })), today, th);
    if (tier === "none") return { tier, added: false };
    const item = planRedFlagItem(await loadNotebook(athleteId), tier, today, reasons);
    if (!item) return { tier, added: false };
    const r = await applyNotebookOps(athleteId, [{ op: "add", item }], { actor: "system", today });
    console.log(`[redflag] tier ${tier}: ${r.applied.length} item(s) added`); // no notebook text in logs
    return { tier, added: r.applied.length > 0 };
  } catch (err) {
    console.warn("[redflag] skipped:", err instanceof Error ? err.name : "error"); // never blocks the daily step
    return { tier: "none", added: false };
  }
}
