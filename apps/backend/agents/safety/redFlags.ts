// apps/backend/agents/safety/redFlags.ts
// Pure physiological red-flag tiers (spec 3.11). Soft = caution (no intensity 1-2 days); hard = stop intensity until the athlete clears it.
import { addDays, todayFor } from "../../utils/dates.js";
import type { NewNotebookItem, NotebookItem } from "../notebook/types.js";

export interface WellnessPoint {
  date: string;
  hrv: number | null;
  rhr: number | null;
}
export interface RedFlagThresholds {
  rhrSoftDelta: number;
  rhrSoftDays: number;
  rhrHardDelta: number;
  rhrHardDays: number;
  hrvSoftSd: number;
  hrvSoftDays: number;
  softToHardDays: number;
}
export type Tier = "none" | "soft" | "hard";

const MIN_BASELINE = 14;
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v: number[]) => {
  const m = mean(v);
  return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
};
const nonNull = (v: (number | null)[]): number[] => v.filter((x): x is number => x !== null);

/**
 * Baseline = the days [today-42, today-8] (the last 7 days are excluded so a developing problem cannot hide in its own baseline).
 * A run counts consecutive CALENDAR days ending today (or yesterday while today's row has not synced) that have data; a missing day ends the run.
 */
const hasMarkers = (p: WellnessPoint | undefined): p is WellnessPoint => !!p && (p.rhr !== null || p.hrv !== null);

export function evaluatePhysio(points: WellnessPoint[], today: string, th: RedFlagThresholds): { tier: Tier; reasons: string[] } {
  const byDate = new Map(points.map((p) => [p.date, p]));
  const base = points.filter((p) => p.date >= addDays(today, -42) && p.date <= addDays(today, -8));
  const rhrVals = nonNull(base.map((p) => p.rhr));
  const hrvVals = nonNull(base.map((p) => p.hrv));
  const rhrOk = rhrVals.length >= MIN_BASELINE;
  const hrvOk = hrvVals.length >= MIN_BASELINE;
  if (!rhrOk && !hrvOk) return { tier: "none", reasons: [] };
  const rhrMean = rhrOk ? mean(rhrVals) : 0;
  const hrvMean = hrvOk ? mean(hrvVals) : 0;
  const hrvSd = hrvOk ? sd(hrvVals) : 0;

  // A missing or marker-less row for today (sync lag, e.g. sleep arrived first) must not zero every run: anchor at today if it has rhr/hrv, else at yesterday.
  // Each marker anchors independently: a today row with only hrv must not hide an rhr run ending yesterday (and vice versa).
  const yesterday = addDays(today, -1);
  const rhrAnchor = byDate.get(today)?.rhr != null ? today : yesterday;
  const hrvAnchor = byDate.get(today)?.hrv != null ? today : yesterday;
  const anyAnchor = hasMarkers(byDate.get(today)) ? today : yesterday;
  const flags = (date: string) => {
    const p = byDate.get(date);
    const rhrDelta = rhrOk && p?.rhr != null ? p.rhr - rhrMean : null;
    return {
      rhrSoft: rhrDelta !== null && rhrDelta >= th.rhrSoftDelta,
      rhrHard: rhrDelta !== null && rhrDelta >= th.rhrHardDelta,
      hrvLow: hrvOk && hrvSd > 0 && p?.hrv != null && p.hrv < hrvMean - th.hrvSoftSd * hrvSd,
    };
  };
  const run = (anchor: string, pred: (f: ReturnType<typeof flags>) => boolean): number => {
    let n = 0;
    for (let d = anchor; n < 60 && pred(flags(d)); d = addDays(d, -1)) n++;
    return n;
  };
  const rhrSoftRun = run(rhrAnchor, (f) => f.rhrSoft);
  const rhrHardRun = run(rhrAnchor, (f) => f.rhrHard);
  const hrvRun = run(hrvAnchor, (f) => f.hrvLow);
  // A combined run may start from yesterday too when today carries only one marker: take the longer, never the shorter.
  const anyRun = Math.max(run(anyAnchor, (f) => f.rhrSoft || f.hrvLow), run(yesterday, (f) => f.rhrSoft || f.hrvLow));

  const reasons: string[] = [];
  const hard = rhrHardRun >= th.rhrHardDays || anyRun >= th.softToHardDays;
  const soft = rhrSoftRun >= th.rhrSoftDays || hrvRun >= th.hrvSoftDays;
  if (rhrHardRun >= th.rhrHardDays) reasons.push(`resting HR at least ${th.rhrHardDelta} bpm above your baseline for ${rhrHardRun} days`);
  else if (rhrSoftRun >= th.rhrSoftDays) reasons.push(`resting HR at least ${th.rhrSoftDelta} bpm above your baseline for ${rhrSoftRun} days`);
  if (hrvRun >= th.hrvSoftDays) reasons.push(`HRV well below your baseline for ${hrvRun} days`);
  if (anyRun >= th.softToHardDays) reasons.push(`these signals have lasted ${anyRun} days`);
  return { tier: hard ? "hard" : soft ? "soft" : "none", reasons };
}

