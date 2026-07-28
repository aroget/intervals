import { describe, it, expect } from "vitest";
import { evaluateLoadGate } from "./loadGate.js";
import type { WeeklyComplianceReport } from "./weeklyCompliance.js";

function makeWeek(
  complianceRate: number,
  overrides: Partial<WeeklyComplianceReport> = {},
): WeeklyComplianceReport {
  return {
    weekStartDate: "2026-01-01",
    weekEndDate: "2026-01-07",
    weekNumber: 1,
    weekType: "base",
    workoutsCompleted: 5,
    workoutsPrescribed: 5,
    complianceRate,
    targetTss: 300,
    actualTss: 300,
    tssComplianceRate: 100,
    missedDates: [],
    completedDates: [],
    avgRpe: null,
    notes: "",
    ...overrides,
  };
}

const GOOD_PARAMS = {
  blockComplianceSoFar: [makeWeek(90), makeWeek(85)],
  hrvTrend: "stable" as const,
  recoveryFlags: [] as string[],
  isRecoveryWeek: false,
};

describe("evaluateLoadGate", () => {
  it("passes only when all 4 conditions hold", () => {
    const result = evaluateLoadGate(GOOD_PARAMS);
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("fails on low compliance alone", () => {
    const result = evaluateLoadGate({
      ...GOOD_PARAMS,
      blockComplianceSoFar: [makeWeek(50), makeWeek(60)],
    });
    expect(result.passed).toBe(false);
    expect(result.reasons.length).toBe(1);
  });

  it("fails on declining HRV alone", () => {
    const result = evaluateLoadGate({ ...GOOD_PARAMS, hrvTrend: "declining" });
    expect(result.passed).toBe(false);
    expect(result.reasons.length).toBe(1);
  });

  it("fails on any recovery flags alone", () => {
    const result = evaluateLoadGate({
      ...GOOD_PARAMS,
      recoveryFlags: ["HRV declining 3 days"],
    });
    expect(result.passed).toBe(false);
    expect(result.reasons.length).toBe(1);
  });

  it("fails during the recovery week alone", () => {
    const result = evaluateLoadGate({ ...GOOD_PARAMS, isRecoveryWeek: true });
    expect(result.passed).toBe(false);
    expect(result.reasons.length).toBe(1);
  });

  it("never blends — excellent compliance cannot offset a failing condition elsewhere", () => {
    const result = evaluateLoadGate({
      blockComplianceSoFar: [makeWeek(100), makeWeek(100)],
      hrvTrend: "declining",
      recoveryFlags: [],
      isRecoveryWeek: false,
    });
    expect(result.passed).toBe(false);
  });

  it("fails on multiple simultaneous conditions and reports all of them", () => {
    const result = evaluateLoadGate({
      blockComplianceSoFar: [makeWeek(40)],
      hrvTrend: "declining",
      recoveryFlags: ["poor sleep trend"],
      isRecoveryWeek: true,
    });
    expect(result.passed).toBe(false);
    expect(result.reasons.length).toBe(4);
  });
});
