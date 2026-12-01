/** Pure: link historical Intervals.icu WORKOUT events to stored prescriptions by date + name. */
import type { IntervalsCalendarEvent } from "./client.js";
import { eventNameFor } from "./commit.js";

const norm = (s: string) => s.toLowerCase().replace(/[—–-]/g, "-").replace(/\s+/g, " ").trim();

const sportFamily = (s: string): string => {
  const t = s.toLowerCase();
  if (t.includes("run")) return "run";
  if (t.includes("ride") || t.includes("bike") || t.includes("cycl")) return "ride";
  if (t.includes("swim")) return "swim";
  return t;
};

/** Event with no type is accepted; otherwise sport families must agree. */
const sportCompatible = (eventType: string | null | undefined, sport: string) =>
  !eventType || sportFamily(eventType) === sportFamily(sport);

export function matchEventsToPrescriptions(
  events: IntervalsCalendarEvent[],
  prescriptions: { workoutDate: string; sport: string; intensity: string; durationMin: number }[],
): {
  /** All links: exact-name matches plus fallbackMatches. */
  matches: { date: string; eventId: string }[];
  /** Subset of matches linked by the single-event/single-prescription day fallback. */
  fallbackMatches: { date: string; eventId: string }[];
  unmatchedEvents: IntervalsCalendarEvent[];
  unmatchedDates: string[];
} {
  const workouts = events.filter((e) => e.category === "WORKOUT");
  const matches: { date: string; eventId: string }[] = [];
  const usedEventIds = new Set<string>();
  const fallbackMatches: { date: string; eventId: string }[] = [];

  // Pass 1: exact name match (takes precedence, consumes events first).
  const pending: typeof prescriptions = [];
  for (const p of prescriptions) {
    const want = norm(eventNameFor(p));
    const candidates = workouts.filter(
      (e) => e.start_date_local.slice(0, 10) === p.workoutDate && norm(e.name) === want,
    );
    if (candidates.length === 1 && !usedEventIds.has(String(candidates[0].id))) {
      matches.push({ date: p.workoutDate, eventId: String(candidates[0].id) });
      usedEventIds.add(String(candidates[0].id));
    } else {
      pending.push(p);
    }
  }

  // Pass 2: conservative fallback — one free event and one pending prescription on the date, compatible sport.
  const unmatchedDates: string[] = [];
  for (const p of pending) {
    const free = workouts.filter(
      (e) => e.start_date_local.slice(0, 10) === p.workoutDate && !usedEventIds.has(String(e.id)),
    );
    const sameDay = pending.filter((q) => q.workoutDate === p.workoutDate);
    if (free.length === 1 && sameDay.length === 1 && sportCompatible(free[0].type, p.sport)) {
      const m = { date: p.workoutDate, eventId: String(free[0].id) };
      matches.push(m);
      fallbackMatches.push(m);
      usedEventIds.add(m.eventId);
    } else {
      unmatchedDates.push(p.workoutDate);
    }
  }
  return {
    matches,
    fallbackMatches,
    unmatchedEvents: workouts.filter((e) => !usedEventIds.has(String(e.id))),
    unmatchedDates,
  };
}
