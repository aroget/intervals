import { loadPrescribedWorkouts } from "../../db/loaders.js";
import type { AgentTool } from "../llm/types.js";

interface WorkoutSummary {
  workoutDate: string;
  sport: string | null;
  durationMin: number | null;
  intensity: string | null;
  structure: string | null;
  rationale: string | null;
  periodizationPhase: string | null;
  completed: boolean;
}

export const getPrescribedWorkouts: AgentTool<
  { athleteId: string; days?: number },
  WorkoutSummary[]
> = {
  name: "getPrescribedWorkouts",
  description:
    "Fetch workouts prescribed by the Coach Agent. Use this to discuss what was planned, explain why a specific workout was chosen, or review the training structure over recent days.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      days: {
        type: "number",
        description: "How many days back to look (default 14, max 60)",
      },
    },
    required: ["athleteId"],
  },
  async execute({ athleteId, days = 14 }) {
    const workouts = await loadPrescribedWorkouts(athleteId, {
      daysBack: Math.min(days, 60),
    });

    return workouts
      .map((w) => ({
        workoutDate: w.workoutDate,
        sport: w.sport,
        durationMin: w.durationMin,
        intensity: w.intensity,
        structure: w.structure,
        rationale: w.rationale,
        periodizationPhase:
          (w.agentOutput?.periodizationPhase as string) ?? null,
        completed: w.completed,
      }))
      .reverse(); // loader returns ascending; this tool has always returned newest-first
  },
};
