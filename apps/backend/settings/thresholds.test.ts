// apps/backend/settings/thresholds.test.ts
import { describe, it, expect } from "vitest";
import { resolveThreshold, thresholdValue, DEFAULT_SETTINGS } from "./thresholds.js";

describe("resolveThreshold", () => {
  it("falls back to the global default", () => {
    expect(resolveThreshold("notebook.excused_days_checkin", DEFAULT_SETTINGS)).toEqual({ value: 7, source: "default" });
  });

  it("uses the level default when the level defines one", () => {
    const beginner = resolveThreshold("notebook.excused_days_checkin", { level: "beginner" });
    const advanced = resolveThreshold("notebook.excused_days_checkin", { level: "advanced" });
    expect(beginner).toEqual({ value: 5, source: "level" });
    expect(advanced).toEqual({ value: 7, source: "default" });
  });

  it("applies precedence override > calibration > level > default for non-safety keys", () => {
    const base = { level: "beginner" as const };
    expect(thresholdValue("notebook.excused_days_checkin", { ...base, calibration: { "notebook.excused_days_checkin": { value: 9, n: 20 } } })).toBe(9);
    expect(
      resolveThreshold("notebook.excused_days_checkin", {
        ...base,
        overrides: { "notebook.excused_days_checkin": 11 },
        calibration: { "notebook.excused_days_checkin": { value: 9, n: 20 } },
      }),
    ).toEqual({ value: 11, source: "override" });
  });

  it("safety keys can only be tightened, never loosened (lower_is_safer)", () => {
    // default pain stop severity is 4; an override of 7 would loosen → ignored (stays at the level default)
    expect(resolveThreshold("notebook.pain_stop_severity", { overrides: { "notebook.pain_stop_severity": 7 } })).toEqual({
      value: 4,
      source: "default",
    });
    // an override of 3 tightens → accepted
    expect(resolveThreshold("notebook.pain_stop_severity", { overrides: { "notebook.pain_stop_severity": 3 } })).toEqual({
      value: 3,
      source: "override",
    });
  });

  it("safety keys can only be tightened (higher_is_safer)", () => {
    expect(thresholdValue("notebook.illness_return_days", { calibration: { "notebook.illness_return_days": { value: 1, n: 50 } } })).toBe(3);
    expect(thresholdValue("notebook.illness_return_days", { calibration: { "notebook.illness_return_days": { value: 5, n: 50 } } })).toBe(5);
  });

  it("tightening is measured against the level default, not the global default", () => {
    // beginner illness_return_days default is 4; an override of 3 would loosen relative to 4 → ignored
    expect(thresholdValue("notebook.illness_return_days", { level: "beginner", overrides: { "notebook.illness_return_days": 3 } })).toBe(4);
  });

  it("ignores non-finite overrides", () => {
    expect(thresholdValue("notebook.excused_days_checkin", { overrides: { "notebook.excused_days_checkin": Number.NaN } })).toBe(7);
  });
});

describe("thresholdValue bounds", () => {
  it("clamps tightening overrides to the key's sane bounds", () => {
    const s = (v: number) => ({ level: "intermediate" as const, overrides: { "notebook.pain_stop_severity": v }, calibration: {} });
    expect(thresholdValue("notebook.pain_stop_severity", s(0))).toBe(1);
    expect(thresholdValue("notebook.pain_stop_severity", s(2))).toBe(2);
    expect(thresholdValue("notebook.pain_stop_severity", s(9))).toBe(4);
  });
  it("bounds the illness return fraction and days", () => {
    const f = (v: number) => ({ level: "intermediate" as const, overrides: { "notebook.illness_return_cap_fraction": v }, calibration: {} });
    expect(thresholdValue("notebook.illness_return_cap_fraction", f(0))).toBeGreaterThanOrEqual(0.2);
    const d = (v: number) => ({ level: "intermediate" as const, overrides: { "notebook.illness_return_days": v }, calibration: {} });
    expect(thresholdValue("notebook.illness_return_days", d(99))).toBeLessThanOrEqual(14);
  });
});

describe("redflag thresholds", () => {
  const cases = [
    ["redflag.rhr_soft_delta_bpm", 5, 3, 12],
    ["redflag.rhr_soft_days", 2, 1, 5],
    ["redflag.rhr_hard_delta_bpm", 10, 8, 15],
    ["redflag.rhr_hard_days", 3, 2, 6],
    ["redflag.hrv_soft_sd", 1.5, 1, 2.5],
    ["redflag.hrv_soft_days", 5, 3, 9],
    ["redflag.soft_to_hard_days", 7, 5, 12],
  ] as const;
  for (const [key, def, tighter, looser] of cases) {
    it(`${key}: default ${def}, loosening ignored, tightening kept`, () => {
      expect(thresholdValue(key, DEFAULT_SETTINGS)).toBe(def);
      expect(thresholdValue(key, { overrides: { [key]: looser } })).toBe(def);
      expect(thresholdValue(key, { overrides: { [key]: tighter } })).toBe(tighter);
    });
  }
  it("ack keys: default 3/2/10, loosening ignored, shortening kept", () => {
    expect(thresholdValue("redflag.ack_days", DEFAULT_SETTINGS)).toBe(3);
    expect(thresholdValue("redflag.ack_days", { overrides: { "redflag.ack_days": 5 } })).toBe(3);
    expect(thresholdValue("redflag.ack_days", { overrides: { "redflag.ack_days": 1 } })).toBe(1);
    expect(thresholdValue("redflag.ack_rhr_margin_bpm", DEFAULT_SETTINGS)).toBe(2);
    expect(thresholdValue("redflag.ack_rhr_margin_bpm", { overrides: { "redflag.ack_rhr_margin_bpm": 4 } })).toBe(2);
    expect(thresholdValue("redflag.ack_hrv_margin_pct", DEFAULT_SETTINGS)).toBe(10);
    expect(thresholdValue("redflag.ack_hrv_margin_pct", { overrides: { "redflag.ack_hrv_margin_pct": 15 } })).toBe(10);
    expect(thresholdValue("redflag.ack_hrv_margin_pct", { overrides: { "redflag.ack_hrv_margin_pct": 5 } })).toBe(5);
  });
  it("clamps a tightening override into bounds", () => {
    expect(thresholdValue("redflag.rhr_soft_delta_bpm", { overrides: { "redflag.rhr_soft_delta_bpm": 0 } })).toBe(2);
    expect(thresholdValue("redflag.hrv_soft_sd", { overrides: { "redflag.hrv_soft_sd": 0.1 } })).toBe(0.5);
  });
});

describe("review thresholds", () => {
  it("resolves review keys to their defaults", () => {
    expect(thresholdValue("review.hrv_baseline_days")).toBe(60);
    expect(thresholdValue("review.finalize_after_days")).toBe(14);
    expect(thresholdValue("review.min_usable_flags")).toBe(3);
  });
});
