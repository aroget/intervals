import { describe, it, expect } from "vitest";
import { constraintsFromReadiness, structureLevel, structureMinutes, violations } from "./constraints.js";

describe("constraintsFromReadiness", () => {
  it("rest means rest only; low forbids hard; high/moderate are unrestricted", () => {
    expect(constraintsFromReadiness("rest")).toMatchObject({ restOnly: true, reasons: ["readiness is rest"] });
    expect(constraintsFromReadiness("low")).toMatchObject({ restOnly: false, noIntensity: ["hard"], reasons: ["readiness is low"] });
    for (const r of ["high", "moderate"] as const) expect(constraintsFromReadiness(r)).toMatchObject({ restOnly: false, noIntensity: [], reasons: [] });
  });
});

describe("violations", () => {
  const free = constraintsFromReadiness("high");
  it("flags a non-rest session on a rest-only day, but accepts rest", () => {
    const c = constraintsFromReadiness("rest");
    expect(violations({ sport: "bike", durationMin: 60, intensity: "easy" }, c)).toEqual(["a rest day is required"]);
    expect(violations({ sport: "rest", durationMin: 0, intensity: "rest" }, c)).toEqual([]);
  });
  it("flags hard on a low-readiness day", () => {
    const c = constraintsFromReadiness("low");
    expect(violations({ sport: "run", durationMin: 40, intensity: "hard" }, c)).toEqual(["hard intensity is not allowed"]);
    expect(violations({ sport: "run", durationMin: 40, intensity: "easy" }, c)).toEqual([]);
  });
  it("flags duration caps, sport restrictions and avoided sports (used by Phase 3b effects)", () => {
    const c = { ...free, maxDurationMin: 45, sportRestrictions: { run: ["moderate", "hard"] as ("moderate" | "hard")[] }, avoidSports: ["swim"] };
    expect(violations({ sport: "bike", durationMin: 60, intensity: "easy" }, c)).toEqual(["60 min exceeds the 45 min cap"]);
    expect(violations({ sport: "run", durationMin: 30, intensity: "moderate" }, c)).toEqual(["moderate run is not allowed"]);
    expect(violations({ sport: "swim", durationMin: 30, intensity: "easy" }, c)).toEqual(["swim should be avoided"]);
  });
  it("ignores null fields", () => {
    expect(violations({ sport: null, durationMin: null, intensity: null }, constraintsFromReadiness("low"))).toEqual([]);
  });
});

describe("violations: what gets pushed", () => {
  const stop = { ...constraintsFromReadiness("high"), noIntensity: ["moderate", "hard"] as ("moderate" | "hard")[] };
  it("rejects a hard structure under an easy label", () => {
    expect(violations({ sport: "bike", durationMin: 60, intensity: "easy", structure: "- 15m 60%\n\n5x\n- 4m 120%\n- 3m 50%\n\n- 10m 55%" }, stop).join(";")).toMatch(/structure is hard/);
    expect(violations({ sport: "run", durationMin: 50, intensity: "easy", structure: "-10m 75-80% Pace\n4x\n-8m 95-100% Pace\n-2m 70% Pace" }, stop)).not.toEqual([]);
    expect(violations({ sport: "bike", durationMin: 60, intensity: "easy", phases: [{ durationMin: 20, intensityPct: 112 }] }, stop)).not.toEqual([]);
  });
  it("accepts a genuinely easy structure (fallback shapes, HR-based)", () => {
    for (const structure of ["- 45m 60%", "- 45m 70% Pace", "- 45m Z2", "-10m 60-70% LTHR\n-40m 65-75% LTHR", "-15m 55-65% HR"])
      expect(violations({ sport: "bike", durationMin: 45, intensity: "easy", structure }, stop), structure).toEqual([]);
  });
  it("uses the longest of label, phases and structure for the cap", () => {
    const c = { ...constraintsFromReadiness("high"), maxDurationMin: 45 };
    expect(violations({ sport: "bike", durationMin: 40, intensity: "easy", structure: "- 15m 60%\n4x\n- 8m 65%\n- 2m 55%\n\n- 10m 60%" }, c)).toEqual(["65 min exceeds the 45 min cap"]);
    expect(violations({ sport: "bike", durationMin: 40, intensity: "easy", phases: [{ durationMin: 30, intensityPct: 60 }, { durationMin: 20, intensityPct: 60 }] }, c)).toEqual(["50 min exceeds the 45 min cap"]);
  });
  it("normalises sport names for avoid_sport and sport restrictions", () => {
    const c = { ...constraintsFromReadiness("high"), avoidSports: ["run"], sportRestrictions: { bike: ["hard"] as ("moderate" | "hard")[] } };
    expect(violations({ sport: "Run", durationMin: 30, intensity: "easy" }, c)).toEqual(["Run should be avoided"]);
    expect(violations({ sport: "running", durationMin: 30, intensity: "easy" }, c)).toEqual(["running should be avoided"]);
    expect(violations({ sport: "Ride", durationMin: 30, intensity: "hard" }, c)).toEqual(["hard Ride is not allowed"]);
  });
  it("parses levels and minutes", () => {
    expect(structureLevel("- 10m 82%")).toBe("moderate");
    expect(structureLevel("- 5m 105-110% FTP")).toBe("hard");
    expect(structureLevel("- 4:50-5:10 Pace")).toBeNull(); // absolute pace cannot be classified
    expect(structureMinutes("-15m 75%\n\n4x\n-8m 95%\n-2m 70%\n\n-10m 75%")).toBe(65);
    expect(structureMinutes("- 1h30m 60%")).toBe(90);
    expect(structureMinutes("- 2km Z2")).toBeNull();
    expect(structureMinutes("- 1h 30m 60%")).toBe(90);
    expect(structureMinutes("- 5x 4m 120%")).toBe(20);
  });
  it("a rest row with an empty phase is not a violation, whatever the sport", () => {
    const rest = { sport: "rest", durationMin: 0, intensity: "rest", structure: "", phases: [{ durationMin: 0, intensityPct: 0 }] };
    expect(violations(rest, constraintsFromReadiness("rest"))).toEqual([]);
    expect(violations({ ...rest, sport: "run" }, { ...constraintsFromReadiness("rest"), avoidSports: ["run"] })).toEqual([]);
  });
});
