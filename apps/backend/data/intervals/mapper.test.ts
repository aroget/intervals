import { describe, it, expect } from "vitest";
import { sleepFromRaw, toWellnessRow, toActivityRow, fromPrescribedWorkoutRow } from "./mapper.js";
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

describe("fromPrescribedWorkoutRow lock fields", () => {
  const row = {
    id: "p1", athlete_id: "a", workout_date: "2026-12-02", sport: "bike", duration_min: 60, intensity: "easy", session_type: "endurance",
    energy_system: "base", had_deviation_flag: false, deviation_severity: null, structure: "- 60m 60%", rationale: "r", agent_output: {}, model_used: "m",
    completed: false, provider_event_id: "123", committed_at: "2026-12-01T07:00:00Z", provider_sync_pending: true,
    athlete_confirmed_at: "2026-12-01T08:00:00Z", adapted_reason: "readiness is low", source: "regenerate",
  };
  it("maps the lock, sync and provenance fields", () => {
    expect(fromPrescribedWorkoutRow(row)).toMatchObject({
      athleteConfirmedAt: "2026-12-01T08:00:00Z", adaptedReason: "readiness is low", source: "regenerate", providerSyncPending: true,
    });
  });
  it("defaults them to null/false when absent", () => {
    const { athlete_confirmed_at, adapted_reason, source, provider_sync_pending, ...rest } = row;
    expect(fromPrescribedWorkoutRow(rest)).toMatchObject({ athleteConfirmedAt: null, adaptedReason: null, source: null, providerSyncPending: false });
  });
});

describe("fromPrescribedWorkoutRow decision trace", () => {
  it("maps decision_trace and defaults it to null", () => {
    const base = { id: "p1", athlete_id: "a", workout_date: "2026-12-02", sport: "bike", duration_min: 60, intensity: "easy", agent_output: {} };
    expect(fromPrescribedWorkoutRow({ ...base, decision_trace: { v: 1 } })).toMatchObject({ decisionTrace: { v: 1 } });
    expect(fromPrescribedWorkoutRow(base)).toMatchObject({ decisionTrace: null });
  });
});
