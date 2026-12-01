/** Pure: link historical Intervals.icu WORKOUT events to stored prescriptions by date + name. */
import type { IntervalsCalendarEvent } from "./client.js";
import { eventNameFor } from "./commit.js";

const norm = (s: string) => s.toLowerCase().replace(/[—–-]/g, "-").replace(/\s+/g, " ").trim();

export function matchEventsToPrescriptions(
  events: IntervalsCalendarEvent[],
  prescriptions: { workoutDate: string; sport: string; intensity: string; durationMin: number }[],
): {
  matches: { date: string; eventId: string }[];
  unmatchedEvents: IntervalsCalendarEvent[];
  unmatchedDates: string[];
} {
  const workouts = events.filter((e) => e.category === "WORKOUT");
  const matches: { date: string; eventId: string }[] = [];
  const unmatchedDates: string[] = [];
  const usedEventIds = new Set<string>();

  for (const p of prescriptions) {
    const want = norm(eventNameFor(p));
    const candidates = workouts.filter(
      (e) => e.start_date_local.slice(0, 10) === p.workoutDate && norm(e.name) === want,
    );
    if (candidates.length === 1) {
      matches.push({ date: p.workoutDate, eventId: String(candidates[0].id) });
      usedEventIds.add(String(candidates[0].id));
    } else {
      unmatchedDates.push(p.workoutDate);
    }
  }
  return {
    matches,
    unmatchedEvents: workouts.filter((e) => !usedEventIds.has(String(e.id))),
    unmatchedDates,
  };
}
