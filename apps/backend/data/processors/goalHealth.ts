/**
 * Single-pass, whole-array goal health evaluation. Iterates ALL active
 * milestones and returns ALL issues in one call — the direct fix for the
 * reverted feature's whack-a-mole bug, where a dashboard banner only ever
 * surfaced one broken milestone at a time and never said which one.
 *
 * Pure/side-effect-free: callers (daily.ts) are responsible for persisting
 * any achieved/missed status transitions reported here.
 */
import { getCyclePosition, computeCurrentBlockBounds } from "./cycleTracker.js";
import { getMetricDefinition, isBetter, type MetricKey } from "./metricRegistry.js";
import type { Checkpoint } from "./goalCheckpoints.js";
import type { Activity, AthleteProfile } from "../../types.js";

export interface MilestoneRow {
  id: string;
  athleteId: string;
  metricKey: MetricKey;
  description: string;
  /** Snapshot of profile.goals at confirm time — needed for goal_changed detection below. */
  sourceGoalText: string | null;
  baselineValue: number;
  baselineDate: string;
  targetValue: number;
  targetDate: string;
  status: "active" | "achieved" | "missed" | "superseded";
  checkpoints: Checkpoint[];
}

export interface MilestoneProgress {
  milestoneId: string;
  metricKey: MetricKey;
  // Deliberately distinct name from milestone.status and from load-gate
  // signals — avoids the earlier "on_track" collision.
  status: "ahead" | "on_pace" | "behind";
  currentValue: number | null;
  expectedValue: number | null;
}

export interface GoalIssue {
  milestoneId: string;
  type: "missed" | "stalled" | "achieved" | "goal_changed";
  description: string;
}

/**
 * A milestone with 2+ trailing checked checkpoints whose signal was "hold" or
 * "consolidate" each time, where the gap to expected hasn't shrunk between
 * them. Tunable heuristic — only meant to surface "this hasn't moved in a
 * while" as a conversation prompt, not to change any coaching behavior.
 */
function detectStalled(checkpoints: Checkpoint[]): boolean {
  const checked = checkpoints.filter((c) => c.checkedAt != null);
  if (checked.length < 2) return false;

  const [prev, curr] = checked.slice(-2);
  if (prev.signal !== "hold" && prev.signal !== "consolidate") return false;
  if (curr.signal !== "hold" && curr.signal !== "consolidate") return false;
  if (prev.actualValue == null || curr.actualValue == null) return false;

  const prevGap = Math.abs(prev.actualValue - prev.expectedValue);
  const currGap = Math.abs(curr.actualValue - curr.expectedValue);
  return currGap >= prevGap;
}

/**
 * `asOfDate` is required with NO default — callers must always pass "today."
 * The reverted version's exact bug was defaulting this to blockStartDate,
 * silently evaluating pace against the wrong day.
 */
export function evaluateGoalHealth(
  profile: AthleteProfile,
  milestones: MilestoneRow[],
  activities: Activity[],
  asOfDate: string,
): { progress: MilestoneProgress[]; issues: GoalIssue[] } {
  const progress: MilestoneProgress[] = [];
  const issues: GoalIssue[] = [];

  const cyclePosition = profile.cycleStartDate
    ? getCyclePosition(profile.cycleStartDate, asOfDate)
    : null;

  for (const milestone of milestones) {
    if (milestone.status !== "active") continue;

    if (
      milestone.sourceGoalText != null &&
      milestone.sourceGoalText !== profile.goals
    ) {
      issues.push({
        milestoneId: milestone.id,
        type: "goal_changed",
        description: `The athlete's stated goals have changed since "${milestone.description}" was set — confirm this milestone is still relevant.`,
      });
    }

    const def = getMetricDefinition(milestone.metricKey);
    const currentValue = def.resolveCurrentValue(profile, activities, asOfDate);
    if (currentValue == null) continue;

    // All comparisons here go through isBetter — never a raw >=/-, or a
    // lower_is_better metric (pace) would evaluate backwards.
    const achieved =
      currentValue === milestone.targetValue ||
      isBetter(currentValue, milestone.targetValue, def.direction);

    if (achieved) {
      issues.push({
        milestoneId: milestone.id,
        type: "achieved",
        description: `${milestone.description} has been achieved (current ${currentValue}${def.unit}, target ${milestone.targetValue}${def.unit}).`,
      });
    } else if (asOfDate > milestone.targetDate) {
      issues.push({
        milestoneId: milestone.id,
        type: "missed",
        description: `${milestone.description} was not achieved by its target date (${milestone.targetDate}).`,
      });
    }

    if (detectStalled(milestone.checkpoints)) {
      issues.push({
        milestoneId: milestone.id,
        type: "stalled",
        description: `${milestone.description} hasn't moved closer to expected over the last couple of blocks.`,
      });
    }

    // Recovery week poisons the daily runningVolumeKm check the same way it
    // poisons the block-boundary snapshot (see metricRegistry.ts) — skip
    // classification for that milestone entirely for the day.
    if (milestone.metricKey === "runningVolumeKm" && cyclePosition?.isRecoveryWeek) {
      continue;
    }

    if (!profile.cycleStartDate) continue;
    const { blockNumber } = computeCurrentBlockBounds(
      profile.cycleStartDate,
      asOfDate,
    );
    const checkpoint = milestone.checkpoints.find(
      (c) => c.blockNumber === blockNumber,
    );
    if (!checkpoint) continue;

    const expectedValue = checkpoint.expectedValue;
    const relativeDiff =
      expectedValue !== 0
        ? Math.abs(currentValue - expectedValue) / Math.abs(expectedValue)
        : 0;

    const status: "ahead" | "on_pace" | "behind" =
      relativeDiff <= def.toleranceFraction
        ? "on_pace"
        : isBetter(currentValue, expectedValue, def.direction)
          ? "ahead"
          : "behind";

    progress.push({
      milestoneId: milestone.id,
      metricKey: milestone.metricKey,
      status,
      currentValue,
      expectedValue,
    });
  }

  return { progress, issues };
}
