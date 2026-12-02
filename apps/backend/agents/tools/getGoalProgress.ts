import { loadProfile, loadActivities, loadGoalMilestones } from "../../db/loaders.js";
import {
  evaluateGoalHealth,
  type MilestoneProgress,
  type GoalIssue,
} from "../../data/processors/goalHealth.js";
import { todayFor } from "../../utils/dates.js";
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
    const [profile, activities, milestones] = await Promise.all([
      loadProfile(athleteId),
      loadActivities(athleteId, 90),
      loadGoalMilestones(athleteId, { excludeStatus: "superseded" }),
    ]);

    const today = todayFor(profile.timezone ?? "UTC", new Date());
    return evaluateGoalHealth(profile, milestones, activities, today);
  },
};
