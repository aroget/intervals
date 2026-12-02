import { describe, it, expect } from "vitest";
import { reviewFromRow } from "./reviewFromRow.js";

const funnel = {
  prescribed: 5, excused: 0, pending: 0, committed: 3, commitRate: 0.6, doneCommitted: 3, missedCommitted: 0,
  doneGivenCommit: 1, doneUncommitted: 1, keyPrescribed: 2, keyDone: 2,
};
const st = { flag: false, weekN: 7, baselineN: 28 };
const row = (over: Record<string, unknown> = {}) => ({
  week_start: "2026-11-23", week_end: "2026-11-29", week_number: 3, tier: "ok", cause: "none",
  flags: { hrv_suppressed: false, sleep_debt: false, load_stress: null, subjective_strain: false, easier_than_prescribed: null },
  metrics: { funnel, weekTss: 300, suggestedTss: 320, loadRatio: null, shortfallsEvaluated: 0, hrv: st, sleep: st },
  stressors: [], finalized_at: "2026-11-30T05:00:00Z", ...over,
});

describe("reviewFromRow", () => {
  it("maps a valid row", () => {
    const r = reviewFromRow(row())!;
    expect(r).toMatchObject({ weekStart: "2026-11-23", weekEnd: "2026-11-29", weekNumber: 3, tier: "ok", cause: "none", finalized: true });
    expect(r.funnel.committed).toBe(3);
    expect(r.sentences[0]).toContain("Of 3 sessions you pushed, 3 were done");
  });
  it("preserves null flags and reports them as missing data", () => {
    const r = reviewFromRow(row())!;
    expect(r.flags.load_stress).toBeNull();
    expect(r.sentences.join(" ")).toContain("Not enough data for: load, easier-than-prescribed");
  });
  it("handles the insufficient tier and unfinalized rows", () => {
    const r = reviewFromRow(row({ tier: "insufficient", finalized_at: null }))!;
    expect(r.tier).toBe("insufficient");
    expect(r.finalized).toBe(false);
    expect(r.sentences).toContain("Insufficient data to judge recovery this week.");
  });
  it.each([
    ["null", null],
    ["empty object", {}],
    ["bad tier", row({ tier: "great" })],
    ["flags missing", row({ flags: {} })],
    ["metrics missing funnel", row({ metrics: {} })],
    ["stressors not an array", row({ stressors: "x" })],
  ])("returns null for malformed input: %s", (_n, input) => {
    expect(reviewFromRow(input)).toBeNull();
  });
  it("strips any stressor text, keeping only id/kind/subtype", () => {
    const r = reviewFromRow(row({ tier: "strained", cause: "external", stressors: [{ id: "abcd1234", kind: "health", subtype: "illness", summary: "SECRET NOTE", text: "SECRET" }] }))!;
    expect(r.stressors).toEqual([{ id: "abcd1234", kind: "health", subtype: "illness" }]);
    expect(JSON.stringify(r)).not.toContain("SECRET");
    expect(r.sentences.join(" ")).toContain("health/illness");
  });
});
