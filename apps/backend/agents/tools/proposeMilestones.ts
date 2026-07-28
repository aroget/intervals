import { db } from "../../db/client.js";
import { loadProfile, loadActivities } from "../../db/loaders.js";
import {
  getMetricDefinition,
  type MetricKey,
} from "../../data/processors/metricRegistry.js";
import {
  computeCheckpoints,
  type Checkpoint,
} from "../../data/processors/goalCheckpoints.js";
import { enumerateBlocksBetween } from "../../data/processors/cycleTracker.js";
import {
  evaluateGoalHealth,
  type MilestoneRow,
} from "../../data/processors/goalHealth.js";
import { createPendingAction } from "./pendingActions.js";
import type { AgentTool } from "../llm/types.js";

const METRIC_UNIT_HINTS: Record<MetricKey, string> = {
  ftp: "watts, e.g. 280",
  runningThresholdPace:
    "total seconds per km, e.g. 255 for 4:15/km — NOT minutes, NOT a decimal like 4.15",
  runningVolumeKm: "km per week, e.g. 40",
};

interface ProposeMilestonesPayload {
  metricKey: MetricKey;
  description: string;
  sourceGoalText: string;
  baselineValue: number;
  baselineDate: string;
  targetValue: number;
  targetDate: string;
  checkpoints: Checkpoint[];
}

/**
 * Applies a confirmed milestone proposal. Called only from confirmAction,
 * after the athlete has explicitly confirmed the proposal returned by the
 * `proposeMilestones` tool below.
 *
 * Supersede-first-then-insert: this order matters given the unique partial
 * index on (athlete_id, metric_key) WHERE status='active' — insert-before-
 * supersede would collide with it. The Supabase client can't wrap both calls
 * in one transaction, so the one benign failure mode this ordering implies is
 * accepted: if supersede succeeds but the insert then fails, the athlete is
 * briefly left with zero active milestones for that metric (recoverable by
 * just re-proposing), never two conflicting active rows for the same metric.
 */
export async function applyProposeMilestones(
  params: { athleteId: string } & ProposeMilestonesPayload,
): Promise<string> {
  const {
    athleteId,
    metricKey,
    description,
    sourceGoalText,
    baselineValue,
    baselineDate,
    targetValue,
    targetDate,
    checkpoints,
  } = params;

  const { error: supersedeError } = await db
    .from("goal_milestones")
    .update({ status: "superseded", updated_at: new Date().toISOString() })
    .eq("athlete_id", athleteId)
    .eq("metric_key", metricKey)
    .eq("status", "active");
  if (supersedeError) {
    throw new Error(
      `Failed to supersede existing ${metricKey} milestone: ${supersedeError.message}`,
    );
  }

  const { error: insertError } = await db.from("goal_milestones").insert({
    athlete_id: athleteId,
    metric_key: metricKey,
    description,
    source_goal_text: sourceGoalText,
    baseline_value: baselineValue,
    baseline_date: baselineDate,
    target_value: targetValue,
    target_date: targetDate,
    status: "active",
    checkpoints,
    confirmed_at: new Date().toISOString(),
  });
  if (insertError) {
    throw new Error(`Failed to save the new milestone: ${insertError.message}`);
  }

  const def = getMetricDefinition(metricKey);
  return `New ${def.label} milestone set: ${description} (${baselineValue}${def.unit} → ${targetValue}${def.unit} by ${targetDate}).`;
}

/**
 * Proposes a new goal milestone. Does NOT apply anything — it registers a
 * pending action for the athlete to confirm, same convention as
 * regenerateWorkout.ts. The model only ever supplies metricKey, targetValue,
 * targetDate, and description; baseline, direction, tolerance, and the full
 * checkpoint curve are always computed by code (see metricRegistry.ts /
 * goalCheckpoints.ts) — this is the direct fix for the reverted feature's
 * "LLM-authored numeric data" bug.
 */
export const proposeMilestones: AgentTool<
  {
    athleteId: string;
    metricKey: MetricKey;
    targetValue: number;
    targetDate: string;
    description: string;
  },
  { status: string; description?: string; instructions: string }
