import { describe, it, expect } from "vitest";
import { addDays, isIsoDate, todayFor } from "./dates.js";

describe("addDays", () => {
  it("adds and subtracts calendar days", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("todayFor", () => {
  const now = new Date("2026-11-30T23:30:00Z");
  it("returns the athlete-local date", () => {
    expect(todayFor("UTC", now)).toBe("2026-11-30");
    expect(todayFor("Asia/Tokyo", now)).toBe("2026-12-01");
    expect(todayFor("America/Los_Angeles", now)).toBe("2026-11-30");
  });
  it("falls back to UTC for an invalid timezone", () => {
    expect(todayFor("Not/AZone", now)).toBe("2026-11-30");
  });
});

describe("isIsoDate", () => {
  it("accepts real YYYY-MM-DD dates", () => {
    expect(isIsoDate("2026-11-30")).toBe(true);
    expect(isIsoDate("2028-02-29")).toBe(true);
  });
  it("rejects malformed, impossible and non-string values", () => {
    for (const v of ["", "2026-1-5", "2026-11-30T00:00", "2026-02-30", "2026-13-01", "x", " 2026-11-30", null, 20261130])
      expect(isIsoDate(v)).toBe(false);
  });
});
