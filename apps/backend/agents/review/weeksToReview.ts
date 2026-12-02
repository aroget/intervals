import { cycleWeekBounds } from "../../data/processors/cycleTracker.js";
import { addDays } from "../../utils/dates.js";

export interface ExistingReview { weekStart: string; cycleStartDate: string; finalizedAt: string | null; supersededAt: string | null }
export interface WeekPlan { weekStart: string; weekEnd: string; weekNumber: 1 | 2 | 3 | 4; finalize: boolean }

/** Pure: which finished cycle weeks to (re)compute, and which stale rows to supersede. */
export function weeksToReview(
  cycleStart: string,
  today: string,
  existing: ExistingReview[],
  th: { lookbackWeeks: number; finalizeAfterDays: number },
): { compute: WeekPlan[]; supersede: string[] } {
  const current = cycleWeekBounds(cycleStart, today);
  const byStart = new Map(existing.map((e) => [e.weekStart, e]));
  const compute: WeekPlan[] = [];
  for (let i = 0; i < th.lookbackWeeks; i++) {
    const weekEnd = addDays(current.weekStart, -1 - 7 * i);
    const weekStart = addDays(weekEnd, -6);
    const row = byStart.get(weekStart);
    if (row && row.finalizedAt !== null && row.cycleStartDate === cycleStart) continue;
    compute.push({
      weekStart,
      weekEnd,
      weekNumber: cycleWeekBounds(cycleStart, weekStart).weekNumber,
      finalize: today > addDays(weekEnd, th.finalizeAfterDays),
    });
  }
  const computing = new Set(compute.map((w) => w.weekStart));
  const supersede = existing
    .filter((e) => e.finalizedAt === null && e.supersededAt === null && e.cycleStartDate !== cycleStart && !computing.has(e.weekStart))
    .map((e) => e.weekStart);
  return { compute, supersede };
}
