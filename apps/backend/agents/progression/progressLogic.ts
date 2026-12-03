// apps/backend/agents/progression/progressLogic.ts
// Pure helpers for progressData.ts (kept apart so they can be unit-tested without the DB client).
import { addDays } from "../../utils/dates.js";
import type { NotebookItem } from "../notebook/types.js";

const datePart = (s: string) => s.slice(0, 10);

/**
 * The day history is judged "as of": a day that has not happened yet cannot be missed, so a plan for a
 * future date still looks at the world as it is today. Falls back to the planning date without a real today.
 */
export function effectiveToday(planningDate: string, realToday: string | null | undefined): string {
  if (!realToday) return planningDate;
  return planningDate < realToday ? planningDate : realToday;
}

/** Key of a prescription within a day (two prescriptions can share a date). */
export const rxKey = (date: string, sport: string) => `${date}|${sport}`;

/**
 * Was training interrupted recently? Illness overlapping the last `windowDays`, or pain that started within them.
 * A long-standing active niggle with no end date does not count as an interruption.
 */
export function interrupted(items: NotebookItem[], today: string, windowDays = 14): boolean {
  const from = addDays(today, -windowDays);
  return items.some((i) => {
    const start = i.startsOn ?? datePart(i.createdAt);
    if (i.subtype === "pain") return start >= from && start <= today;
    if (i.subtype !== "illness") return false;
    const end = i.endsOn ?? (i.status === "resolved" && i.resolvedAt ? datePart(i.resolvedAt) : today);
    return start <= today && end >= from;
  });
}

export const adherenceMemoKey = (athleteId: string, asOf: string, from: string) => `adh|${athleteId}|${asOf}|${from}`;
export const isAdherenceKeyOf = (key: string, athleteId: string) => key.startsWith(`adh|${athleteId}|`);
