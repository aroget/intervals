import { describe, it, expect } from "vitest";
import { matchEventsToPrescriptions } from "./eventLinker.js";
import type { IntervalsCalendarEvent } from "./client.js";

const ev = (id: number, date: string, name: string, category = "WORKOUT"): IntervalsCalendarEvent => ({
  id,
  category,
  start_date_local: `${date}T07:00:00`,
  name,
});
const rx = (date: string, sport = "run", intensity = "easy", durationMin = 45) => ({
  workoutDate: date,
  sport,
  intensity,
  durationMin,
});

describe("matchEventsToPrescriptions", () => {
  it("matches a workout event to the prescription on the same date with the same name", () => {
    const r = matchEventsToPrescriptions([ev(1, "2026-11-02", "Run — easy 45min")], [rx("2026-11-02")]);
    expect(r.matches).toEqual([{ date: "2026-11-02", eventId: "1" }]);
    expect(r.unmatchedEvents).toEqual([]);
  });

  it("tolerates dash and case differences in the name", () => {
    const r = matchEventsToPrescriptions([ev(2, "2026-11-03", "run - EASY 45min")], [rx("2026-11-03")]);
    expect(r.matches).toHaveLength(1);
  });

  it("ignores non-workout events and leaves unmatched ones flagged", () => {
    const r = matchEventsToPrescriptions(
      [ev(3, "2026-11-04", "Coach Notes", "NOTE"), ev(4, "2026-11-05", "Something else")],
      [rx("2026-11-04"), rx("2026-11-05")],
    );
    expect(r.matches).toEqual([]);
    expect(r.unmatchedEvents.map((e) => e.id)).toEqual([4]);
    expect(r.unmatchedDates).toEqual(["2026-11-04", "2026-11-05"]);
  });

  it("skips ambiguous matches (two identical events on one day)", () => {
    const r = matchEventsToPrescriptions(
      [ev(5, "2026-11-06", "Run — easy 45min"), ev(6, "2026-11-06", "Run — easy 45min")],
      [rx("2026-11-06")],
    );
    expect(r.matches).toEqual([]);
    expect(r.unmatchedDates).toEqual(["2026-11-06"]);
  });
});
