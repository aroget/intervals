import type { AgentTool } from "../llm/types.js";
import type { Activity } from "../../types.js";
import { loadActivities } from "../../db/loaders.js";

export const getWorkoutHistory: AgentTool<
  { athleteId: string; days?: number; sport?: string },
  Activity[]
> = {
  name: "getWorkoutHistory",
  description:
    "Fetch completed activities for the athlete. Optionally filter by sport (run, bike, swim, strength) and number of days back.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      days: {
        type: "number",
        description: "Days to look back (default 30, max 365)",
      },
      sport: {
        type: "string",
        description: "Filter by sport type e.g. run, bike, swim",
      },
    },
    required: ["athleteId"],
  },
  async execute({ athleteId, days = 30, sport }) {
    const activities = await loadActivities(athleteId, Math.min(days, 365));
    const filtered = sport
      ? activities.filter((a) => a.sport === sport.toLowerCase())
      : activities;
    // loadActivities sorts ascending; this tool's contract is most-recent-first.
    return filtered.slice().reverse();
  },
};
