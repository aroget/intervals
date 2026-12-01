// apps/backend/agents/prescriptions/validate.ts
import type { CoachOutput } from "../coach/schema.js";
import { violations, type DayConstraints } from "./constraints.js";

/** Hard constraints only (spacing / hard-session counts stay prompt-level). Returns a message for the model, or null. */
export function validatePrescription(out: Pick<CoachOutput, "sport" | "durationMin" | "intensity">, c: DayConstraints): string | null {
  const v = violations(out, c);
  return v.length ? v.join("; ") : null;
}
