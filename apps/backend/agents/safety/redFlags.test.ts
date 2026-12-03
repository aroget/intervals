import { describe, it, expect } from "vitest";
import type { NotebookItem } from "../notebook/types.js";
import { acknowledgedFlag, evaluatePhysio, markersOn, maxTier, planRedFlagItem, redFlagFromItems, stopItem, type AckThresholds, type RedFlagThresholds, type WellnessPoint } from "./redFlags.js";

const th: RedFlagThresholds = { rhrSoftDelta: 5, rhrSoftDays: 2, rhrHardDelta: 10, rhrHardDays: 3, hrvSoftSd: 1.5, hrvSoftDays: 5, softToHardDays: 7 };
const TODAY = "2026-12-20";
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

/** 43 days of calm baseline (rhr 50, hrv alternating 70/74 => mean 72, sd 2), then overrides for the last days. */
function series(over: (daysAgo: number) => Partial<WellnessPoint> | null = () => ({})): WellnessPoint[] {
  const out: WellnessPoint[] = [];
  for (let ago = 42; ago >= 0; ago--) {
    const o = over(ago);
    if (o === null) continue; // missing day
    out.push({ date: addDays(TODAY, -ago), rhr: 50, hrv: ago % 2 === 0 ? 70 : 74, ...o });
  }
  return out;
}

describe("evaluatePhysio", () => {
  it("is none with too little history or a calm series", () => {
    expect(evaluatePhysio(series().slice(-10), TODAY, th).tier).toBe("none");
    expect(evaluatePhysio(series(), TODAY, th).tier).toBe("none");
  });
  it("soft: resting HR >= +5 bpm for 2 days; a single day is not enough", () => {
    expect(evaluatePhysio(series((a) => (a <= 1 ? { rhr: 56 } : {})), TODAY, th).tier).toBe("soft");
    expect(evaluatePhysio(series((a) => (a === 0 ? { rhr: 56 } : {})), TODAY, th).tier).toBe("none");
  });
  it("soft: HRV below baseline - 1.5 SD for 5 consecutive days, not 4", () => {
    expect(evaluatePhysio(series((a) => (a <= 4 ? { hrv: 60 } : {})), TODAY, th).tier).toBe("soft");
    expect(evaluatePhysio(series((a) => (a <= 3 ? { hrv: 60 } : {})), TODAY, th).tier).toBe("none");
  });
  it("hard: resting HR >= +10 bpm for 3 days", () => {
    const r = evaluatePhysio(series((a) => (a <= 2 ? { rhr: 61 } : {})), TODAY, th);
    expect(r.tier).toBe("hard");
    expect(r.reasons.join(" ")).toContain("resting HR");
  });
  it("hard: a soft signal that persists 7 days", () => {
    expect(evaluatePhysio(series((a) => (a <= 6 ? { rhr: 56 } : {})), TODAY, th).tier).toBe("hard");
  });
  it("a missing row for today (sync lag) anchors the run at yesterday", () => {
    expect(evaluatePhysio(series((a) => (a === 0 ? null : a <= 3 ? { rhr: 61 } : {})), TODAY, th).tier).toBe("hard");
    expect(evaluatePhysio(series((a) => (a === 0 ? null : a <= 2 ? { rhr: 56 } : {})), TODAY, th).tier).toBe("soft");
  });
  it("a missing day breaks a run", () => {
    expect(evaluatePhysio(series((a) => (a === 1 ? null : a === 0 ? { rhr: 56 } : {})), TODAY, th).tier).toBe("none");
  });
});

