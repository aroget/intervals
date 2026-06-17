import { db } from "../../db/client.js";
import type { AgentTool } from "../llm/types.js";
import { loadActivityIntervals } from "../../db/loaders.js";
import { formatIntervalsSummary } from "../../data/intervals/processor.js";
import { normalizeSport } from "@intervals/shared/validators";

export const getActivityIntervals: AgentTool<
  { activityId: string; format?: "summary" | "raw" },
  string | any[]
> = {
  name: "getActivityIntervals",
  description:
    "Get detailed interval breakdown for a specific activity. Shows pace/speed, HR, cadence, power, and sport-specific metrics (vertical oscillation, ground contact time for running) for each interval. Use this when the user asks about workout structure, interval pacing, or wants to see how they executed a structured workout.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      activityId: {
        type: "string",
        description: "The UUID of the activity",
      },
      format: {
        type: "string",
        enum: ["summary", "raw"],
        description:
          "Return format: 'summary' for human-readable text (default), 'raw' for detailed JSON data",
      },
    },
    required: ["activityId"],
  },
  async execute({ activityId, format = "summary" }) {
    // Load intervals
    const intervals = await loadActivityIntervals(activityId);

    if (!intervals.length) {
      return "No interval data available for this activity. It may not have been analyzed yet or has no structured intervals.";
    }

    // Get sport type from activity
    const { data: activity } = await db
      .from("activities")
      .select("sport")
      .eq("id", activityId)
      .single();

    if (!activity) {
      return "Activity not found";
    }

    const sport = normalizeSport(activity.sport ?? "");

    if (format === "raw") {
      return intervals;
    }

    // Return formatted summary
    return formatIntervalsSummary(intervals, sport);
  },
};
