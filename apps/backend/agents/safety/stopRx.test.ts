import { describe, it, expect } from "vitest";
import { planStopReplacement, STOP_REASON } from "./stopRx.js";
import { planDailyWrite, type ExistingRx } from "../prescriptions/decide.js";
import { constraintsFromReadiness, violations } from "../prescriptions/constraints.js";
import { safeFallbackPrescription } from "../prescriptions/fallback.js";

const row = (o: Partial<ExistingRx> = {}): ExistingRx => ({ committedAt: null, athleteConfirmedAt: null, providerEventId: null, sport: "bike", durationMin: 60, intensity: "hard", ...o });

describe("planStopReplacement", () => {
  it("replaces any non-rest session today with rest, pushed or not", () => {
    for (const r of [row(), row({ intensity: "easy" }), row({ committedAt: "2026-12-02T06:00:00Z", providerEventId: "e1" })]) {
      const c = planStopReplacement(r, "2026-12-02T12:00:00Z")!;
      expect(c).toMatchObject({ sport: "rest", intensity: "rest", durationMin: 0, structure: "" });
      expect(c.decisionTrace).toMatchObject({ source: "safety_stop", intent: "safety", adaptedReason: STOP_REASON, redFlag: "hard" });
    }
    expect(planStopReplacement(row({ committedAt: "x", providerEventId: "e1" }), "t")!.decisionTrace).toMatchObject({ lock: "pushed" });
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
