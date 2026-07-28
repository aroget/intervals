import { db } from "../../db/client.js";
import { loadProfile, loadActivities } from "../../db/loaders.js";
import {
  evaluateGoalHealth,
  type MilestoneRow,
  type MilestoneProgress,
  type GoalIssue,
} from "../../data/processors/goalHealth.js";
import type { MetricKey } from "../../data/processors/metricRegistry.js";
import type { Checkpoint } from "../../data/processors/goalCheckpoints.js";
import type { AgentTool } from "../llm/types.js";

export const getGoalProgress: AgentTool<
  { athleteId: string },
  { progress: MilestoneProgress[]; issues: GoalIssue[] }
> = {
  name: "getGoalProgress",
  description:
    "Fetch the athlete's active goal milestones and their current progress (ahead/on_pace/behind vs. the system-computed progression curve for each tracked metric), plus any issues (achieved, missed, stalled, or goal_changed). Use this for any question about goal progress — never guess or recompute this yourself.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
    },
    required: ["athleteId"],
  },
  async execute({ athleteId }) {
    const [profile, activities, { data: rows }] = await Promise.all([
      loadProfile(athleteId),
      loadActivities(athleteId, 90),
      db
        .from("goal_milestones")
        .select(
          "id, athlete_id, metric_key, description, source_goal_text, baseline_value, baseline_date, target_value, target_date, status, checkpoints",
        )
        .eq("athlete_id", athleteId)
        .neq("status", "superseded"),
    ]);

    const milestones: MilestoneRow[] = ((rows ?? []) as Record<string, unknown>[]).map(
      (row) => ({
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
      }),
    );

    const today = new Date().toISOString().slice(0, 10);
    return evaluateGoalHealth(profile, milestones, activities, today);
  },
};
