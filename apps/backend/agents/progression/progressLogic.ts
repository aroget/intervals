// apps/backend/agents/progression/progressLogic.ts
// Pure helpers for progressData.ts (kept apart so they can be unit-tested without the DB client).
import { addDays } from "../../utils/dates.js";
import type { NotebookItem } from "../notebook/types.js";
import { workMinutesAchieved } from "../../data/processors/sessionMatch.js";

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

const RESTRICTIVE = new Set(["unavailable", "max_duration", "no_intensity", "avoid_sport"]);
/**
 * Was training interrupted recently? Illness overlapping the window, or SIGNIFICANT pain (at stop severity or unknown severity, worsening,
 * or restricting training) that started within it. Mild soreness is not an interruption.
 */
export function interrupted(items: NotebookItem[], today: string, opts: { windowDays: number; painStopSeverity: number }): boolean {
  const from = addDays(today, -opts.windowDays);
  return items.some((i) => {
    const start = i.startsOn ?? datePart(i.createdAt);
    if (i.subtype === "pain") {
      const significant = (i.severity ?? Number.POSITIVE_INFINITY) >= opts.painStopSeverity || i.trend === "worse" || i.effects.some((e) => RESTRICTIVE.has(e.type));
      return significant && start >= from && start <= today;
    }
    if (i.subtype !== "illness") return false;
    const end = i.endsOn ?? (i.status === "resolved" && i.resolvedAt ? datePart(i.resolvedAt) : today);
    return start <= today && end >= from;
  });
}

export const adherenceMemoKey = (athleteId: string, asOf: string, from: string) => `adh|${athleteId}|${asOf}|${from}`;
export const isAdherenceKeyOf = (key: string, athleteId: string) => key.startsWith(`adh|${athleteId}|`);

export const MIN_LADDER_EFFORT_SEC = 20;
export const MIN_ADHERENCE_EFFORT_SEC = 120;
/** Session matching and the FTP check use only efforts of at least 2 minutes (as before). */
export const forAdherence = <T extends { seconds: number }>(efforts: T[]): T[] => efforts.filter((e) => e.seconds >= MIN_ADHERENCE_EFFORT_SEC);
/** Work minutes for the ladder; null = unmeasured (no power efforts or no FTP), which the ladder treats as no evidence. */
export function ladderWorkMinutes(phases: { label: string; durationMin: number; intensityPct: number }[], efforts: { minutes: number; watts: number }[], ftp: number | null, hadPower = false): number | null {
  // Power was recorded but no work effort reached 20 s: the session did not deliver its work (0), not "no evidence".
  if (ftp === null || (efforts.length === 0 && !hadPower)) return null;
  return workMinutesAchieved(phases, efforts, ftp);
}
