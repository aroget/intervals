import { describe, it, expect } from "vitest";
import { getMetricDefinition, isBetter } from "./metricRegistry.js";
import type { Activity, AthleteProfile } from "../../types.js";

function makeActivity(overrides: Partial<Activity>): Activity {
  return {
    id: "act-1",
    athleteId: "test-athlete",
    intervalsId: null,
    activityDate: "2026-01-01",
    sport: "run",
    name: "Test run",
    durationSecs: 1800,
    distanceM: 5000,
    tss: 40,
    intensityFactor: 0.7,
    atl: null,
    ctl: null,
    avgHr: null,
    maxHr: null,
    avgPower: null,
    normalizedPower: null,
    joules: null,
    gap: null,
    decoupling: null,
    elevationM: null,
    notes: null,
    average_temp: null,
    athleteComments: null,
    rpe: null,
    sessionType: null,
    executionTag: null,
    reflectionNote: null,
    paceLoad: null,
    hrLoad: null,
    powerLoad: null,
    efficiencyFactor: null,
    ...overrides,
  };
}

const PROFILE: AthleteProfile = {
  id: "1",
  athleteId: "test-athlete",
  createdAt: null,
  name: "Test Athlete",
  goals: "Run a marathon",
  trainingPhilosophy: "linear",
  disciplines: ["run"],
  weeklyMaxHours: {},
  preferredMetrics: [],
  cycleStartDate: "2026-01-01",
  coachingNotes: null,
  preferredTheme: "system",
  ftp: 250,
  runningThresholdPace: 300,
  lthr: null,
  maxHrCycling: null,
  maxHrRunning: null,
  weightKg: null,
};

describe("isBetter", () => {
  it("treats a larger value as better for higher_is_better metrics", () => {
    expect(isBetter(260, 250, "higher_is_better")).toBe(true);
    expect(isBetter(240, 250, "higher_is_better")).toBe(false);
  });

  it("treats a smaller value as better for lower_is_better metrics", () => {
    expect(isBetter(250, 260, "lower_is_better")).toBe(true);
    expect(isBetter(270, 260, "lower_is_better")).toBe(false);
  });
});

describe("runningVolumeKm.resolveBlockValue", () => {
  it("averages weeks 1-3 and ignores week 4 (recovery week) entirely", () => {
    const def = getMetricDefinition("runningVolumeKm");
    const blockStart = "2026-01-01";
    const blockEnd = "2026-01-28";

    const activities: Activity[] = [
      // Week 1: 2026-01-01..07 — 20km
      makeActivity({ activityDate: "2026-01-03", distanceM: 20000 }),
      // Week 2: 2026-01-08..14 — 25km
      makeActivity({ activityDate: "2026-01-10", distanceM: 25000 }),
      // Week 3: 2026-01-15..21 — 30km
      makeActivity({ activityDate: "2026-01-17", distanceM: 30000 }),
      // Week 4 (recovery): 2026-01-22..28 — near-zero volume, must be ignored
      makeActivity({ activityDate: "2026-01-23", distanceM: 500 }),
    ];

    const result = def.resolveBlockValue!(PROFILE, activities, blockStart, blockEnd);
    // (20 + 25 + 30) / 3 = 25, week 4's 0.5km must not drag this down
    expect(result).toBeCloseTo(25, 6);
  });
});

describe("runningVolumeKm.resolveCurrentValue", () => {
  it("smooths across a full block's worth of weeks instead of anchoring on a single noisy week", () => {
    const def = getMetricDefinition("runningVolumeKm");
    const asOfDate = "2026-01-28"; // "this week" ends today

    const activities: Activity[] = [
      // 3 weeks ago: 2026-01-01..07 — 20km (a standout big week)
      makeActivity({ activityDate: "2026-01-03", distanceM: 20000 }),
      // 2 weeks ago: 2026-01-08..14 — 8km
      makeActivity({ activityDate: "2026-01-10", distanceM: 8000 }),
      // 1 week ago: 2026-01-15..21 — 7km
      makeActivity({ activityDate: "2026-01-17", distanceM: 7000 }),
      // this week: 2026-01-22..28 — 7km
      makeActivity({ activityDate: "2026-01-24", distanceM: 7000 }),
    ];

    const result = def.resolveCurrentValue(PROFILE, activities, asOfDate);
    // (20 + 8 + 7 + 7) / 4 = 10.5 — not the single most-recent week's 7km,
    // which would make a modest target look far more aggressive than it is.
    expect(result).toBeCloseTo(10.5, 6);
  });
});

describe("runningThresholdPace.plausibleRange", () => {
  it("rejects a decimal-minutes value like 4.15 (should be 255 total seconds/km)", () => {
    const def = getMetricDefinition("runningThresholdPace");
    const [min, max] = def.plausibleRange;
    expect(4.15 < min || 4.15 > max).toBe(true);
    expect(255 >= min && 255 <= max).toBe(true);
  });
});
