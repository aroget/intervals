import { addDays } from "../../utils/dates.js";

export interface DayValue { date: string; value: number | null }
export interface WeekStatus { flag: boolean | null; weekN: number; baselineN: number }

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v: number[]) => {
  const m = mean(v);
  return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
};
const vals = (pts: DayValue[], from: string, to: string, f: (x: number) => number | null): number[] =>
  pts
    .filter((p) => p.date >= from && p.date <= to && p.value !== null)
    .map((p) => f(p.value as number))
    .filter((x): x is number => x !== null && Number.isFinite(x));
const lnOk = (x: number) => (x > 0 ? Math.log(x) : null);
const id = (x: number) => (x > 0 ? x : null); // 0 h of sleep is a missing sync, not a night without sleep
const EPS = 1e-9; // float tolerance so a week exactly at a flat baseline never flags

export function hrvStatus(
  points: DayValue[],
  weekStart: string,
  weekEnd: string,
  th: { baselineDays: number; minBaseline: number; minWeekDays: number; swcSd: number; daysBelow: number },
): WeekStatus {
  const base = vals(points, addDays(weekStart, -th.baselineDays), addDays(weekStart, -1), lnOk);
  const week = vals(points, weekStart, weekEnd, lnOk);
  if (base.length < th.minBaseline || week.length < th.minWeekDays) return { flag: null, weekN: week.length, baselineN: base.length };
  const lower = mean(base) - th.swcSd * sd(base);
  // Spec 3.7: the week's MEAN must be below the normal band AND at least daysBelow of its days must be below it.
  const below = week.filter((x) => x < lower - EPS).length;
  return { flag: mean(week) < lower - EPS && below >= th.daysBelow, weekN: week.length, baselineN: base.length };
}

export function sleepStatus(
  points: DayValue[],
  weekStart: string,
  weekEnd: string,
  th: { baselineDays: number; minBaseline: number; minWeekDays: number; sd: number },
): WeekStatus {
  const base = vals(points, addDays(weekStart, -th.baselineDays), addDays(weekStart, -1), id);
  const week = vals(points, weekStart, weekEnd, id);
  if (base.length < th.minBaseline || week.length < th.minWeekDays) return { flag: null, weekN: week.length, baselineN: base.length };
  return { flag: mean(week) < mean(base) - th.sd * sd(base) - EPS, weekN: week.length, baselineN: base.length };
}
