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
  it("regresses on a miss because of fatigue, or two misses; a single unexplained miss only holds", () => {
    expect(computeLadder([s(), s({ state: "missed", reason: "tired", workMinActual: null })], opts)[0]).toMatchObject({ state: "regress", targetWorkMin: 17 });
    expect(computeLadder([s(), s({ state: "missed", reason: null, workMinActual: null })], opts)[0]).toMatchObject({ state: "hold", targetWorkMin: 20 });
    expect(computeLadder([s(), s({ state: "missed", reason: "other", workMinActual: null })], opts)[0]).toMatchObject({ state: "hold" });
    expect(computeLadder([s(), s({ state: "missed", workMinActual: null }), s({ state: "missed", workMinActual: null })], opts)[0]).toMatchObject({ state: "regress", targetWorkMin: 17 });
  });
  it("anchors on the best achieved work, so following a lower target does not ratchet it down (repeated days)", () => {
    const hist: KeySession[] = [s({ date: "2026-11-02" }), s({ date: "2026-11-09", state: "missed", reason: "tired", workMinActual: null })];
    const targets: number[] = [];
    for (let i = 0; i < 6; i++) {
      const [e] = computeLadder(hist, opts);
      targets.push(e.targetWorkMin!);
      hist.push(s({ date: `2026-11-${String(10 + i * 3).padStart(2, "0")}`, workMinPrescribed: e.targetWorkMin, workMinActual: e.targetWorkMin }));
    }
    expect(Math.min(...targets)).toBe(17); // one step below the best achieved (20), never compounding
  });
  it("caps each session's achieved work at its prescription, so an overshoot does not anchor the target", () => {
    const [e] = computeLadder([s({ workMinActual: 35 }), s({ date: "2026-11-27" }), s({ date: "2026-12-01" })], opts);
    expect(e).toMatchObject({ state: "advance", targetWorkMin: 22 }); // 20 x 1.12, not 35 x 1.12
  });
  it("does not let unmeasurable sessions count as failures", () => {
    expect(computeLadder([s({ workMinActual: null }), s({ workMinActual: null })], opts)[0]).toMatchObject({ state: "hold", targetWorkMin: 20 });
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
