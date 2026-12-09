import { describe, it, expect } from "vitest";
import { explainTrace, type DecisionTrace } from "../prescriptions/trace.js";
import { planStopReplacement, sessionDoneToday, STOP_REASON } from "./stopRx.js";
import { planDailyWrite, type ExistingRx } from "../prescriptions/decide.js";
import { constraintsFromReadiness, violations } from "../prescriptions/constraints.js";
import { safeFallbackPrescription } from "../prescriptions/fallback.js";

const row = (o: Partial<ExistingRx> = {}): ExistingRx => ({ committedAt: null, athleteConfirmedAt: null, providerEventId: null, sport: "bike", durationMin: 60, intensity: "hard", ...o });

describe("sessionDoneToday", () => {
  const a = (sport: string | null, minutes: number | null) => ({ sport, minutes });
  it("needs the same sport and enough minutes", () => {
    expect(sessionDoneToday("bike", 60, [a("Ride", 20)])).toBe(false);
    expect(sessionDoneToday("bike", 60, [a("Ride", 40)])).toBe(true);
    expect(sessionDoneToday("bike", 60, [a("Ride", 25), a("Ride", 25)])).toBe(true);
    expect(sessionDoneToday("bike", 60, [a("Ride", null)])).toBe(false);
    expect(sessionDoneToday("bike", 60, [a("Run", 90)])).toBe(false);
    expect(sessionDoneToday(null, 60, [a("Ride", 90)])).toBe(false);
    expect(sessionDoneToday("bike", 60, [])).toBe(false);
  });
  it("without a prescribed duration, 20 minutes of the same sport counts", () => {
    expect(sessionDoneToday("bike", null, [a("Ride", 19)])).toBe(false);
    expect(sessionDoneToday("bike", null, [a("Ride", 20)])).toBe(true);
  });
});

describe("planStopReplacement", () => {
  it("replaces any non-rest session today with rest, pushed or not", () => {
    for (const r of [row(), row({ intensity: "easy" }), row({ committedAt: "2026-12-02T06:00:00Z", providerEventId: "e1" })]) {
      const c = planStopReplacement(r, "2026-12-02T12:00:00Z")!;
      expect(c).toMatchObject({ sport: "rest", intensity: "rest", durationMin: 0, structure: "" });
      expect(c.decisionTrace).toMatchObject({ source: "safety_stop", intent: "safety", adaptedReason: STOP_REASON, redFlag: "none" });
    }
    expect(planStopReplacement(row({ committedAt: "x", providerEventId: "e1" }), "t")!.decisionTrace).toMatchObject({ lock: "pushed" });
  });
  it("does not rewrite today when the session was already done", () => {
    expect(planStopReplacement(row(), "t", true)).toBeNull();
  });
  it("explains the trace without claiming recovery markers", () => {
    const c = planStopReplacement(row(), "2026-12-02T12:00:00Z")!;
    const text = explainTrace(c.decisionTrace as DecisionTrace).join(" ");
    expect(text).toMatch(/symptom/);
    expect(text).not.toMatch(/recovery markers/i);
  });
  it("does nothing without a row or when today is already rest", () => {
    expect(planStopReplacement(null, "t")).toBeNull();
    expect(planStopReplacement(row({ intensity: "rest" }), "t")).toBeNull();
    expect(planStopReplacement(row({ intensity: null }), "t")).toBeNull();
  });
  it("sequence: after a stop, the morning cron may regenerate the unlocked rest row, but only as easy (what the notice promises)", () => {
    const afterStop = row({ sport: "rest", durationMin: 0, intensity: "rest" });
    const stopLimits = { ...constraintsFromReadiness("high"), noIntensity: ["moderate", "hard"] as ("moderate" | "hard")[] };
    expect(planDailyWrite(afterStop, stopLimits, { force: false, isToday: true })).toMatchObject({ generate: true, intent: "system" });
    expect(violations({ sport: "bike", durationMin: 60, intensity: "moderate" }, stopLimits)).not.toEqual([]);
    expect(safeFallbackPrescription(stopLimits, "bike").intensity).toBe("easy");
  });
});
