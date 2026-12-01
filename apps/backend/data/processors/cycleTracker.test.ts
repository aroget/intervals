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
});
