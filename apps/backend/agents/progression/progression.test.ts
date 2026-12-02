import { describe, it, expect } from "vitest";
import { computeLadder, workMinutes, type KeySession } from "./progression.js";

const s = (o: Partial<KeySession> = {}): KeySession => ({ date: "2026-11-20", energySystem: "vo2max", sport: "bike", state: "done_paired", workMinPrescribed: 20, workMinActual: 20, rpe: 7, ...o });
const opts = { interrupted: false, ftpDiverged: false };

describe("workMinutes", () => {
  it("sums the minutes at or above 90% of FTP", () => {
    expect(workMinutes([{ durationMin: 15, intensityPct: 62 }, { durationMin: 20, intensityPct: 112 }, { durationMin: 5, intensityPct: 90 }, { durationMin: 10, intensityPct: 50 }])).toBe(25);
  });
});

describe("computeLadder", () => {
  it("advances ~12% when at least 70% of the block's key sessions went as prescribed", () => {
    const [e] = computeLadder([s(), s({ date: "2026-11-27" }), s({ date: "2026-12-01", workMinActual: 19 })], opts);
    expect(e).toMatchObject({ energySystem: "vo2max", state: "advance", targetWorkMin: 22, intensityBandPct: [109, 115], intensityHold: false });
  });
  it("holds when results are mixed", () => {
    const [e] = computeLadder([s(), s({ workMinActual: 12 }), s({ workMinActual: 11 })], opts);
    expect(e).toMatchObject({ state: "hold", targetWorkMin: 20 });
  });
  it("regresses one step after a missed key session", () => {
    const [e] = computeLadder([s(), s({ state: "missed", workMinActual: null })], opts);
    expect(e).toMatchObject({ state: "regress", targetWorkMin: 17 });
  });
  it("regresses after a very hard effort (RPE 9+) or an interruption", () => {
    expect(computeLadder([s({ rpe: 9 })], opts)[0].state).toBe("regress");
    expect(computeLadder([s(), s()], { interrupted: true, ftpDiverged: false })[0].state).toBe("regress");
  });
  it("does not count an excused session against the athlete", () => {
    const [e] = computeLadder([s(), s({ state: "excused", workMinActual: null }), s({ date: "2026-12-01" })], opts);
    expect(e.state).toBe("advance");
  });
  it("holds intensity progression (not volume) while the FTP number is doubtful", () => {
    const [e] = computeLadder([s(), s(), s()], { interrupted: false, ftpDiverged: true });
    expect(e).toMatchObject({ state: "advance", intensityHold: true });
  });
  it("reports no data without key sessions and groups by energy system", () => {
    expect(computeLadder([], opts)).toEqual([]);
    const l = computeLadder([s(), s({ energySystem: "threshold", workMinPrescribed: 30, workMinActual: 30 })], opts);
    expect(l.map((x) => x.energySystem).sort()).toEqual(["threshold", "vo2max"]);
    expect(l.find((x) => x.energySystem === "threshold")?.intensityBandPct).toEqual([94, 100]);
  });
});
