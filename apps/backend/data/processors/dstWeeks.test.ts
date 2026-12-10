import { describe, it, expect } from "vitest";
import { calculateBlockCompliance } from "./weeklyCompliance.js";
import { calculateWeeklyDecoupling } from "./decouplingTrend.js";

// Week math must be calendar-exact across DST changes in any process timezone.
describe("block weeks across DST changes", () => {
  const cases: Array<[string, string[]]> = [
    ["2026-03-23", ["2026-03-23", "2026-03-30", "2026-04-06", "2026-04-13"]], // EU change 03-29
    ["2026-10-19", ["2026-10-19", "2026-10-26", "2026-11-02", "2026-11-09"]], // EU change 10-25
    ["2026-03-02", ["2026-03-02", "2026-03-09", "2026-03-16", "2026-03-23"]], // US change 03-08
    ["2026-10-26", ["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16"]], // US change 11-01
  ];
  for (const [start, weeks] of cases) {
    it(`block starting ${start}`, () => {
      const r = calculateBlockCompliance(start, [], []);
      expect(r.map((w) => w.weekStartDate)).toEqual(weeks);
      expect(r.map((w) => w.weekEndDate)).toEqual(
        weeks.map((w) => {
          const d = new Date(`${w}T00:00:00Z`);
          d.setUTCDate(d.getUTCDate() + 6);
          return d.toISOString().slice(0, 10);
        }),
      );
    });
  }
});

describe("weekly decoupling Monday grouping across DST changes", () => {
  const pt = (date: string) => ({ date, decoupling: 4, sport: "cycling", duration: 2, tss: 100, activityName: "x" });
  it("maps every day to its Monday", () => {
    const r = calculateWeeklyDecoupling([
      pt("2026-03-28"), pt("2026-03-29"), pt("2026-03-30"), // Sat, Sun (DST), Mon
      pt("2026-10-25"), pt("2026-10-26"),
      pt("2026-03-08"), pt("2026-11-01"),
    ]);
    expect(r.map((w) => [w.weekStartDate, w.sessionCount])).toEqual([
      ["2026-03-23", 2],
      ["2026-03-02", 1],
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))).concat([
      ["2026-03-30", 1],
      ["2026-10-19", 1],
      ["2026-10-26", 2],
    ] as any).sort((a: any, b: any) => a[0].localeCompare(b[0])));
  });
});