describe("planRedFlagItem", () => {
  const item = (tags: string[], o: Partial<NotebookItem> = {}): NotebookItem => ({
    id: "11111111-1111-4111-8111-111111111111", athleteId: "a", kind: "health", summary: "x", startsOn: null, endsOn: null, status: "active", resolvedAt: null, priority: 0,
    effects: [], tags, subtype: null, severity: null, sport: null, trend: null, evidence: null, source: "system", sourceThreadId: null, sourceMessageAt: null,
    createdAt: "2026-12-19T00:00:00Z", updatedAt: "2026-12-19T00:00:00Z", ...o,
  });
  it("adds nothing for tier none", () => expect(planRedFlagItem([], "none", TODAY, [])).toBeNull());
  it("soft: a 2-day no-intensity item tagged red_flag_soft, and not again while one is active", () => {
    const it1 = planRedFlagItem([], "soft", TODAY, ["resting HR above baseline"]);
    expect(it1).toMatchObject({ kind: "health", source: "system", tags: ["red_flag_soft"], startsOn: TODAY, endsOn: "2026-12-21", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] });
    expect(planRedFlagItem([item(["red_flag_soft"])], "soft", TODAY, [])).toBeNull();
    expect(planRedFlagItem([item(["red_flag"])], "soft", TODAY, [])).toBeNull();
  });
  it("hard: an open-ended item tagged red_flag that the athlete must clear; added even if a soft one exists; not duplicated", () => {
    const it1 = planRedFlagItem([item(["red_flag_soft"])], "hard", TODAY, ["x"]);
    expect(it1).toMatchObject({ tags: ["red_flag"], endsOn: null, source: "system", priority: 10 });
    expect(it1?.summary).toMatch(/clinician|doctor|medical/i);
    expect(planRedFlagItem([item(["red_flag"])], "hard", TODAY, [])).toBeNull();
  });
  it("an expired soft item does not suppress a new soft item; an open-ended hard one still does", () => {
    const expired = item(["red_flag_soft"], { startsOn: "2026-12-10", endsOn: "2026-12-11" });
    expect(planRedFlagItem([expired], "soft", TODAY, ["x"])).toMatchObject({ tags: ["red_flag_soft"] });
    expect(planRedFlagItem([item(["red_flag_soft"], { endsOn: TODAY })], "soft", TODAY, [])).toBeNull();
    expect(planRedFlagItem([expired, item(["red_flag"], { endsOn: null })], "soft", TODAY, [])).toBeNull();
  });
  it("truncates the reasons, never the clinician sentence", () => {
    const long = ["resting HR far above your baseline for many days ".repeat(10)];
    const hard = planRedFlagItem([], "hard", TODAY, long)!;
    expect(hard.summary.length).toBeLessThanOrEqual(280);
    expect(hard.summary.endsWith("Consider talking to a clinician.")).toBe(true);
    const soft = planRedFlagItem([], "soft", TODAY, long)!;
    expect(soft.summary.length).toBeLessThanOrEqual(280);
    expect(soft.summary.endsWith("(automatic check)")).toBe(true);
  });
  it("soft items never mention a doctor", () => {
    expect(planRedFlagItem([], "soft", TODAY, [])?.summary).not.toMatch(/clinician|doctor|medical/i);
  });
  it("stopItem is an open-ended red_flag item with symptom provenance", () => {
    expect(stopItem(TODAY)).toMatchObject({ kind: "health", tags: ["red_flag", "symptom"], endsOn: null, source: "system", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] });
  });
});

describe("maxTier", () => {
  it("returns the stronger tier", () => {
    expect(maxTier("none", "soft")).toBe("soft");
    expect(maxTier("hard", "soft")).toBe("hard");
    expect(maxTier("none", "none")).toBe("none");
  });
});

describe("redFlagFromItems", () => {
  it("ignores flags that ended before today", () => {
    expect(redFlagFromItems([{ tags: ["red_flag_soft"], endsOn: "2026-12-11" }], TODAY)).toBe("none");
    expect(redFlagFromItems([{ tags: ["red_flag_soft"], endsOn: TODAY }], TODAY)).toBe("soft");
    expect(redFlagFromItems([{ tags: ["red_flag"], endsOn: null }], TODAY)).toBe("hard");
  });
  it("maps the active red-flag tags to a tier, hard winning over soft", () => {
    expect(redFlagFromItems([], TODAY)).toBe("none");
    expect(redFlagFromItems([{ tags: ["injury"] }], TODAY)).toBe("none");
    expect(redFlagFromItems([{ tags: ["red_flag_soft"] }], TODAY)).toBe("soft");
    expect(redFlagFromItems([{ tags: ["red_flag_soft"] }, { tags: ["red_flag", "symptom"] }], TODAY)).toBe("hard");
  });
});

describe("evaluatePhysio: partial rows", () => {
  it("a today row without rhr/hrv (e.g. sleep synced first) anchors at yesterday instead of zeroing the run", () => {
    expect(evaluatePhysio(series((a) => (a === 0 ? { rhr: null, hrv: null } : a <= 3 ? { rhr: 61 } : {})), TODAY, th).tier).toBe("hard");
  });
});

describe("evaluatePhysio: per-marker anchor", () => {
  it("today row with only hrv still lets the rhr run ending yesterday reach hard", () => {
    expect(evaluatePhysio(series((a) => (a === 0 ? { rhr: null, hrv: 70 } : a <= 3 ? { rhr: 61 } : {})), TODAY, th).tier).toBe("hard");
  });
  it("today row with only rhr still lets the hrv run ending yesterday reach soft", () => {
    expect(evaluatePhysio(series((a) => (a === 0 ? { rhr: 50, hrv: null } : a <= 5 ? { hrv: 60 } : {})), TODAY, th).tier).toBe("soft");
  });
});

