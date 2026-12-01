import { describe, it, expect } from "vitest";
import { matchEventsToPrescriptions } from "./eventLinker.js";
import type { IntervalsCalendarEvent } from "./client.js";

const ev = (
  id: number,
  date: string,
  name: string,
  category = "WORKOUT",
  type?: string,
): IntervalsCalendarEvent => ({
  id,
  category,
  start_date_local: `${date}T07:00:00`,
  name,
  ...(type ? { type } : {}),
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
      [ev(3, "2026-11-04", "Coach Notes", "NOTE"), ev(4, "2026-11-05", "Something else", "WORKOUT", "Ride")],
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

  describe("fallback pass", () => {
    it("links the single event / single prescription day despite a different name", () => {
      const r = matchEventsToPrescriptions([ev(10, "2026-11-10", "Long Run", "WORKOUT", "Run")], [rx("2026-11-10")]);
      expect(r.matches).toEqual([{ date: "2026-11-10", eventId: "10" }]);
      expect(r.fallbackMatches).toEqual([{ date: "2026-11-10", eventId: "10" }]);
      expect(r.unmatchedEvents).toEqual([]);
      expect(r.unmatchedDates).toEqual([]);
    });

    it("accepts an event with no type", () => {
      const r = matchEventsToPrescriptions([ev(11, "2026-11-11", "Tempo")], [rx("2026-11-11")]);
      expect(r.matches).toHaveLength(1);
    });

    it("does not link when two events are on that day", () => {
      const r = matchEventsToPrescriptions(
        [ev(12, "2026-11-12", "Long Run", "WORKOUT", "Run"), ev(13, "2026-11-12", "Tempo", "WORKOUT", "Run")],
        [rx("2026-11-12")],
      );
      expect(r.matches).toEqual([]);
      expect(r.unmatchedDates).toEqual(["2026-11-12"]);
    });

    it("does not link on sport mismatch", () => {
      const r = matchEventsToPrescriptions([ev(14, "2026-11-14", "Long Ride", "WORKOUT", "Ride")], [rx("2026-11-14", "run")]);
      expect(r.matches).toEqual([]);
      expect(r.unmatchedEvents.map((e) => e.id)).toEqual([14]);
    });

    it("name match wins and consumes the event first", () => {
      const r = matchEventsToPrescriptions(
        [ev(15, "2026-11-15", "Run — easy 45min", "WORKOUT", "Run"), ev(16, "2026-11-15", "Tempo", "WORKOUT", "Run")],
        [rx("2026-11-15")],
      );
      expect(r.matches).toEqual([{ date: "2026-11-15", eventId: "15" }]);
      expect(r.fallbackMatches).toEqual([]);
      expect(r.unmatchedEvents.map((e) => e.id)).toEqual([16]);
    });
  });
});
