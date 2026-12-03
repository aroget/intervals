// apps/backend/agents/prescriptions/fallback.ts
// Deterministic safe prescription used when the model cannot produce a compliant one after its retries.
import type { CoachOutput } from "../coach/schema.js";
import type { DayConstraints } from "./constraints.js";

const SPORTS = ["bike", "run", "swim"] as const;
const DEFAULT_MINUTES = 45;

const structureFor = (sport: string, n: number): string =>
  sport === "bike" ? `- ${n}m 60%` : sport === "run" ? `- ${n}m 70% Pace` : `- ${n}m Z2`;

function rest(reason: string): CoachOutput {
  return {
    sport: "rest", durationMin: 0, intensity: "rest", sessionType: "rest", workoutStructure: "",
    rationale: `Rest day (automatic safe fallback: ${reason}).`, adjustmentsFromPlan: [], periodizationPhase: "n/a", phases: [], energySystem: "recovery",
  };
}

export function safeFallbackPrescription(c: DayConstraints, sport: string | null = null): CoachOutput {
  if (c.restOnly) return rest(c.reasons.join("; ") || "rest required");
  const allowed = SPORTS.filter((s) => !c.avoidSports.includes(s));
  const chosen = sport && allowed.includes(sport as (typeof SPORTS)[number]) ? sport : allowed[0];
  if (!chosen) return rest("no allowed sport");
  const minutes = Math.min(c.maxDurationMin ?? DEFAULT_MINUTES, DEFAULT_MINUTES);
  if (minutes <= 0) return rest("no allowed duration");
  return {
    sport: chosen, durationMin: minutes, intensity: "easy", sessionType: "recovery", workoutStructure: structureFor(chosen, minutes),
    rationale: `Easy ${minutes}-minute session (automatic safe fallback: ${c.reasons.join("; ") || "the planner could not produce a compliant workout"}).`,
    adjustmentsFromPlan: [], periodizationPhase: "n/a",
    phases: [{ label: "Main Set", durationMin: minutes, intensityPct: 62 }], energySystem: "recovery",
  };
}

/** The day restricts something (rest, a cap, banned intensity, a sport rule). */
export function hasLimits(c: DayConstraints): boolean {
  return c.restOnly || c.maxDurationMin !== null || c.noIntensity.length > 0 || c.avoidSports.length > 0 || Object.keys(c.sportRestrictions).length > 0;
}

/**
 * Use the deterministic safe prescription instead of failing? Always after the model could not satisfy the validator;
 * on any other error (provider 5xx, malformed JSON) only when the caller says a safe plan is needed regardless.
 * Matched by name so this pure file does not import the LLM adapter.
 */
export function shouldUseFallback(err: unknown, opts: { constraints?: DayConstraints; anyError: boolean }): boolean {
  if (!opts.constraints) return false;
  if (err instanceof Error && err.name === "StructuredValidationError") return true;
  return opts.anyError;
}
