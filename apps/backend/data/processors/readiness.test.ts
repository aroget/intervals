import { describe, it, expect } from "vitest";
import { buildComputedMetrics } from "./readiness.js";
import type { WellnessLog, Activity } from "../../types.js";

function dateNDaysAgo(today: string, n: number): string {
  const d = new Date(today + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

function makeLog(
  today: string,
  daysAgo: number,
  overrides: Partial<WellnessLog>,
): WellnessLog {
  return {
    id: `log-${daysAgo}`,
    athleteId: "test-athlete",
    logDate: dateNDaysAgo(today, daysAgo),
    hrv: 60,
    hrvScore: 7,
    rhr: 50,
    sleepScore: 75,
    sleepHours: 7.5,
    sleepQuality: "good",
    ...overrides,
  };
}

function makeActivity(
  today: string,
  daysAgo: number,
  overrides: Partial<Activity>,
): Activity {
  return {
    id: `act-${daysAgo}`,
    athleteId: "test-athlete",
    intervalsId: null,
    activityDate: dateNDaysAgo(today, daysAgo),
    sport: "run",
    name: "Test run",
    durationSecs: 3000,
    distanceM: 8000,
    tss: 50,
    intensityFactor: 0.75,
    atl: null,
    ctl: null,
    avgHr: 145,
    maxHr: 165,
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

const TODAY = "2026-07-24";
const CYCLE_START = "2026-07-24"; // = today, so day 1 of a fresh block

describe("buildComputedMetrics", () => {
  it("scores a well-recovered athlete higher than a fatigued one", () => {
    const goodLogs: WellnessLog[] = Array.from({ length: 14 }, (_, i) =>
      makeLog(TODAY, 13 - i, {
        hrvScore: 9,
        sleepScore: 88,
        rhr: 45,
      }),
    );
    const restedActivities: Activity[] = Array.from({ length: 10 }, (_, i) =>
      makeActivity(TODAY, 4 + i * 4, { tss: 40 }),
    );

    const badLogs: WellnessLog[] = Array.from({ length: 14 }, (_, i) =>
      makeLog(TODAY, 13 - i, {
        hrvScore: 2,
        sleepScore: 35,
        rhr: 62, // well above the resting baseline used elsewhere
      }),
    );
    const overloadedActivities: Activity[] = Array.from(
      { length: 20 },
      (_, i) => makeActivity(TODAY, i, { tss: 110 }),
    );

    const good = buildComputedMetrics({
      logs: goodLogs,
      activities: restedActivities,
      cycleStartDate: CYCLE_START,
      weeklyMaxHours: {},
      today: TODAY,
    });

    const bad = buildComputedMetrics({
      logs: badLogs,
      activities: overloadedActivities,
      cycleStartDate: CYCLE_START,
      weeklyMaxHours: {},
      today: TODAY,
    });

    expect(good.readinessScore).toBeGreaterThan(bad.readinessScore);
    expect(good.readinessScore).toBeGreaterThanOrEqual(0);
    expect(good.readinessScore).toBeLessThanOrEqual(100);
    expect(bad.readinessScore).toBeGreaterThanOrEqual(0);
    expect(bad.readinessScore).toBeLessThanOrEqual(100);
  });

  it("computes cycle position deterministically from cycleStartDate", () => {
    const logs = [makeLog(TODAY, 0, {})];
    const metrics = buildComputedMetrics({
      logs,
      activities: [],
      cycleStartDate: TODAY, // today is day 1 of the cycle
      weeklyMaxHours: {},
      today: TODAY,
    });

    expect(metrics.cycleWeekNumber).toBe(1);
    expect(metrics.cycleWeekType).toBe("base");

    const weekFourStart = dateNDaysAgo(TODAY, -21); // 21 days after cycle start = day 22, week 4
    const metricsWeek4 = buildComputedMetrics({
      logs,
      activities: [],
      cycleStartDate: TODAY,
      weeklyMaxHours: {},
      today: weekFourStart,
    });
    expect(metricsWeek4.cycleWeekNumber).toBe(4);
    expect(metricsWeek4.cycleWeekType).toBe("recovery");
  });

  it("falls back to 1 max hour when today's weekday has no configured max", () => {
    const logs = [makeLog(TODAY, 0, {})];
    const metrics = buildComputedMetrics({
      logs,
      activities: [],
      cycleStartDate: CYCLE_START,
      weeklyMaxHours: {},
      today: TODAY,
    });
    expect(metrics.todayMaxHours).toBe(1);
  });
});

describe("buildComputedMetrics — weekTypeOverride", () => {
  const today = "2026-11-10";
  const logs = Array.from({ length: 14 }, (_, i) => makeLog(today, 13 - i, {}));
  const common = { logs, activities: [] as Activity[], cycleStartDate: "2026-05-04", weeklyMaxHours: {}, today };

  it("uses the cycle's week type by default", () => {
    const base = buildComputedMetrics(common);
    expect(base.cycleWeekType).toBe("recovery");
    expect(base.cycleWeekNumber).toBe(4);
  });

  it("uses the override when given and leaves everything else alone", () => {
    const base = buildComputedMetrics(common);
    const m = buildComputedMetrics({ ...common, weekTypeOverride: "build" });
    expect(m.cycleWeekType).toBe("build");
    expect(m.cycleWeekNumber).toBe(4);
    expect({ ...m, cycleWeekType: base.cycleWeekType }).toEqual(base);
  });
});
