import { describe, it, expect } from "vitest";
import { getDayOfWeek, getCyclePosition, cycleWeekBounds } from "./cycleTracker.js";

describe("getDayOfWeek", () => {
  it("returns the weekday of the calendar date regardless of the runtime timezone", () => {
    expect(getDayOfWeek("2026-05-04")).toBe("monday");
    expect(getDayOfWeek("2026-05-10")).toBe("sunday");
    expect(getDayOfWeek("2026-11-29")).toBe("sunday");
  });
});

describe("cycleWeekBounds", () => {
  it("returns the 7-day cycle week containing the date", () => {
    expect(cycleWeekBounds("2026-05-04", "2026-05-13")).toEqual({
      weekStart: "2026-05-11",
      weekEnd: "2026-05-17",
      weekNumber: 2,
    });
  });

  it("handles the first day and the last day of a week", () => {
    expect(cycleWeekBounds("2026-05-04", "2026-05-04").weekStart).toBe("2026-05-04");
    expect(cycleWeekBounds("2026-05-04", "2026-05-10").weekEnd).toBe("2026-05-10");
  });

  it("wraps into later 28-day blocks", () => {
    // Block 2 starts 2026-06-01 (28 days after 2026-05-04); 2026-06-09 is day 9 → week 2 of block 2.
    expect(cycleWeekBounds("2026-05-04", "2026-06-09")).toEqual({
      weekStart: "2026-06-08",
      weekEnd: "2026-06-14",
      weekNumber: 2,
    });
  });

  it("agrees with getCyclePosition on the week number", () => {
    expect(cycleWeekBounds("2026-05-04", "2026-05-20").weekNumber).toBe(getCyclePosition("2026-05-04", "2026-05-20").weekNumber);
  });

  it("is floor-based for dates before the cycle start", () => {
    const cases: [string, string, string, 1 | 2 | 3 | 4][] = [
      ["2026-05-03", "2026-04-27", "2026-05-03", 4], // 1 day before
      ["2026-04-27", "2026-04-27", "2026-05-03", 4], // 7 days before
      ["2026-04-26", "2026-04-20", "2026-04-26", 3], // 8 days before
      ["2026-04-04", "2026-03-30", "2026-04-05", 4], // 30 days before
    ];
    for (const [date, weekStart, weekEnd, weekNumber] of cases) {
      const r = cycleWeekBounds("2026-05-04", date);
      expect(r).toEqual({ weekStart, weekEnd, weekNumber });
      expect(getDayOfWeek(r.weekStart)).toBe(getDayOfWeek("2026-05-04"));
      expect(date >= r.weekStart && date <= r.weekEnd).toBe(true);
    }
  });
});
