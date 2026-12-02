import type { AgentTool } from "../llm/types.js";
import { loadProfile } from "../../db/loaders.js";
import { todayFor } from "../../utils/dates.js";
import {
  getCyclePosition,
  getDayOfWeek,
} from "../../data/processors/cycleTracker.js";

interface CycleInfo {
  weekNumber: 1 | 2 | 3 | 4;
  weekType: string;
  dayOfCycle: number;
  daysRemainingInWeek: number;
  isRecoveryWeek: boolean;
  todayMaxHours: number;
  dayOfWeek: string;
}

export const getCyclePosition_tool: AgentTool<
  { athleteId: string; today?: string },
  CycleInfo | null
> = {
  name: "getCyclePosition",
  description:
    "Get the current position within the 4-week training cycle (week 1=base, 2=build, 3=peak, 4=recovery) and the athlete's max training hours for today.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      today: {
        type: "string",
        description: "ISO date override (default: today)",
      },
    },
    required: ["athleteId"],
  },
  async execute({ athleteId, today }) {
    let profile;
    try {
      profile = await loadProfile(athleteId);
    } catch {
      return null;
    }
    if (!profile.cycleStartDate) return null;

    const targetDate = today ?? todayFor(profile.timezone ?? "UTC", new Date());
    const position = getCyclePosition(profile.cycleStartDate, targetDate);
    const dayName = getDayOfWeek(targetDate);

    return {
      ...position,
      todayMaxHours: profile.weeklyMaxHours[dayName] ?? 1,
      dayOfWeek: dayName,
    };
  },
};
