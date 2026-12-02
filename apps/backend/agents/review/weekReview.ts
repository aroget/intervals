import type { WeekFunnel } from "../../data/processors/weekFunnel.js";
import type { WeekStatus } from "../../data/processors/wellnessWeek.js";

export type FlagName = "hrv_suppressed" | "sleep_debt" | "load_stress" | "subjective_strain" | "easier_than_prescribed";
export type Tier = "ok" | "strained" | "debt" | "insufficient";
export type Cause = "external" | "training" | "unexplained" | "adherence" | "none";
export interface Stressor { id: string; kind: string; subtype: string | null }
export interface ReviewThresholds {
  loadWeekRatio: number; loadMinPriorWeeks: number; rpeHigh: number; rpeEasySessions: number;
  shortfallCount: number; minUsableFlags: number; adherenceMissedCommitted: number;
  adherenceMinCommitted: number; adherenceDoneGivenCommit: number;
}
export interface WeekReviewInput {
  funnel: WeekFunnel;
  hrv: WeekStatus; sleep: WeekStatus;
  load: { weekTss: number | null; priorTss: number[]; suggestedTss: number | null };
  rpe: { easyHighCount: number; easyRatedSessions: number };
  shortfalls: { evaluated: number; count: number };
  stressors: Stressor[];
}
export interface WeekReview {
  flags: Record<FlagName, boolean | null>;
  tier: Tier;
  cause: Cause;
  usable: number;
  metrics: {
    funnel: WeekFunnel; weekTss: number | null; suggestedTss: number | null; loadRatio: number | null;
    shortfallsEvaluated: number; hrv: WeekStatus; sleep: WeekStatus;
  };
  stressors: Stressor[];
}

const FLAG_ORDER: FlagName[] = ["hrv_suppressed", "sleep_debt", "load_stress", "subjective_strain", "easier_than_prescribed"];
const FLAG_LABEL: Record<FlagName, string> = {
  hrv_suppressed: "HRV", sleep_debt: "sleep", load_stress: "load",
  subjective_strain: "subjective strain", easier_than_prescribed: "easier-than-prescribed",
};

export function buildWeekReview(i: WeekReviewInput, th: ReviewThresholds): WeekReview {
  let loadRatio: number | null = null;
  if (i.load.weekTss !== null && i.load.priorTss.length >= th.loadMinPriorWeeks && i.load.priorTss.length > 0) {
    const mean = i.load.priorTss.reduce((a, b) => a + b, 0) / i.load.priorTss.length;
    if (mean > 0) loadRatio = i.load.weekTss / mean;
  }
  const flags: Record<FlagName, boolean | null> = {
    hrv_suppressed: i.hrv.flag,
    sleep_debt: i.sleep.flag,
    load_stress: loadRatio === null ? null : loadRatio > th.loadWeekRatio,
    subjective_strain:
      i.rpe.easyRatedSessions < th.rpeEasySessions ? null : i.rpe.easyHighCount >= th.rpeEasySessions,
    easier_than_prescribed: i.shortfalls.evaluated === 0 ? null : i.shortfalls.count >= th.shortfallCount,
  };
  const values = FLAG_ORDER.map((k) => flags[k]);
  const usable = values.filter((v) => v !== null).length;
  const trues = values.filter((v) => v === true).length;

  let tier: Tier;
  if (usable < th.minUsableFlags) tier = trues >= 3 ? "debt" : trues >= 2 ? "strained" : "insufficient";
  else tier = trues <= 1 ? "ok" : trues === 2 ? "strained" : "debt";

  let cause: Cause;
  if (tier === "ok" || tier === "insufficient") {
    const f = i.funnel;
    const lowFollowThrough =
      f.committed >= th.adherenceMinCommitted && f.doneGivenCommit !== null && f.doneGivenCommit < th.adherenceDoneGivenCommit;
    cause = f.missedCommitted >= th.adherenceMissedCommitted || lowFollowThrough ? "adherence" : "none";
  } else if (i.stressors.length > 0) cause = "external";
  else if (flags.load_stress === true) cause = "training";
  else cause = "unexplained";

  return {
    flags, tier, cause, usable,
    metrics: {
      funnel: i.funnel, weekTss: i.load.weekTss, suggestedTss: i.load.suggestedTss, loadRatio,
      shortfallsEvaluated: i.shortfalls.evaluated, hrv: i.hrv, sleep: i.sleep,
    },
    stressors: i.stressors,
  };
}

export function explainReview(r: WeekReview): string[] {
  const out: string[] = [];
  const f = r.metrics.funnel;
  if (f.committed === 0) {
    out.push(`You didn't push any sessions this week${f.doneUncommitted > 0 ? `; ${f.doneUncommitted} were done without being pushed` : ""}.`);
  } else {
    out.push(`Of ${f.committed} sessions you pushed, ${f.doneCommitted} were done; ${f.doneUncommitted} more were done without being pushed.`);
  }

  if (r.tier === "insufficient") out.push("Insufficient data to judge recovery this week.");
  const down: string[] = [];
  if (r.flags.hrv_suppressed) down.push("HRV below your baseline");
  if (r.flags.sleep_debt) down.push("sleep below your baseline");
  if (r.tier === "strained" || r.tier === "debt") {
    const what = down.length ? ` (${down.join(", ")})` : "";
    switch (r.cause) {
      case "external": {
        const kinds = r.stressors.map((s) => (s.subtype ? `${s.kind}/${s.subtype}` : s.kind)).join(", ");
        out.push(`Recovery was down${what}; likely explained by: ${kinds}.`);
        break;
      }
      case "training":
        out.push(`Recovery was down${what}, after a load jump this week.`);
        break;
      default: {
        if (down.length) {
          out.push(`Recovery was down${what} and I can't see why — anything stressful, poor sleep, illness?`);
        } else {
          const strain: string[] = [];
          if (r.flags.subjective_strain) strain.push("easy sessions felt hard");
          if (r.flags.easier_than_prescribed) strain.push("key sessions fell short");
          out.push(`Strain signals were up (${strain.join(", ")}) and I can't see why — anything stressful, poor sleep, illness?`);
        }
      }
    }
  }
  if (r.cause === "adherence") {
    const n = f.missedCommitted;
    out.push(`${n} committed ${n === 1 ? "session was" : "sessions were"} missed.`);
  }
  if (r.flags.subjective_strain) out.push("Easy sessions felt hard.");
  if (r.flags.easier_than_prescribed) out.push("Several sessions were done easier than prescribed.");

  const missing = FLAG_ORDER.filter((k) => r.flags[k] === null).map((k) => FLAG_LABEL[k]);
  if (missing.length) out.push(`Not enough data for: ${missing.join(", ")}`);
  return out;
}
