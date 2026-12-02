import { describe, it, expect } from "vitest";
import { hrvStatus, sleepStatus, type DayValue } from "./wellnessWeek.js";
import { addDays } from "../../utils/dates.js";

const WS = "2026-11-02";
const WE = "2026-11-08";
const hth = { baselineDays: 60, minBaseline: 14, minWeekDays: 4, swcSd: 0.5, daysBelow: 3 };
const sth = { baselineDays: 60, minBaseline: 14, minWeekDays: 4, sd: 1 };

const range = (from: string, n: number, f: (i: number) => number | null): DayValue[] =>
  Array.from({ length: n }, (_, i) => ({ date: addDays(from, i), value: f(i) }));
const base = (n: number, f: (i: number) => number | null) => range(addDays(WS, -n), n, f);
const week = (f: (i: number) => number | null, n = 7) => range(WS, n, f);

describe("hrvStatus", () => {
  it("flags a week well below a flat baseline", () => {
    const r = hrvStatus([...base(60, () => 60), ...week(() => 40)], WS, WE, hth);
    expect(r).toEqual({ flag: true, weekN: 7, baselineN: 60 });
  });
  it("does not flag a week at baseline", () => {
    expect(hrvStatus([...base(60, () => 60), ...week(() => 60)], WS, WE, hth).flag).toBe(false);
  });
  it("is null with a short baseline", () => {
    expect(hrvStatus([...base(10, () => 60), ...week(() => 40)], WS, WE, hth).flag).toBeNull();
  });
  it("is null with too few week days", () => {
    expect(hrvStatus([...base(60, () => 60), ...week(() => 40, 3)], WS, WE, hth).flag).toBeNull();
  });
  it("ignores zero and null rows", () => {
    const pts = [...base(60, () => 60), ...week((i) => (i < 3 ? 40 : i === 3 ? 0 : null))];
    const r = hrvStatus(pts, WS, WE, hth);
    expect(r.weekN).toBe(3);
    expect(r.flag).toBeNull();
  });
  it("excludes the week from the baseline", () => {
    const r = hrvStatus([...base(14, () => 60), ...week(() => 20)], WS, WE, hth);
    expect(r.baselineN).toBe(14);
    expect(r.flag).toBe(true);
  });
});

describe("sleepStatus", () => {
  const b = base(60, (i) => (i % 2 ? 7.9 : 7.1)); // mean 7.5, sd 0.4
  it("flags a short week", () => {
    expect(sleepStatus([...b, ...week(() => 6.8)], WS, WE, sth).flag).toBe(true);
  });
  it("does not flag a near-baseline week", () => {
    expect(sleepStatus([...b, ...week(() => 7.4)], WS, WE, sth).flag).toBe(false);
  });
  it("excludes the week from the baseline", () => {
    const r = sleepStatus([...base(14, () => 7.5), ...week(() => 4)], WS, WE, sth);
    expect(r.baselineN).toBe(14);
    expect(r.flag).toBe(true);
  });
});
