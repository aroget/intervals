import { describe, it, expect } from "vitest";
import { evaluateGoalHealth, type MilestoneRow } from "./goalHealth.js";
import { computeCurrentBlockBounds } from "./cycleTracker.js";
import type { Activity, AthleteProfile } from "../../types.js";
import type { Checkpoint } from "./goalCheckpoints.js";

const CYCLE_START = "2026-01-01";
const TODAY = "2026-01-15"; // week 3 (peak), not the recovery week

function makeProfile(overrides: Partial<AthleteProfile>): AthleteProfile {
  return {
    id: "1",
    athleteId: "test-athlete",
    createdAt: null,
    name: "Test Athlete",
    goals: "Run a marathon",
    trainingPhilosophy: "linear",
    disciplines: ["run"],
    weeklyMaxHours: {},
    preferredMetrics: [],
    cycleStartDate: CYCLE_START,
    coachingNotes: null,
    preferredTheme: "system",
    ftp: null,
    runningThresholdPace: null,
    lthr: null,
    maxHrCycling: null,
    maxHrRunning: null,
    weightKg: null,
    ...overrides,
  };
}

function makeCheckpoint(overrides: Partial<Checkpoint>): Checkpoint {
  const { blockNumber } = computeCurrentBlockBounds(CYCLE_START, TODAY);
  return {
    blockNumber,
    cycleStartDate: CYCLE_START,
    expectedValue: 0,
    actualValue: null,
    checkedAt: null,
    signal: null,
    ...overrides,
  };
}

function makeMilestone(overrides: Partial<MilestoneRow>): MilestoneRow {
  return {
    id: "milestone-1",
    athleteId: "test-athlete",
    metricKey: "ftp",
    description: "Test milestone",
    sourceGoalText: "Run a marathon",
    baselineValue: 200,
    baselineDate: CYCLE_START,
    targetValue: 250,
    targetDate: "2026-06-01",
    status: "active",
    checkpoints: [],
    ...overrides,
  };
}

const NO_ACTIVITIES: Activity[] = [];

describe("evaluateGoalHealth", () => {
  it("regression: a runningThresholdPace milestone with actualValue < expectedValue classifies as ahead, not behind", () => {
    const profile = makeProfile({ runningThresholdPace: 250 }); // current pace, lower is better
    const milestone = makeMilestone({
      id: "pace-1",
      metricKey: "runningThresholdPace",
      baselineValue: 300,
      targetValue: 240,
      checkpoints: [makeCheckpoint({ expectedValue: 270 })], // expected pace at this point is worse (slower) than current
    });

    const { progress, issues } = evaluateGoalHealth(
      profile,
      [milestone],
      NO_ACTIVITIES,
      TODAY,
    );

    expect(issues.find((i) => i.milestoneId === "pace-1")).toBeUndefined();
    const p = progress.find((p) => p.milestoneId === "pace-1");
    expect(p?.status).toBe("ahead");
  });

  it("detects achieved in both directions via isBetter", () => {
    const higherProfile = makeProfile({ ftp: 260 });
    const higherMilestone = makeMilestone({
      id: "ftp-achieved",
      metricKey: "ftp",
      targetValue: 250,
    });
    const { issues: higherIssues } = evaluateGoalHealth(
      higherProfile,
      [higherMilestone],
      NO_ACTIVITIES,
      TODAY,
    );
    expect(
      higherIssues.some(
        (i) => i.milestoneId === "ftp-achieved" && i.type === "achieved",
      ),
    ).toBe(true);

    const lowerProfile = makeProfile({ runningThresholdPace: 230 });
    const lowerMilestone = makeMilestone({
      id: "pace-achieved",
      metricKey: "runningThresholdPace",
      targetValue: 240,
    });
    const { issues: lowerIssues } = evaluateGoalHealth(
      lowerProfile,
      [lowerMilestone],
      NO_ACTIVITIES,
      TODAY,
    );
    expect(
      lowerIssues.some(
        (i) => i.milestoneId === "pace-achieved" && i.type === "achieved",
      ),
    ).toBe(true);
  });

  it("detects missed once the target date has passed without achieving the target", () => {
    const profile = makeProfile({ ftp: 220 });
    const milestone = makeMilestone({
      id: "ftp-missed",
      metricKey: "ftp",
      targetValue: 300,
      targetDate: "2026-01-10", // before TODAY
    });

    const { issues } = evaluateGoalHealth(profile, [milestone], NO_ACTIVITIES, TODAY);
    expect(
      issues.some((i) => i.milestoneId === "ftp-missed" && i.type === "missed"),
    ).toBe(true);
  });

  it("surfaces issues for multiple simultaneously-broken milestones in one call (whack-a-mole regression)", () => {
    const profile = makeProfile({ ftp: 220, runningThresholdPace: 320 });
    const missedMilestone = makeMilestone({
      id: "missed-1",
      metricKey: "ftp",
      targetValue: 300,
      targetDate: "2026-01-10",
    });
    const goalChangedMilestone = makeMilestone({
      id: "changed-1",
      metricKey: "runningThresholdPace",
      targetValue: 250,
      targetDate: "2026-06-01",
      sourceGoalText: "Different goal text entirely",
      checkpoints: [makeCheckpoint({ expectedValue: 320 })],
    });

    const { issues } = evaluateGoalHealth(
      profile,
      [missedMilestone, goalChangedMilestone],
      NO_ACTIVITIES,
      TODAY,
    );

    expect(issues.some((i) => i.milestoneId === "missed-1")).toBe(true);
    expect(issues.some((i) => i.milestoneId === "changed-1")).toBe(true);
    expect(issues.length).toBeGreaterThanOrEqual(2);
  });
});
