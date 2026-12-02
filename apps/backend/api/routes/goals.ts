import { Hono } from "hono";
import { loadProfile, loadActivities, loadGoalMilestones } from "../../db/loaders.js";
import { todayFor } from "../../utils/dates.js";
import { evaluateGoalHealth } from "../../data/processors/goalHealth.js";

const goals = new Hono();

/** GET /goals/:athleteId — active/achieved/missed milestones with current progress and issues. */
goals.get("/:athleteId", async (c) => {
  const athleteId = c.req.param("athleteId");

  try {
    const [profile, activities, milestones] = await Promise.all([
      loadProfile(athleteId),
      loadActivities(athleteId, 90),
      loadGoalMilestones(athleteId, { excludeStatus: "superseded" }),
    ]);

    const today = todayFor(profile.timezone ?? "UTC", new Date());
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
