import { describe, it, expect } from "vitest";
import { CoachOutputSchema } from "../coach/schema.js";
import { constraintsFromReadiness } from "./constraints.js";
import { safeFallbackPrescription } from "./fallback.js";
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
