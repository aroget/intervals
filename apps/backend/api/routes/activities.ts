import { Hono } from "hono";
import { db } from "../../db/client.js";
import { fromActivityRow } from "../../data/intervals/mapper.js";
import { loadActivityIntervals } from "../../db/loaders.js";
import { formatIntervalsSummary } from "../../data/intervals/processor.js";
import { normalizeSport } from "@intervals/shared/validators";

const activities = new Hono();

/** GET /activities/:activityId - Get activity with intervals */
activities.get("/:activityId", async (c) => {
  const activityId = c.req.param("activityId");

  // Load activity
  const { data: activity, error } = await db
    .from("activities")
    .select("*")
    .eq("id", activityId)
    .single();

  if (error || !activity) {
    return c.json({ error: "Activity not found" }, 404);
  }

  // Load intervals
  const intervals = await loadActivityIntervals(activityId);

  // Format summary if intervals exist
  const sport = normalizeSport(activity.sport ?? "");
  const summary =
    intervals.length > 0 ? formatIntervalsSummary(intervals, sport) : null;

  return c.json({
    activity: fromActivityRow(activity),
    intervals,
    intervalsSummary: summary,
  });
});

export default activities;
