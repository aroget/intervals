import { describe, it, expect } from "vitest";
import { countEasyRpe, priorWeekTss, shortfallEvaluable, shortfallVerdict, sumTss } from "./reviewLogic.js";

describe("sumTss", () => {
  it("sums inside the range, ignores nulls, null when none", () => {
    const rows = [{ date: "2026-01-05", tss: 50 }, { date: "2026-01-06", tss: null }, { date: "2026-01-11", tss: 30 }, { date: "2026-01-12", tss: 99 }];
    expect(sumTss(rows, "2026-01-05", "2026-01-11")).toBe(80);
    expect(sumTss(rows, "2026-01-06", "2026-01-06")).toBeNull();
    expect(sumTss([], "2026-01-05", "2026-01-11")).toBeNull();
  });
  it("a zero TSS is a value, not missing", () => {
    expect(sumTss([{ date: "2026-01-05", tss: 0 }], "2026-01-05", "2026-01-05")).toBe(0);
  });
});

describe("priorWeekTss", () => {
  // current week starts 2026-02-02; previous weeks start 01-26, 01-19, 01-12, 01-05, 12-29, 12-22
  const rows = ["2026-01-26", "2026-01-19", "2026-01-12", "2026-01-05", "2025-12-29", "2025-12-22"].map((d, i) => ({ date: d, tss: 100 * (i + 1) }));
  const never = () => false;
  it("takes the 3 most recent weeks, newest first", () => {
    expect(priorWeekTss("2026-02-02", rows, () => 1, never)).toEqual([100, 200, 300]);
  });
  it("skips recovery weeks (weekNumber 4) and pulls an older one", () => {
    expect(priorWeekTss("2026-02-02", rows, (ws) => (ws === "2026-01-19" ? 4 : 1), never)).toEqual([100, 300, 400]);
  });
  it("drops null/zero TSS weeks and illness weeks", () => {
    const r = rows.filter((x) => x.date !== "2026-01-26").concat([{ date: "2026-01-27", tss: 0 }]);
    expect(priorWeekTss("2026-02-02", r, () => 1, (from) => from === "2026-01-12")).toEqual([200, 400, 500]);
  });
  it("returns fewer when history is short", () => {
    expect(priorWeekTss("2026-02-02", [{ date: "2026-01-27", tss: 10 }], () => 1, never)).toEqual([10]);
    expect(priorWeekTss("2026-02-02", [], () => 1, never)).toEqual([]);
  });
});

describe("shortfall helpers", () => {
  const main = (m: number, pct = 100) => ({ intensityPct: pct, durationMin: m });
  it("evaluable only with hard structure and no short work rep", () => {
    expect(shortfallEvaluable([main(10), main(10)], 120)).toBe(true);
    expect(shortfallEvaluable([main(10), main(1)], 120)).toBe(false);
    expect(shortfallEvaluable([main(2)], 120)).toBe(true);
    expect(shortfallEvaluable([main(30, 60)], 120)).toBe(false);
    expect(shortfallEvaluable([], 120)).toBe(false);
  });
  it("short recovery reps (<90%) do not block evaluation", () => {
    expect(shortfallEvaluable([main(10), main(1, 50), main(10)], 120)).toBe(true);
  });
  it("verdict", () => {
    expect(shortfallVerdict(7, 10, 0.8)).toBe(true);
    expect(shortfallVerdict(8, 10, 0.8)).toBe(false);
    expect(shortfallVerdict(0, 10, 0.8)).toBe(true);
    expect(shortfallVerdict(null, 10, 0.8)).toBeNull();
    expect(shortfallVerdict(5, 0, 0.8)).toBeNull();
  });
});

describe("countEasyRpe", () => {
  it("counts only rated easy sessions, falls back to session_rpe", () => {
    const s = [
      { intensity: "easy", rpe: 8, sessionRpe: null },
      { intensity: "easy", rpe: null, sessionRpe: 7 },
      { intensity: "easy", rpe: 3, sessionRpe: 9 },
      { intensity: "easy", rpe: null, sessionRpe: null },
      { intensity: "hard", rpe: 9, sessionRpe: null },
    ];
    expect(countEasyRpe(s, 7)).toEqual({ easyRatedSessions: 3, easyHighCount: 2 });
    expect(countEasyRpe([], 7)).toEqual({ easyRatedSessions: 0, easyHighCount: 0 });
  });
});

import { mergeIncomplete, shortfallCandidates, weekLine } from "./reviewLogic.js";

describe("mergeIncomplete", () => {
  it("dedupes and sorts; empty stays empty", () => {
    expect(mergeIncomplete(["notebook"], [], ["activities", "notebook"])).toEqual(["activities", "notebook"]);
    expect(mergeIncomplete([], [])).toEqual([]);
  });
});

describe("shortfallCandidates", () => {
  const base = { date: "2026-01-05", state: "done_paired", sport: "Ride", activityId: "a1", committed: true, key: true };
  const bike = (s: string) => /ride/i.test(s);
  it("uses each record's own committed (an uncommitted run on the same day does not lend or steal it)", () => {
    const run = { ...base, sport: "Run", committed: false, activityId: "a0" };
    expect(shortfallCandidates([run, base], new Set(), bike)).toEqual([base]);
    expect(shortfallCandidates([{ ...base, committed: false }, { ...run, committed: true, key: true }], new Set(), bike)).toEqual([]);
  });
  it("filters state, key, FTP-test day and missing activity", () => {
    expect(shortfallCandidates([{ ...base, state: "missed" }, { ...base, key: false }, { ...base, activityId: null }], new Set(), bike)).toEqual([]);
    expect(shortfallCandidates([base], new Set(["2026-01-05"]), bike)).toEqual([]);
  });
});

describe("weekLine", () => {
  it("prints incomplete weeks with their parts", () => {
    expect(weekLine("2026-01-05", 2, { incomplete: ["notebook", "wellness"] })).toBe("2026-01-05  2  incomplete (notebook, wellness)");
  });
  it("prints a normal line", () => {
    expect(weekLine("2026-01-05", 2, { tier: "ok", cause: "none", flags: "F F -", commit: " 80%", doneGivenCommit: " 90%" })).toContain("ok");
  });
});
