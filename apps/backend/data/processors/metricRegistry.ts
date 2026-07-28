/**
 * Registry of the 3 metrics the goal-milestones feature supports. This is the
 * single source of truth for how each metric's current value is resolved,
 * how "better" is judged (direction), and what counts as a plausible target —
 * the model never authors any of that, only a target value/date (see
 * proposeMilestones.ts).
 */
import type { Activity, AthleteProfile } from "../../types.js";

export type MetricKey = "ftp" | "runningThresholdPace" | "runningVolumeKm";

export interface MetricDefinition {
  key: MetricKey;
  label: string;
  unit: string;
  direction: "higher_is_better" | "lower_is_better";
  toleranceFraction: number;
  /** Rate-sanity ceiling on implied per-block change — a tunable placeholder, not literature-sourced. */
  maxPctChangePerBlock: number;
  /** Absolute sanity bounds on an LLM-supplied targetValue. */
  plausibleRange: [number, number];
  resolveCurrentValue(
    profile: AthleteProfile,
    activities: Activity[],
    asOfDate: string,
  ): number | null;
  /**
   * Used ONLY by blockSummary.ts at block boundaries. Defaults to
   * resolveCurrentValue(profile, activities, blockEnd) if omitted — override
   * when a plain trailing-window snapshot at blockEnd would be structurally
   * wrong (see runningVolumeKm below).
   */
  resolveBlockValue?(
    profile: AthleteProfile,
    activities: Activity[],
    blockStart: string,
    blockEnd: string,
  ): number | null;
}

function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function runningKmInRange(
  activities: Activity[],
  startDate: string,
  endDate: string,
): number {
  return activities
    .filter(
      (a) =>
        a.sport === "run" && a.activityDate >= startDate && a.activityDate <= endDate,
    )
    .reduce((sum, a) => sum + (a.distanceM ?? 0) / 1000, 0);
}

// A single trailing-7-day snapshot is too noisy to anchor a milestone's
// baseline or rate-sanity check on — natural week-to-week swings (a big long
// run one week, a rest/taper week the next) can make a modest target look
// wildly aggressive, or vice versa, purely because of which single week
// happened to be measured. Smoothing over a full block's worth of weeks
// avoids that.
const VOLUME_SMOOTHING_WEEKS = 4;

function resolveRunningVolumeKm(
  _profile: AthleteProfile,
  activities: Activity[],
  asOfDate: string,
): number {
  const start = addDays(asOfDate, -(VOLUME_SMOOTHING_WEEKS * 7 - 1));
  const totalKm = runningKmInRange(activities, start, asOfDate);
  return totalKm / VOLUME_SMOOTHING_WEEKS;
}

/**
 * Average weekly running distance across weeks 1–3 of the block only, skipping
 * the recovery week (week 4) entirely. A plain resolveCurrentValue snapshot
 * ending on blockEnd would partly or fully overlap the block's recovery week
 * (week 4 is always the block's last days by construction), reporting
 * artificially low volume and falsely flagging every volume milestone as
 * "behind"/"missed" at exactly every block boundary.
 */
function resolveRunningVolumeKmBlockValue(
  _profile: AthleteProfile,
  activities: Activity[],
  blockStart: string,
  _blockEnd: string,
): number {
  const weeklyTotals: number[] = [];
  for (let week = 0; week < 3; week++) {
    const weekStart = addDays(blockStart, week * 7);
    const weekEnd = addDays(weekStart, 6);
    weeklyTotals.push(runningKmInRange(activities, weekStart, weekEnd));
  }
  return weeklyTotals.reduce((s, v) => s + v, 0) / weeklyTotals.length;
}

export const METRIC_REGISTRY: Record<MetricKey, MetricDefinition> = {
  ftp: {
    key: "ftp",
    label: "Cycling FTP",
    unit: "W",
    direction: "higher_is_better",
    toleranceFraction: 0.03,
    maxPctChangePerBlock: 0.04,
    plausibleRange: [80, 600],
    resolveCurrentValue: (profile) => profile.ftp ?? null,
  },
  runningThresholdPace: {
    key: "runningThresholdPace",
    label: "Running Threshold Pace",
    unit: "sec/km",
    direction: "lower_is_better",
    toleranceFraction: 0.02,
    maxPctChangePerBlock: 0.02,
    // Catches a real LLM failure mode: an athlete says "get my pace down to
    // 4:15," and the model passes 4.15 (minutes-as-decimal) instead of 255
    // (total seconds/km). 4.15 falls far outside this range.
    plausibleRange: [120, 600],
    resolveCurrentValue: (profile) => profile.runningThresholdPace ?? null,
  },
  runningVolumeKm: {
    key: "runningVolumeKm",
    label: "Running Volume",
    unit: "km/week",
    direction: "higher_is_better",
    toleranceFraction: 0.1,
    maxPctChangePerBlock: 0.175,
    plausibleRange: [0, 200],
    resolveCurrentValue: resolveRunningVolumeKm,
    resolveBlockValue: resolveRunningVolumeKmBlockValue,
  },
};

export function getMetricDefinition(key: MetricKey): MetricDefinition {
  const def = METRIC_REGISTRY[key];
  if (!def) throw new Error(`Unknown metric key: ${key}`);
  return def;
}

/**
 * Direction-aware comparison — the ONLY way any progress/signal logic in this
 * feature should compare two values. Never compare actual/expected with a raw
 * >= or - directly; for "lower_is_better" metrics that's inverted.
 */
export function isBetter(
  actual: number,
  reference: number,
  direction: "higher_is_better" | "lower_is_better",
): boolean {
  return direction === "higher_is_better"
    ? actual > reference
    : actual < reference;
}
