import { describe, it, expect } from "vitest";
import { sleepFromRaw, toWellnessRow } from "./mapper.js";
import type { IntervalsWellness } from "./client.js";

describe("sleepFromRaw", () => {
  it("converts sleepSecs to hours (1 decimal) and stringifies quality", () => {
    expect(sleepFromRaw({ sleepSecs: 27000, sleepQuality: 2 })).toEqual({
      sleep_hours: 7.5,
      sleep_quality: "2",
    });
  });

  it("returns nulls when fields are absent", () => {
    expect(sleepFromRaw({})).toEqual({ sleep_hours: null, sleep_quality: null });
  });

  it("treats 0 seconds as no data", () => {
    expect(sleepFromRaw({ sleepSecs: 0 }).sleep_hours).toBeNull();
  });
});

describe("toWellnessRow", () => {
  it("populates sleep_hours / sleep_quality from the Intervals payload", () => {
    const row = toWellnessRow(
      {
        id: "2026-11-01",
        hrv: 50,
        hrvScore: null,
        restingHR: 48,
        sleepScore: 80,
        sleepSecs: 25200,
        sleepQuality: 1,
      } as unknown as IntervalsWellness,
      "a1",
    );
    expect(row.log_date).toBe("2026-11-01");
    expect(row.sleep_hours).toBe(7);
    expect(row.sleep_quality).toBe("1");
    expect(row.sleep_score).toBe(80);
  });
});