describe("acknowledgedFlag", () => {
  const ack: AckThresholds = { days: 3, rhrMarginBpm: 2, hrvMarginPct: 10 };
  const flag = (o: Partial<NotebookItem> = {}): NotebookItem => ({
    id: "11111111-1111-4111-8111-111111111111", athleteId: "a", kind: "health", summary: "x", startsOn: "2026-12-15", endsOn: null, status: "resolved",
    resolvedAt: "2026-12-18T09:00:00Z", priority: 10, effects: [], tags: ["red_flag"], subtype: "other", severity: null, sport: null, trend: null, evidence: null,
    source: "system", sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-12-15T05:00:00Z", updatedAt: "2026-12-18T09:00:00Z", ...o,
  });
  const elevated = series((a) => (a <= 6 ? { rhr: 61 } : {}));
  it("holds a physiological clear for ack.days while markers are not worse", () => {
    expect(acknowledgedFlag([flag()], elevated, TODAY, ack, "UTC")).toBe(true); // cleared 12-18, today 12-20
    expect(planRedFlagItem([flag()], "hard", TODAY, ["x"], { acknowledged: true })).toBeNull();
  });
  it("ends after ack.days, and with ack.days 0", () => {
    expect(acknowledgedFlag([flag({ resolvedAt: "2026-12-16T09:00:00Z" })], elevated, TODAY, ack, "UTC")).toBe(false);
    expect(acknowledgedFlag([flag()], elevated, TODAY, { ...ack, days: 0 }, "UTC")).toBe(false);
  });
  it("uses the athlete's local clear day, not the UTC date", () => {
    // 23:30 UTC on 12-16 is already 12-17 in Berlin: still within 3 days of 12-20 there, but not in UTC.
    const late = flag({ resolvedAt: "2026-12-16T23:30:00Z" });
    expect(acknowledgedFlag([late], elevated, TODAY, ack, "UTC")).toBe(false);
    expect(acknowledgedFlag([late], elevated, TODAY, ack, "Europe/Berlin")).toBe(true);
  });
  it("re-adds when markers got worse or are missing", () => {
    const worse = series((a) => (a <= 6 ? { rhr: a === 0 ? 65 : 61 } : {}));
    expect(acknowledgedFlag([flag()], worse, TODAY, ack, "UTC")).toBe(false);
    const lowHrv = series((a) => (a <= 6 ? { rhr: 61, hrv: a === 0 ? 50 : 72 } : {}));
    expect(acknowledgedFlag([flag()], lowHrv, TODAY, ack, "UTC")).toBe(false);
    const gone = series((a) => (a <= 1 ? { rhr: null, hrv: null } : a <= 6 ? { rhr: 61 } : {}));
    expect(acknowledgedFlag([flag()], gone, TODAY, ack, "UTC")).toBe(false);
  });
  it("never acknowledges a symptom stop, an active flag, or a non-system item", () => {
    expect(acknowledgedFlag([flag({ tags: ["red_flag", "symptom"] })], elevated, TODAY, ack, "UTC")).toBe(false);
    expect(acknowledgedFlag([flag({ status: "active", resolvedAt: null })], elevated, TODAY, ack, "UTC")).toBe(false);
    expect(acknowledgedFlag([flag({ source: "chat" })], elevated, TODAY, ack, "UTC")).toBe(false);
  });
  it("boundaries: exactly +2 bpm and exactly -10% hrv are acknowledged", () => {
    const edge = series((a) => (a <= 6 ? { rhr: a === 0 ? 63 : 61, hrv: a === 0 ? 63 : 70 } : {}));
    // clear day 12-18 (a=2): rhr 61 hrv 70 (a=2 even => 70 overridden)
    expect(acknowledgedFlag([flag()], edge, TODAY, ack, "UTC")).toBe(true);
  });
  it("a marker missing today but present on the clear day is not comparable", () => {
    const noHrvToday = series((a) => (a <= 6 ? { rhr: 61, ...(a <= 1 ? { hrv: null } : {}) } : {}));
    expect(acknowledgedFlag([flag()], noHrvToday, TODAY, ack, "UTC")).toBe(false);
  });
  it("a marker absent on the clear day is ignored (rhr-only athlete)", () => {
    const rhrOnly = series((a) => (a <= 6 ? { rhr: 61, hrv: null } : {}));
    expect(acknowledgedFlag([flag()], rhrOnly, TODAY, ack, "UTC")).toBe(true);
  });
  it("a clear dated after today, or a soft item, is not a clear source", () => {
    expect(acknowledgedFlag([flag({ resolvedAt: "2026-12-22T09:00:00Z" })], elevated, TODAY, ack, "UTC")).toBe(false);
    expect(acknowledgedFlag([flag({ tags: ["red_flag_soft"] })], elevated, TODAY, ack, "UTC")).toBe(false);
  });
  it("markersOn falls back to yesterday when today has no markers", () => {
    expect(markersOn(series((a) => (a === 0 ? { rhr: null, hrv: null } : {})), TODAY)).toEqual({ rhr: 50, hrv: 74 });
  });
});
