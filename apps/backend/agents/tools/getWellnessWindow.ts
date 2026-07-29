import type { AgentTool } from "../llm/types.js";
import type { WellnessLog } from "../../types.js";
import { loadWellness } from "../../db/loaders.js";

export const getWellnessWindow: AgentTool<
  { days: number; athleteId: string },
  WellnessLog[]
> = {
  name: "getWellnessWindow",
  description:
    "Fetch DAILY wellness logs (HRV, RHR, sleep score) for the last N days. Returns individual daily readings - for trend analysis, compare averages across multiple days rather than focusing on single-day values. Day-to-day volatility is normal; look for patterns over 3-7 days.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string", description: "Athlete ID" },
      days: {
        type: "number",
        description: "Number of days to look back (max 90)",
      },
    },
    required: ["athleteId", "days"],
  },
  async execute({ athleteId, days }) {
    return loadWellness(athleteId, Math.min(days, 90));
  },
};