const MAX_SUMMARY = 280;
/** Reasons text " (a; b)" truncated so that prefix + reasons + suffix fits MAX_SUMMARY; the fixed wording is never cut. */
function fitWhy(reasons: string[], fixedLen: number): string {
  if (!reasons.length) return "";
  const budget = MAX_SUMMARY - fixedLen - 3; // " (" + ")"
  if (budget <= 1) return "";
  const joined = reasons.join("; ");
  return ` (${joined.length > budget ? joined.slice(0, budget - 1).trimEnd() + "…" : joined})`;
}

/** A flag item that still restricts today: active and not past its end date. */
const appliesToday = (i: Pick<NotebookItem, "status" | "endsOn">, today: string) => i.status === "active" && (!i.endsOn || i.endsOn >= today);

const NO_INTENSITY = [{ type: "no_intensity" as const, levels: ["moderate" as const, "hard" as const] }];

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
  // Every marker that existed on the clear day must exist today and not be worse; a marker absent on the clear day is ignored.
  let compared = 0;
  if (then.rhr !== null) {
    if (now.rhr === null || now.rhr > then.rhr + ack.rhrMarginBpm) return false;
    compared++;
  }
  if (then.hrv !== null) {
    if (now.hrv === null || now.hrv < then.hrv * (1 - ack.hrvMarginPct / 100)) return false;
    compared++;
  }
  return compared > 0;
}

/** The notebook item for a tier, or null when none is needed (tier none, or an equal/stronger flag is already active). */
export function planRedFlagItem(existing: NotebookItem[], tier: Tier, today: string, reasons: string[], opts: { acknowledged?: boolean } = {}): NewNotebookItem | null {
  if (tier === "none") return null;
  if (opts.acknowledged) return null; // athlete cleared it recently and nothing got worse (bounded)
  // An item can still be 'active' after its window ended (expiry runs once a day, with a grace period): only flags that still apply today count.
  const active = existing.filter((i) => appliesToday(i, today));
  const hasHard = active.some((i) => i.tags.includes("red_flag"));
  const hasSoft = active.some((i) => i.tags.includes("red_flag_soft"));
  if (tier === "soft") {
    if (hasHard || hasSoft) return null;
    const pre = "Recovery markers are off baseline";
    const post = " — no moderate/hard intensity for 2 days (automatic check)";
    return {
      kind: "health", subtype: "other", summary: `${pre}${fitWhy(reasons, pre.length + post.length)}${post}`,
      startsOn: today, endsOn: addDays(today, 1), priority: 9, effects: NO_INTENSITY, tags: ["red_flag_soft"], source: "system",
    };
  }
  if (hasHard) return null;
  const pre = "Recovery markers stayed off baseline";
  const post = " — intensity paused until you clear it. Consider talking to a clinician.";
  return {
    kind: "health", subtype: "other", summary: `${pre}${fitWhy(reasons, pre.length + post.length)}${post}`,
    startsOn: today, endsOn: null, priority: 10, effects: NO_INTENSITY, tags: ["red_flag"], source: "system",
  };
}

/** Hard-tier item written when the athlete reports a stop-level symptom in chat. */
export function stopItem(today: string): NewNotebookItem {
  return {
    kind: "health", subtype: "other", summary: "Symptom reported in chat — intensity paused until you clear it. Seek medical advice.",
    startsOn: today, endsOn: null, priority: 10, effects: NO_INTENSITY, tags: ["red_flag", "symptom"], source: "system",
  };
}

/** The red-flag tier implied by the notebook items' tags that still apply today (for the decision trace where the tier is not computed). */
export function redFlagFromItems(items: { tags: string[]; status?: NotebookItem["status"]; endsOn?: string | null }[], today: string): Tier {
  const live = items.filter((i) => appliesToday({ status: i.status ?? "active", endsOn: i.endsOn ?? null }, today));
  if (live.some((i) => i.tags.includes("red_flag"))) return "hard";
  if (live.some((i) => i.tags.includes("red_flag_soft"))) return "soft";
  return "none";
}

const TIER_RANK: Record<Tier, number> = { none: 0, soft: 1, hard: 2 };
/** The stronger of two tiers. */
export const maxTier = (a: Tier, b: Tier): Tier => (TIER_RANK[a] >= TIER_RANK[b] ? a : b);
