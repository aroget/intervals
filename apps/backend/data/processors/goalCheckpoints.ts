/**
 * Deterministic, pure checkpoint math for goal milestones. Called EXACTLY ONCE
 * at propose/confirm time (see proposeMilestones.ts) — checkpoints are never
 * re-authored later. This is the direct fix for the reverted feature's
 * "LLM-authored checkpoint array" bug: the model only ever supplies a target
 * value/date, and this module computes the entire curve deterministically.
 */
import { enumerateBlocksBetween } from "./cycleTracker.js";
import type { MetricKey } from "./metricRegistry.js";

export interface Checkpoint {
  blockNumber: number;
  cycleStartDate: string;
  expectedValue: number;
  actualValue: number | null;
  checkedAt: string | null;
  signal: "increase" | "hold" | "consolidate" | null;
}

/**
 * Substring-matches "polarized"/"pyramidal" (case-insensitive) in the athlete's
 * free-text training philosophy to pick a shaped progression curve, else falls
 * back to linear. A known-fuzzy heuristic since trainingPhilosophy is free text.
 */
export function classifyPhilosophyShape(
  trainingPhilosophy: string,
): "linear" | "front_loaded" | "back_loaded" {
  const lower = trainingPhilosophy.toLowerCase();
  if (lower.includes("polarized")) return "front_loaded";
  if (lower.includes("pyramidal")) return "back_loaded";
  return "linear";
}

export function computeCheckpoints(params: {
  baselineValue: number;
  baselineDate: string;
  targetValue: number;
  targetDate: string;
  cycleStartDate: string;
  trainingPhilosophy: string;
  metricKey: MetricKey;
}): Checkpoint[] {
  const { baselineValue, baselineDate, targetValue, targetDate, cycleStartDate } =
    params;

  if (targetDate < baselineDate) {
    throw new Error(
      `targetDate (${targetDate}) cannot be before baselineDate (${baselineDate})`,
    );
  }

  const blocks = enumerateBlocksBetween(cycleStartDate, baselineDate, targetDate);
  const shape = classifyPhilosophyShape(params.trainingPhilosophy);
  const totalDelta = targetValue - baselineValue;
  const n = blocks.length;

  return blocks.map((block, i) => {
    const fraction = (i + 1) / n;
    const curveFraction =
      shape === "front_loaded"
        ? Math.pow(fraction, 0.6)
        : shape === "back_loaded"
          ? Math.pow(fraction, 1.6)
          : fraction;
    return {
      blockNumber: block.blockNumber,
      cycleStartDate: block.blockStart,
      expectedValue: baselineValue + totalDelta * curveFraction,
      actualValue: null,
      checkedAt: null,
      signal: null,
    };
  });
}

/**
 * Scans backward from the most recent *checked* checkpoint (skipping any
 * trailing unchecked future blocks) while signal === "increase". Returns 0 if
 * there is no checked entry at all.
 */
export function countConsecutiveIncreaseBlocks(
  checkpoints: Checkpoint[],
): number {
  let i = checkpoints.length - 1;
  while (i >= 0 && checkpoints[i].checkedAt == null) i--;

  let count = 0;
  while (i >= 0 && checkpoints[i].signal === "increase") {
    count++;
    i--;
  }
  return count;
}

/**
 * Progression is capped, not infinite: a streak of consecutive "increase"
 * blocks is forced into "consolidate" after `maxConsecutive` blocks, regardless
 * of how compliant or how far behind the athlete is.
 */
export function capIncreaseStreak(
  proposedSignal: "increase" | "hold" | "consolidate",
  checkpoints: Checkpoint[],
  maxConsecutive = 3,
): "increase" | "hold" | "consolidate" {
  if (proposedSignal !== "increase") return proposedSignal;
  const streak = countConsecutiveIncreaseBlocks(checkpoints);
  return streak >= maxConsecutive ? "consolidate" : proposedSignal;
}
