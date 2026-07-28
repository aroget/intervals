import { Hono } from "hono";
import { db } from "../../db/client.js";
import { loadProfile, loadActivities } from "../../db/loaders.js";
import {
  evaluateGoalHealth,
  type MilestoneRow,
} from "../../data/processors/goalHealth.js";
import type { MetricKey } from "../../data/processors/metricRegistry.js";
import type { Checkpoint } from "../../data/processors/goalCheckpoints.js";

const goals = new Hono();

/** GET /goals/:athleteId — active/achieved/missed milestones with current progress and issues. */
goals.get("/:athleteId", async (c) => {
  const athleteId = c.req.param("athleteId");

  try {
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
    const { progress, issues } = evaluateGoalHealth(
      profile,
      milestones,
      activities,
      today,
    );

    return c.json({ milestones, progress, issues });
  } catch (error) {
    return c.json({ error: String(error) }, 500);
  }
});

export default goals;
