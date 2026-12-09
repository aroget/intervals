import { describe, it, expect } from "vitest";
import { adherenceRates, classifyDay, commitProfile, tapDays, unresolvedDays, type AdherenceAct, type AdherenceRx, type DayResult } from "./adherence.js";
import { eventNameFor } from "../intervals/commit.js";

const rx = (o: Partial<AdherenceRx> = {}): AdherenceRx => ({
  date: "2026-12-01", sport: "bike", intensity: "easy", durationMin: 60, sessionType: "endurance", phases: [{ label: "Main Set", durationMin: 60, intensityPct: 62 }],
  providerEventId: null, committed: false, ...o,
});
const act = (o: Partial<AdherenceAct> = {}): AdherenceAct => ({
  id: "act1", name: "Indoor Cycling", pairedEventId: null, sport: "bike", durationSecs: 3600, tss: 50, intensityFactor: 0.6, efforts: [], ...o,
});
const ctx = (o: Record<string, unknown> = {}) => ({ today: "2026-12-05", ftp: 241, excusedByNotebook: false, reason: null, ...o });

describe("classifyDay", () => {
  it("trusts an athlete's manual pick first", () => {
    const r = classifyDay(rx(), [act({ id: "a9" })], ctx({ reason: { reason: "did_differently", activityId: "a9" } }));
    expect(r).toMatchObject({ state: "done_manual", activityId: "a9", reason: "did_differently" });
  });
  it("on a two-session day did_differently completes only the matching sport", () => {
    const ride = act({ id: "r1", sport: "Ride", name: "Zwift" });
    const c = ctx({ sessionsThatDay: 2, reason: { reason: "did_differently", activityId: "r1" } });
    expect(classifyDay(rx({ sport: "bike" }), [ride], c)).toMatchObject({ state: "done_manual", activityId: "r1" });
    expect(classifyDay(rx({ sport: "run" }), [ride], c).state).toBe("missed");
    // single-session day keeps the old behaviour
    expect(classifyDay(rx({ sport: "run" }), [ride], { ...c, sessionsThatDay: 1 }).state).toBe("done_manual");
  });
  it("uses Intervals pairing when the workout was pushed", () => {
    const r = classifyDay(rx({ committed: true, providerEventId: "e1" }), [act({ pairedEventId: "e1" })], ctx());
    expect(r).toMatchObject({ state: "done_paired", confidence: "high", actualMin: 60 });
  });
  it("falls back to the event-name match", () => {
    const name = eventNameFor({ sport: "bike", intensity: "easy", durationMin: 60 });
    expect(classifyDay(rx(), [act({ name })], ctx()).state).toBe("done_named");
  });
  it("estimates when nothing identifies the session but the activity looks like it", () => {
    const r = classifyDay(rx(), [act()], ctx());
    expect(r).toMatchObject({ state: "done_estimated", confidence: "high" });
  });
  it("labels a weaker estimate as probable", () => {
    const r = classifyDay(rx(), [act({ durationSecs: 78 * 60 })], ctx());
    expect(r).toMatchObject({ state: "done_estimated", confidence: "probable" });
  });
  it("is missed in the past, pending today or later, excused by a notebook item or an excusing reason", () => {
    expect(classifyDay(rx(), [], ctx()).state).toBe("missed");
    expect(classifyDay(rx({ date: "2026-12-05" }), [], ctx()).state).toBe("pending");
    expect(classifyDay(rx(), [], ctx({ excusedByNotebook: true })).state).toBe("excused");
    expect(classifyDay(rx(), [], ctx({ reason: { reason: "busy", activityId: null } })).state).toBe("excused");
    expect(classifyDay(rx(), [], ctx({ reason: { reason: "tired", activityId: null } }))).toMatchObject({ state: "missed", reason: "tired" });
  });
  it("ignores an activity of another sport that day", () => {
    expect(classifyDay(rx(), [act({ sport: "run" })], ctx()).state).toBe("missed");
  });
});

const res = (o: Partial<DayResult>): DayResult => ({ date: "2026-12-01", state: "missed", reason: null, activityId: null, actualMin: null, confidence: null, sessionType: "endurance", sport: "bike", intensity: "easy", ...o });

describe("adherenceRates", () => {
  it("counts done states as done, excludes excused and pending from the denominator", () => {
    const r = adherenceRates([res({ state: "done_paired" }), res({ state: "done_estimated" }), res({ state: "missed" }), res({ state: "excused" }), res({ state: "pending" })]);
    expect(r).toEqual({ prescribed: 5, done: 2, adherence: 2 / 3, excused: 1, missed: 1, estimated: 1, pending: 1, unverified: 0 });
  });
  it("is null when nothing is due", () => {
    expect(adherenceRates([res({ state: "pending" })]).adherence).toBeNull();
  });
});

