import { describe, it, expect } from "vitest";
import { adherenceMemoKey, effectiveToday, forAdherence, ladderWorkMinutes, MIN_ADHERENCE_EFFORT_SEC, MIN_LADDER_EFFORT_SEC, interrupted, isAdherenceKeyOf, rxKey } from "./progressLogic.js";
import type { NotebookItem } from "../notebook/types.js";

const item = (o: Partial<NotebookItem>) => ({ subtype: "illness", status: "active", startsOn: null, endsOn: null, createdAt: "2027-01-01T08:00:00Z", resolvedAt: null, severity: null, trend: null, effects: [], ...o }) as NotebookItem;

describe("effectiveToday", () => {
  it("never looks past the real today", () => {
    expect(effectiveToday("2027-03-10", "2027-03-07")).toBe("2027-03-07");
  });
  it("uses the planning date when it is in the past or today", () => {
    expect(effectiveToday("2027-03-05", "2027-03-07")).toBe("2027-03-05");
    expect(effectiveToday("2027-03-07", "2027-03-07")).toBe("2027-03-07");
  });
  it("falls back to the planning date without a real today", () => {
    expect(effectiveToday("2027-03-10", null)).toBe("2027-03-10");
  });
});

describe("rxKey", () => {
  it("separates two prescriptions on one date by sport", () => {
    expect(rxKey("2027-03-01", "Ride")).not.toBe(rxKey("2027-03-01", "Run"));
  });
});

const OPTS = { windowDays: 14, painStopSeverity: 4 };

describe("interrupted", () => {
  const today = "2027-03-20";
  it("counts illness overlapping the window", () => {
    expect(interrupted([item({ startsOn: "2027-03-15", endsOn: "2027-03-16" })], today, OPTS)).toBe(true);
    expect(interrupted([item({ startsOn: "2027-02-01", endsOn: "2027-02-05" })], today, OPTS)).toBe(false);
  });
  it("counts an open illness", () => {
    expect(interrupted([item({ startsOn: "2027-03-18" })], today, OPTS)).toBe(true);
  });
  it("counts pain that started within the window", () => {
    expect(interrupted([item({ subtype: "pain", severity: 5, startsOn: "2027-03-12" })], today, OPTS)).toBe(true);
    expect(interrupted([item({ subtype: "pain", severity: 5, startsOn: null, createdAt: "2027-03-19T10:00:00Z" })], today, OPTS)).toBe(true);
  });
  it("does not count a chronic active pain item with no end date", () => {
    expect(interrupted([item({ subtype: "pain", severity: 5, startsOn: "2027-01-10" })], today, OPTS)).toBe(false);
    expect(interrupted([item({ subtype: "pain", severity: 5, startsOn: null, createdAt: "2027-01-10T10:00:00Z" })], today, OPTS)).toBe(false);
  });
  it("ignores other subtypes", () => {
    expect(interrupted([item({ subtype: null, startsOn: "2027-03-18" })], today, OPTS)).toBe(false);
  });
});

describe("adherence memo keys", () => {
  it("are per athlete and recognisable for invalidation", () => {
    const k = adherenceMemoKey("ath-1", "2026-12-02", "2026-09-03");
    expect(isAdherenceKeyOf(k, "ath-1")).toBe(true);
    expect(isAdherenceKeyOf(k, "ath-12")).toBe(false);
    expect(isAdherenceKeyOf(`ftp|ath-1|2026-12-02`, "ath-1")).toBe(false);
  });
});

describe("interrupted (pain significance)", () => {
  it("mild pain (below stop severity, no restriction, not worse) is not an interruption", () => {
    const mild = item({ subtype: "pain", severity: 2, startsOn: "2026-11-28", effects: [] });
    const o = { windowDays: 14, painStopSeverity: 4 };
    expect(interrupted([mild], "2026-12-02", o)).toBe(false);
    expect(interrupted([{ ...mild, severity: 5 }], "2026-12-02", o)).toBe(true);
    expect(interrupted([{ ...mild, trend: "worse" }], "2026-12-02", o)).toBe(true);
    expect(interrupted([{ ...mild, effects: [{ type: "no_intensity", levels: ["hard"] }] } as NotebookItem], "2026-12-02", o)).toBe(true);
  });
  it("pain with unknown severity counts as significant (stricter reading)", () => {
    expect(interrupted([item({ subtype: "pain", severity: null, startsOn: "2026-11-28" })], "2026-12-02", { windowDays: 14, painStopSeverity: 4 })).toBe(true);
  });
});

describe("B3 short reps", () => {
  it("keeps short reps for the ladder but not for adherence matching", () => {
    const e = [{ minutes: 1, watts: 400, seconds: 60 }, { minutes: 4, watts: 300, seconds: 240 }];
    expect(forAdherence(e)).toEqual([e[1]]);
  });
  it("ladder work is null (unmeasured) without efforts or FTP, and counts 1-min reps", () => {
    const phases = [{ label: "Main Set", durationMin: 1, intensityPct: 120 }];
    expect(ladderWorkMinutes(phases, [], 250)).toBeNull();
    expect(ladderWorkMinutes(phases, [{ minutes: 1, watts: 300 }], null)).toBeNull();
    expect(ladderWorkMinutes(phases, Array.from({ length: 6 }, () => ({ minutes: 1, watts: 300 })), 250)).toBe(6);
  });
  it("boundaries: 119 s excluded and 120 s kept for adherence; 20 s rep counts for the ladder", () => {
    expect(forAdherence([{ seconds: 119 }, { seconds: 120 }])).toEqual([{ seconds: 120 }]);
    const phases = [{ label: "Main Set", durationMin: 1, intensityPct: 120 }];
    expect(ladderWorkMinutes(phases, [{ minutes: 20 / 60, watts: 300 }], 250)).toBeCloseTo(1 / 3);
    expect(MIN_LADDER_EFFORT_SEC).toBe(20);
    expect(MIN_ADHERENCE_EFFORT_SEC).toBe(120);
  });
  it("powered ride with no work efforts is 0, unpowered is null", () => {
    const phases = [{ label: "Main Set", durationMin: 20, intensityPct: 105 }];
    expect(ladderWorkMinutes(phases, [], 250, true)).toBe(0);
    expect(ladderWorkMinutes(phases, [], 250, false)).toBeNull();
    expect(ladderWorkMinutes(phases, [], null, true)).toBeNull();
  });
});
