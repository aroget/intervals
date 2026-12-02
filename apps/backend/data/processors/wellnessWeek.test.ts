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
  it("needs the week MEAN below the band too: 3 low days among 4 high ones do not flag", () => {
    const noisy = base(60, (i) => (i % 2 ? 55 : 65));
    const lowDays = (i: number) => (i < 3 ? 40 : 100);
    expect(hrvStatus([...noisy, ...week(lowDays)], WS, WE, hth).flag).toBe(false);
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
  it.each([55, 47, 60])("does not flag a week exactly at a flat %i ms baseline", (v) => {
    expect(hrvStatus([...base(60, () => v), ...week(() => v)], WS, WE, hth).flag).toBe(false);
  });
  const noisy = () => base(60, (i) => (i % 2 ? 70 : 50));
  it("daysBelow boundary: 2 low days is false, 3 is true", () => {
    const wk = (n: number) => week((i) => (i < n ? 30 : 60));
    expect(hrvStatus([...noisy(), ...wk(2)], WS, WE, hth).flag).toBe(false);
    expect(hrvStatus([...noisy(), ...wk(3)], WS, WE, hth).flag).toBe(true);
  });
  it("baseline lower edge is inclusive, one day earlier is excluded", () => {
    const edge = addDays(WS, -60);
    const inc = hrvStatus([{ date: edge, value: 60 }, ...week(() => 60)], WS, WE, hth);
    const exc = hrvStatus([{ date: addDays(edge, -1), value: 60 }, ...week(() => 60)], WS, WE, hth);
    expect(inc.baselineN).toBe(1);
    expect(exc.baselineN).toBe(0);
  });
  it("ignores points after weekEnd", () => {
    const r = hrvStatus([...base(60, () => 60), ...week(() => 60), { date: addDays(WE, 1), value: 10 }], WS, WE, hth);
    expect(r.weekN).toBe(7);
  });
  it("ignores null and 0 values inside the baseline", () => {
    const pts = [...base(60, (i) => (i % 3 === 0 ? null : i % 3 === 1 ? 0 : 60)), ...week(() => 60)];
    expect(hrvStatus(pts, WS, WE, hth).baselineN).toBe(20);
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
  it("does not flag a week exactly at a flat 7.5 h baseline", () => {
    expect(sleepStatus([...base(60, () => 7.5), ...week(() => 7.5)], WS, WE, sth).flag).toBe(false);
  });
  it("baseline edge inclusive/exclusive, ignores post-week and null/0", () => {
    const edge = addDays(WS, -60);
    expect(sleepStatus([{ date: edge, value: 7 }, ...week(() => 7)], WS, WE, sth).baselineN).toBe(1);
    expect(sleepStatus([{ date: addDays(edge, -1), value: 7 }, ...week(() => 7)], WS, WE, sth).baselineN).toBe(0);
    expect(sleepStatus([...week(() => 7), { date: addDays(WE, 1), value: 1 }], WS, WE, sth).weekN).toBe(7);
    const pts = [...base(30, (i) => (i % 3 === 0 ? null : 7)), ...week(() => 7)];
    expect(sleepStatus(pts, WS, WE, sth).baselineN).toBe(20); // null ignored
    const withZero = [...base(30, (i) => (i % 3 === 0 ? 0 : 7)), ...week(() => 7)];
    expect(sleepStatus(withZero, WS, WE, sth).baselineN).toBe(20); // 0 h is a missing sync, like HRV 0
  });
});
