// apps/backend/agents/prescriptions/validate.ts
import type { CoachOutput } from "../coach/schema.js";
import { violations, type DayConstraints } from "./constraints.js";

/** Hard constraints only (spacing / hard-session counts stay prompt-level). Returns a message for the model, or null. */
export function validatePrescription(out: Pick<CoachOutput, "sport" | "durationMin" | "intensity"> & Partial<Pick<CoachOutput, "workoutStructure" | "phases">>, c: DayConstraints): string | null {
  const v = violations({ sport: out.sport, durationMin: out.durationMin, intensity: out.intensity, structure: out.workoutStructure, phases: out.phases }, c);
  return v.length ? v.join("; ") : null;
}
