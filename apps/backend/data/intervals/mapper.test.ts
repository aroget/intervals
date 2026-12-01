import { describe, it, expect } from "vitest";
import { sleepFromRaw, toWellnessRow, toActivityRow } from "./mapper.js";
import type { IntervalsWellness, IntervalsActivity } from "./client.js";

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

describe("toActivityRow", () => {
  const raw = {
    id: "i123",
    start_date_local: "2026-11-02T07:00:00",
    name: "Morning Run",
    type: "Run",
    moving_time: 3600,
    icu_rpe: 3,
    feel: 2,
    session_rpe: 180,
    icu_chat_id: 9876,
    paired_event_id: 5544,
    description: "legs heavy",
  } as unknown as IntervalsActivity;

  it("maps feel, session_rpe, chat id and pairing", () => {
    const row = toActivityRow(raw, "a1");
    expect(row.rpe).toBe(3);
    expect(row.feel).toBe(2);
    expect(row.session_rpe).toBe(180);
    expect(row.icu_chat_id).toBe("9876");
    expect(row.paired_event_id).toBe("5544");
  });

  it("uses null when the optional fields are absent", () => {
    const row = toActivityRow({ ...raw, feel: undefined, icu_chat_id: undefined, paired_event_id: undefined } as unknown as IntervalsActivity, "a1");
    expect(row.feel).toBeNull();
    expect(row.icu_chat_id).toBeNull();
    expect(row.paired_event_id).toBeNull();
  });

  it("no longer maps the non-existent athlete_comment field", () => {
    expect("athlete_comments" in toActivityRow(raw, "a1")).toBe(false);
  });
});
