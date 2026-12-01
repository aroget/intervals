import { describe, it, expect } from "vitest";
import { constraintsFromReadiness } from "./constraints.js";
import { validatePrescription } from "./validate.js";

describe("validatePrescription", () => {
  it("returns null when compliant and a joined message when not", () => {
    expect(validatePrescription({ sport: "bike", durationMin: 60, intensity: "easy" }, constraintsFromReadiness("high"))).toBeNull();
    expect(validatePrescription({ sport: "bike", durationMin: 60, intensity: "hard" }, constraintsFromReadiness("low"))).toBe("hard intensity is not allowed");
    expect(validatePrescription({ sport: "bike", durationMin: 60, intensity: "easy" }, { ...constraintsFromReadiness("rest"), maxDurationMin: 30 })).toBe("a rest day is required; 60 min exceeds the 30 min cap");
  });
});
