import type { PrescribedWorkout } from "../../types.js";

export interface PlannedWorkout {
  date: string;
  sport: string;
  durationMin: number;
  intensity: string;
  periodizationPhase?: string;
}

/** Pure: prescription rows → the shape coach/prompt.ts expects for "WEEK PLAN SO FAR". */
export function toPlannedWorkouts(rows: PrescribedWorkout[]): PlannedWorkout[] {
  return rows
    .filter((r) => r.sport && r.durationMin != null && r.intensity)
    .map((r) => ({
      date: r.workoutDate,
      sport: r.sport as string,
      durationMin: r.durationMin as number,
      intensity: r.intensity as string,
      periodizationPhase: (r.agentOutput as { periodizationPhase?: string } | null)?.periodizationPhase,
    }));
}