> = {
  name: "proposeMilestones",
  description:
    "Propose a new goal milestone for one of 3 tracked metrics (ftp, runningThresholdPace, runningVolumeKm). You only supply the target value, target date, and a short description — the current baseline, direction, tolerance, and the full block-by-block progression curve are all computed by the system, never by you. This only PROPOSES the milestone — it does not apply anything. Describe the proposal to the athlete and call confirmAction only after they explicitly agree in a later message.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      metricKey: {
        type: "string",
        enum: ["ftp", "runningThresholdPace", "runningVolumeKm"],
        description: "Which of the 3 supported metrics this goal targets.",
      },
      targetValue: {
        type: "number",
        description:
          "The target value in the metric's required unit. ftp: watts (e.g. 280). runningThresholdPace: TOTAL SECONDS PER KM (e.g. 255 for 4:15/km — never minutes, never a decimal like 4.15). runningVolumeKm: km per week (e.g. 40).",
      },
      targetDate: {
        type: "string",
        description:
          "Target date (YYYY-MM-DD) by which the athlete wants to reach targetValue.",
      },
      description: {
        type: "string",
        description:
          "A short human-readable description of the goal, e.g. 'Get 5K pace under 4:15/km by race day'.",
      },
    },
    required: ["athleteId", "metricKey", "targetValue", "targetDate", "description"],
  },
  async execute({ athleteId, metricKey, targetValue, targetDate, description }) {
    const def = getMetricDefinition(metricKey);
    const [profile, activities] = await Promise.all([
      loadProfile(athleteId),
      loadActivities(athleteId, 90),
    ]);

    const today = new Date().toISOString().slice(0, 10);
    const baselineValue = def.resolveCurrentValue(profile, activities, today);

    if (baselineValue == null) {
      return {
        status: "rejected",
        instructions: `Cannot propose a ${def.label} milestone — the athlete has no current value for this metric yet (${metricKey === "runningVolumeKm" ? "no recent running activity found" : "the corresponding profile field isn't set"}). Tell the athlete this needs to be set first, and do not call createPendingAction.`,
      };
    }

    // Plausible-range check — catches the "4.15 instead of 255" pace-unit
    // mistake before anything else. The rate-sanity check below can't catch
    // this: a wildly-wrong absolute value can still imply a "plausible" rate.
    const [min, max] = def.plausibleRange;
    if (targetValue < min || targetValue > max) {
      return {
        status: "rejected",
        instructions: `targetValue ${targetValue} is outside the plausible range [${min}, ${max}] ${def.unit} for ${def.label}. The required unit is ${METRIC_UNIT_HINTS[metricKey]}. Correct the value and call proposeMilestones again — do not tell the athlete this succeeded.`,
      };
    }

    if (!profile.cycleStartDate) {
      return {
        status: "rejected",
        instructions:
          "The athlete's profile is missing a cycle start date, so a block-based progression curve can't be computed. Tell the athlete this needs to be set first.",
      };
    }

    if (targetDate < today) {
      return {
        status: "rejected",
        instructions: `targetDate (${targetDate}) is in the past. Ask the athlete for a future date.`,
      };
    }

    // Rate-sanity check: implied per-block rate vs. maxPctChangePerBlock,
    // flooring the block count at 1 (a targetDate inside the current block
    // must not divide-by-zero).
    const numBlocks = Math.max(
      1,
      enumerateBlocksBetween(profile.cycleStartDate, today, targetDate).length,
    );
    const impliedPctChange =
      baselineValue !== 0
        ? Math.abs(targetValue - baselineValue) / Math.abs(baselineValue) / numBlocks
        : 0;
    if (impliedPctChange > def.maxPctChangePerBlock) {
      return {
        status: "rejected",
        instructions: `That target implies roughly a ${(impliedPctChange * 100).toFixed(1)}% change per training block, above the realistic ceiling of ${(def.maxPctChangePerBlock * 100).toFixed(1)}%/block for ${def.label}. Flag this back to the athlete and suggest a more realistic target value or a later target date — do not call createPendingAction.`,
      };
    }

    let checkpoints: Checkpoint[];
    try {
      checkpoints = computeCheckpoints({
        baselineValue,
        baselineDate: today,
        targetValue,
        targetDate,
        cycleStartDate: profile.cycleStartDate,
        trainingPhilosophy: profile.trainingPhilosophy,
        metricKey,
      });
    } catch {
      return {
        status: "rejected",
        instructions: `That target date (${targetDate}) doesn't work. Ask the athlete for a valid target date on or after today (${today}).`,
      };
    }

    // Check existing active sibling milestones for staleness so confirming
    // one milestone surfaces every other stale sibling in the same reply —
    // no separate cron/diff system needed.
    const { data: existingRows } = await db
      .from("goal_milestones")
      .select(
        "id, athlete_id, metric_key, description, source_goal_text, baseline_value, baseline_date, target_value, target_date, status, checkpoints",
      )
      .eq("athlete_id", athleteId)
      .eq("status", "active");

    const siblingMilestones: MilestoneRow[] = ((existingRows ?? []) as Record<
      string,
      unknown
    >[]).map((row) => ({
      id: row.id as string,
      athleteId: row.athlete_id as string,
      metricKey: row.metric_key as MetricKey,
      description: row.description as string,
      sourceGoalText: row.source_goal_text as string | null,
      baselineValue: row.baseline_value as number,
      baselineDate: row.baseline_date as string,
      targetValue: row.target_value as number,
      targetDate: row.target_date as string,
      status: row.status as MilestoneRow["status"],
      checkpoints: (row.checkpoints as Checkpoint[]) ?? [],
    }));

    let staleSiblingNote = "";
    if (siblingMilestones.length) {
      const { issues } = evaluateGoalHealth(
        profile,
        siblingMilestones,
        activities,
        today,
      );
      const staleIssues = issues.filter(
        (i) => i.type === "goal_changed" || i.type === "stalled",
      );
      if (staleIssues.length) {
        staleSiblingNote = ` Also mention this to the athlete in the same reply: ${staleIssues.map((i) => i.description).join(" ")}`;
      }
    }

    const payload: ProposeMilestonesPayload = {
      metricKey,
      description,
      sourceGoalText: profile.goals,
      baselineValue,
      baselineDate: today,
      targetValue,
      targetDate,
      checkpoints,
    };

    const proposalDescription = `New ${def.label} goal: ${description} (from ${baselineValue}${def.unit} to ${targetValue}${def.unit} by ${targetDate})`;

    await createPendingAction({
      athleteId,
      actionType: "proposeMilestones",
      payload: payload as unknown as Record<string, unknown>,
      description: proposalDescription,
    });

    return {
      status: "pending_confirmation",
      description: proposalDescription,
      instructions:
        `NOTHING HAS BEEN CHANGED YET. Tell the athlete this proposal — do not say it's done, confirmed, or saved. ` +
        `If they explicitly agree in their NEXT message, call confirmAction (no arguments needed beyond athleteId — do not call proposeMilestones again). ` +
        `Only after confirmAction succeeds may you say the milestone was created.${staleSiblingNote}`,
    };
  },
};
