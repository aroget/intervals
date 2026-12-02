import { describe, it, expect } from "vitest";
import { weeksToReview, type ExistingReview } from "./weeksToReview.js";
import { addDays } from "../../utils/dates.js";

const th = { lookbackWeeks: 4, finalizeAfterDays: 14 };
const CS = "2026-11-02"; // Monday
const ex = (weekStart: string, o: Partial<ExistingReview> = {}): ExistingReview => ({
  weekStart, cycleStartDate: CS, finalizedAt: null, supersededAt: null, ...o,
});

describe("weeksToReview", () => {
  it("first run -> 4 finished weeks, newest first", () => {
    const r = weeksToReview(CS, "2026-12-02", [], th); // current week starts 2026-11-30 (week 5 -> block 2 week 1)
    expect(r.compute.map((w) => w.weekStart)).toEqual(["2026-11-23", "2026-11-16", "2026-11-09", "2026-11-02"]);
    expect(r.compute[0].weekEnd).toBe("2026-11-29");
    expect(r.compute[0].weekNumber).toBe(4);
    expect(r.supersede).toEqual([]);
  });
  it("today inside week 1 of a block -> last finished week is week 4", () => {
    const r = weeksToReview(CS, "2026-11-30", [], th);
    expect(r.compute[0].weekNumber).toBe(4);
  });
  it("unfinalized existing rows are recomputed", () => {
    const rows = ["2026-11-23", "2026-11-16", "2026-11-09", "2026-11-02"].map((w) => ex(w));
    expect(weeksToReview(CS, "2026-12-02", rows, th).compute).toHaveLength(4);
  });
  it("finalized row with current cycle start is skipped", () => {
    const r = weeksToReview(CS, "2026-12-02", [ex("2026-11-02", { finalizedAt: "2026-11-30T00:00:00Z" })], th);
    expect(r.compute.map((w) => w.weekStart)).not.toContain("2026-11-02");
    expect(r.compute).toHaveLength(3);
  });
  it("finalize is false at weekEnd+14, true at +15", () => {
    const wk = (today: string) => weeksToReview(CS, today, [], { lookbackWeeks: 1, finalizeAfterDays: 14 }).compute[0];
    // week ending 2026-11-29
    const a = weeksToReview(CS, "2026-12-13", [], th).compute.find((w) => w.weekEnd === "2026-11-29")!;
    expect(a.finalize).toBe(false);
    const b = weeksToReview(CS, "2026-12-14", [], th).compute.find((w) => w.weekEnd === "2026-11-29")!;
    expect(b.finalize).toBe(true);
    expect(wk("2026-12-02").finalize).toBe(false);
  });
  it("long outage with no rows returns all missing weeks", () => {
    const r = weeksToReview(CS, "2027-01-20", [], th);
    expect(r.compute).toHaveLength(4);
    expect(r.compute[0].weekStart).toBe("2027-01-11");
  });
  it("changed cycle start supersedes old unfinalized rows", () => {
    const old = "2026-10-05"; // different weekday alignment (Mon -> use Tue start below)
    const newCs = "2026-11-03"; // Tuesday
    const rows = [ex("2026-11-02", { cycleStartDate: old }), ex("2026-11-09", { cycleStartDate: old, finalizedAt: "x" }),
      ex("2026-11-16", { cycleStartDate: old, supersededAt: "y" })];
    const r = weeksToReview(newCs, "2026-12-02", rows, th);
    expect(r.supersede).toEqual(["2026-11-02"]);
    expect(r.compute.every((w) => new Date(w.weekStart + "T00:00:00Z").getUTCDay() === 2)).toBe(true);
  });
  it("shift by multiple of 7: colliding week is computed not superseded; finalized old row not skipped", () => {
    const oldCs = "2026-10-05";
    const rows = [
      ex("2026-11-23", { cycleStartDate: oldCs }),
      ex("2026-11-16", { cycleStartDate: oldCs, finalizedAt: "x" }),
      ex("2026-11-09", { cycleStartDate: oldCs }),
    ];
    const r = weeksToReview(addDays(oldCs, 28), "2026-12-02", rows, th);
    const starts = r.compute.map((w) => w.weekStart);
    expect(starts).toContain("2026-11-16");
    expect(starts).toContain("2026-11-23");
    expect(r.supersede).toEqual([]);
  });
  it("shift by 7: weekNumber comes from the NEW cycle start", () => {
    const oldCs = "2026-10-26"; // old alignment: 2026-11-16 is week 4
    const newCs = addDays(oldCs, 7); // new alignment: 2026-11-16 is week 3
    const rows = [ex("2026-11-16", { cycleStartDate: oldCs })];
    const r = weeksToReview(newCs, "2026-12-02", rows, th);
    const w = r.compute.find((x) => x.weekStart === "2026-11-16")!;
    expect(w.weekNumber).toBe(3);
    expect(r.supersede).toEqual([]);
  });
  it("lookback weeks before the cycle start are still computed, numbered by cycleWeekBounds (current behaviour)", () => {
    // today is in week 2 of the first block; 3 of the 4 lookback weeks precede CS.
    const r = weeksToReview(CS, "2026-11-10", [], th);
    expect(r.compute.map((w) => w.weekStart)).toEqual(["2026-11-02", "2026-10-26", "2026-10-19", "2026-10-12"]);
    expect(r.compute.map((w) => w.weekNumber)).toEqual([1, 4, 3, 2]) // pre-cycle weeks wrap around modulo 4;
  });
});
