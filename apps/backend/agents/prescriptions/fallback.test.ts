import { describe, it, expect } from "vitest";
import { CoachOutputSchema } from "../coach/schema.js";
import { constraintsFromReadiness } from "./constraints.js";
import { hasLimits, safeFallbackPrescription, shouldUseFallback } from "./fallback.js";
import { validatePrescription } from "./validate.js";

describe("safeFallbackPrescription", () => {
  it("is a rest day when only rest is allowed", () => {
    const out = safeFallbackPrescription(constraintsFromReadiness("rest"));
    expect(out).toMatchObject({ intensity: "rest", sessionType: "rest", durationMin: 0 });
    expect(CoachOutputSchema.safeParse(out).success).toBe(true);
  });
  it("is a short easy session otherwise, within every cap and never hard", () => {
    const c = { ...constraintsFromReadiness("low"), maxDurationMin: 30 };
    const out = safeFallbackPrescription(c, "run");
    expect(out).toMatchObject({ sport: "run", intensity: "easy", durationMin: 30 });
    expect(validatePrescription(out, c)).toBeNull();
    expect(CoachOutputSchema.safeParse(out).success).toBe(true);
  });
  it("picks an allowed sport when the preferred one is avoided, and rests when none is", () => {
    const c = { ...constraintsFromReadiness("high"), avoidSports: ["run"] };
    expect(safeFallbackPrescription(c, "run").sport).not.toBe("run");
    const all = { ...constraintsFromReadiness("high"), avoidSports: ["bike", "run", "swim"] };
    expect(safeFallbackPrescription(all, "run")).toMatchObject({ intensity: "rest" });
  });
  it("always passes its own validator and says it is an automatic fallback", () => {
    for (const r of ["high", "moderate", "low", "rest"] as const) {
      const c = constraintsFromReadiness(r);
      const out = safeFallbackPrescription(c);
      expect(validatePrescription(out, c)).toBeNull();
      expect(out.rationale).toContain("automatic");
    }
  });
});

describe("fallback shapes under the structure check", () => {
  it("every fallback passes validatePrescription under a no-moderate/hard limit", () => {
    const c = { ...constraintsFromReadiness("high"), noIntensity: ["moderate", "hard"] as ("moderate" | "hard")[] };
    for (const sport of ["run", "bike", "swim"]) expect(validatePrescription(safeFallbackPrescription(c, sport), c), sport).toBeNull();
  });
});

describe("shouldUseFallback", () => {
  const svErr = Object.assign(new Error("x"), { name: "StructuredValidationError" });
  const net = new Error("503 upstream");
  const free = constraintsFromReadiness("high");
  const low = constraintsFromReadiness("low");
  it("always falls back on a validation failure when constraints exist", () => {
    expect(shouldUseFallback(svErr, { constraints: free, anyError: false })).toBe(true);
    expect(shouldUseFallback(svErr, { constraints: undefined, anyError: true })).toBe(false);
  });
  it("falls back on any other error only when the caller asks (daily: safety intent or limits)", () => {
    expect(shouldUseFallback(net, { constraints: low, anyError: false })).toBe(false);
    expect(shouldUseFallback(net, { constraints: low, anyError: true })).toBe(true);
    expect(shouldUseFallback("weird", { constraints: low, anyError: true })).toBe(true);
  });
  it("hasLimits is true only when the day restricts something", () => {
    expect(hasLimits(free)).toBe(false);
    expect(hasLimits(low)).toBe(true);
    expect(hasLimits({ ...free, avoidSports: ["run"] })).toBe(true);
    expect(hasLimits({ ...free, sportRestrictions: { run: ["hard"] } })).toBe(true);
    expect(hasLimits({ ...free, maxDurationMin: 30 })).toBe(true);
  });
});
