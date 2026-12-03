import { describe, it, expect } from "vitest";
import { fallbackRecovery } from "./fallback.js";
import { RecoveryOutputSchema } from "./schema.js";
import { constraintsFromReadiness } from "../prescriptions/constraints.js";
describe("fallbackRecovery", () => {
  it("is a schema-valid, conservative readiness that bans hard intensity", () => {
    const r = fallbackRecovery();
    expect(RecoveryOutputSchema.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({ readiness: "low", confidence: 0 });
    expect(constraintsFromReadiness(r.readiness).noIntensity).toEqual(["hard"]);
  });
});
