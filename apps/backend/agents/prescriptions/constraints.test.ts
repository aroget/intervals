import { describe, it, expect } from "vitest";
import { constraintsFromReadiness, violations } from "./constraints.js";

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
