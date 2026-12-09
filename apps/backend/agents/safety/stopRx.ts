// apps/backend/agents/safety/stopRx.ts
// Pure: what today's prescription becomes after a chat symptom stop. Deterministic (no LLM): rest, the strictest content.
import type { ExistingRx } from "../prescriptions/decide.js";
import type { PrescriptionContent } from "../prescriptions/save.js";
import { safeFallbackPrescription } from "../prescriptions/fallback.js";
import { canonicalSport } from "../../utils/sport.js";
import { buildTrace } from "../prescriptions/trace.js";

export const STOP_REASON = "a symptom was reported in chat";

/** Today's prescription counts as already done only when a completed activity of the same canonical sport exists today. */
export function sessionDoneToday(rxSport: string | null, activitySports: (string | null)[]): boolean {
  const want = canonicalSport(rxSport);
  if (!want) return false;
  return activitySports.some((s) => canonicalSport(s) === want);
}

/** doneToday: the athlete already completed a session today; it cannot be undone, so nothing is rewritten. */
export function planStopReplacement(row: ExistingRx | null, at: string, doneToday = false): PrescriptionContent | null {
  if (doneToday || !row || row.intensity === null || row.intensity === "rest") return null;
  const rest = safeFallbackPrescription({ restOnly: true, maxDurationMin: null, noIntensity: [], sportRestrictions: {}, avoidSports: [], reasons: [STOP_REASON] });
  return {
    sport: rest.sport, durationMin: rest.durationMin, intensity: rest.intensity, sessionType: rest.sessionType, energySystem: rest.energySystem,
    structure: rest.workoutStructure, rationale: rest.rationale, agentOutput: rest, modelUsed: null,
    decisionTrace: buildTrace({
      at, source: "safety_stop", intent: "safety", outcome: "updated", committed: !!row.committedAt, confirmed: !!row.athleteConfirmedAt,
      readiness: null, limits: ["REST ONLY: symptom reported in chat"], applied: [], plannedSession: false, fallbackUsed: false,
      adaptedReason: STOP_REASON, redFlag: "none", model: null,
    }),
  };
}
