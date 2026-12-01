import { loadPrescribedWorkouts } from "../db/loaders.js";
import { cycleWeekBounds } from "../data/processors/cycleTracker.js";
import { toPlannedWorkouts, type PlannedWorkout } from "../data/processors/weekPlan.js";
import { addDays } from "../utils/dates.js";

/** This cycle week's prescriptions from the week start through yesterday (empty on the first day of the week). */
export async function loadWeekSoFar(
  athleteId: string,
  cycleStartDate: string,
  today: string,
): Promise<PlannedWorkout[]> {
  const { weekStart } = cycleWeekBounds(cycleStartDate, today);
  const yesterday = addDays(today, -1);
  if (weekStart > yesterday) return [];
  return toPlannedWorkouts(await loadPrescribedWorkouts(athleteId, { from: weekStart, to: yesterday }));
}