describe("unresolvedDays", () => {
  it("lists recent missed days without a reason, newest first", () => {
    const list = unresolvedDays([
      res({ date: "2026-11-20" }), res({ date: "2026-12-02" }), res({ date: "2026-12-03", reason: "tired" }), res({ date: "2026-12-01", state: "done_paired" }), res({ date: "2026-12-04" }),
    ], "2026-12-05", 7);
    expect(list.map((d) => d.date)).toEqual(["2026-12-04", "2026-12-02"]);
  });
});

describe("commitProfile", () => {
  it("summarises done-rate and typical duration per weekday", () => {
    // 2026-12-02 is a Wednesday, 2026-12-05 a Saturday.
    const p = commitProfile([
      res({ date: "2026-11-25", state: "missed" }), res({ date: "2026-12-02", state: "done_paired", actualMin: 50 }),
      res({ date: "2026-11-28", state: "done_paired", actualMin: 150 }), res({ date: "2026-12-05", state: "done_estimated", actualMin: 170 }),
      res({ date: "2026-12-06", state: "pending" }), res({ date: "2026-12-07", state: "excused" }),
    ]);
    const wed = p.find((x) => x.weekday === 3)!;
    const sat = p.find((x) => x.weekday === 6)!;
    expect(wed).toMatchObject({ prescribed: 2, done: 1, rate: 0.5, medianMin: 50 });
    expect(sat).toMatchObject({ prescribed: 2, done: 2, rate: 1, medianMin: 160 });
    expect(p.find((x) => x.weekday === 7)).toBeUndefined(); // only pending/excused days: no data
  });
});

describe("tapDays", () => {
  it("offers no tap days when the adherence inputs are incomplete", () => {
    const missed = { date: "2026-11-30", state: "missed", reason: null, activityId: null, actualMin: null, confidence: null, sessionType: "key", sport: "bike", intensity: "hard" } as DayResult;
    expect(tapDays({ results: [missed], incomplete: [] }, "2026-12-02", 14, 3)).toHaveLength(1);
    expect(tapDays({ results: [missed], incomplete: ["day_reasons"] }, "2026-12-02", 14, 3)).toEqual([]);
  });
});

describe("unverified: a demanding session matched by duration only", () => {
  const urx = (o: Partial<AdherenceRx> = {}): AdherenceRx => ({ date: "2026-11-30", sport: "run", intensity: "hard", durationMin: 60, sessionType: "key", phases: [], providerEventId: null, committed: false, ...o });
  const uact: AdherenceAct = { id: "a1", name: "Morning Run", pairedEventId: null, sport: "Run", durationSecs: 3600, tss: null, intensityFactor: null, efforts: [] };
  const uctx = { today: "2026-12-02", ftp: null, excusedByNotebook: false, reason: null };
  it("is unverified (not done), keeps the activity, and is offered for the tap", () => {
    const r = classifyDay(urx(), [uact], uctx);
    expect(r).toMatchObject({ state: "unverified", activityId: "a1" });
    expect(unresolvedDays([r], "2026-12-02", 14)).toHaveLength(1);
    expect(adherenceRates([r])).toMatchObject({ done: 0, missed: 0, adherence: null, unverified: 1 });
    expect(commitProfile([r])).toEqual([]);
  });
  it("easy sessions and known IF stay done; a reason or a future date resolve it as before", () => {
    expect(classifyDay(urx({ intensity: "easy", sessionType: "endurance" }), [uact], uctx).state).toBe("done_estimated");
    expect(classifyDay(urx(), [{ ...uact, intensityFactor: 0.9 }], uctx).state).toBe("done_estimated");
    expect(classifyDay(urx(), [uact], { ...uctx, reason: { reason: "tired", activityId: null } }).state).toBe("missed");
    expect(classifyDay(urx(), [uact], { ...uctx, reason: { reason: "busy", activityId: null } }).state).toBe("excused");
    expect(classifyDay(urx(), [uact], { ...uctx, reason: { reason: "did_differently", activityId: "a1" } }).state).toBe("done_manual");
    expect(classifyDay(urx({ date: "2026-12-02" }), [uact], uctx).state).toBe("pending");
  });
});

describe("unverified: unpowered bike ride with an FTP set", () => {
  const brx = rx({ date: "2026-11-30", intensity: "hard", sessionType: "key", durationMin: 60, phases: [{ label: "Warm Up", durationMin: 15, intensityPct: 60 }, { label: "Main Set", durationMin: 30, intensityPct: 95 }, { label: "Cool Down", durationMin: 15, intensityPct: 55 }] });
  const ride = act({ id: "r1", name: "Outdoor Ride", sport: "Ride", tss: null, intensityFactor: null, efforts: [] });
  it.each([[[]], [[{ minutes: 30, watts: 0 }]]])("is unverified, not done_estimated (efforts %j)", (efforts) => {
    expect(classifyDay(brx, [{ ...ride, efforts }], ctx({ ftp: 250 })).state).toBe("unverified");
  });
  it("a powered ride with real efforts is still done", () => {
    expect(classifyDay(brx, [{ ...ride, efforts: [{ minutes: 30, watts: 240 }] }], ctx({ ftp: 250 })).state).toBe("done_estimated");
  });
});
