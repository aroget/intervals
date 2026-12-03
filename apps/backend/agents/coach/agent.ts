import { structured } from "../llm/adapter.js";
import { validatePrescription } from "../prescriptions/validate.js";
import { safeFallbackPrescription, shouldUseFallback } from "../prescriptions/fallback.js";
import type { DayConstraints } from "../prescriptions/constraints.js";
import { buildCoachSystemPrompt, buildCoachUserPrompt } from "./prompt.js";
import { CoachOutputSchema, type CoachOutput } from "./schema.js";
import type { AthleteProfile, ComputedMetrics, Activity } from "../../types.js";
import type { RecoveryOutput } from "../recovery/schema.js";
import type { ComplianceReport } from "../../data/processors/workoutCompliance.js";
import type { MilestoneProgress } from "../../data/processors/goalHealth.js";
import type { RecoveryPattern } from "../../data/processors/recoveryPatterns.js";
import type { SessionExecutionSummary } from "../../data/processors/executionHistory.js";

/**
 * Coach Agent — uses recovery analysis + athlete profile + cycle position to
 * prescribe today's workout (structured LLM call, no tool access).
 *
 * Called by: daily.ts (daily prescription), regenerateWorkout.ts
 * (applyRegenerateWorkout, on-demand replan), api/routes/workout.ts
 * (POST /workout/:athleteId/generate, ad hoc generation outside the daily
 * cycle). Takes all context as params — reads/writes nothing itself; every
 * caller is responsible for loading inputs and persisting the returned
 * CoachOutput.
 */
export async function runCoachAgent(params: {
  profile: AthleteProfile;
  metrics: ComputedMetrics;
  recovery: RecoveryOutput;
  recentActivities: Activity[];
  today?: string;
  userRequest?: { sport?: string; durationMin?: number; notes?: string };
  upcomingWorkouts?: {
    date: string;
    sport: string;
    durationMin: number;
    intensity: string;
    periodizationPhase?: string;
  }[];
  compliance?: ComplianceReport | null;
  existingPlan?: {
    sport: string;
    durationMin: number;
    intensity: string;
    rationale: string;
    structure?: string | null;
  } | null;
  milestoneProgress?: MilestoneProgress[] | null;
  recoveryPatterns?: RecoveryPattern[] | null;
  recentKeySessions?: SessionExecutionSummary[] | null;
  conversationContext?: string | null;
  constraints?: DayConstraints;
  onFallback?: () => void;
  fallbackOnAnyError?: boolean;
}): Promise<CoachOutput> {
  const today = params.today ?? new Date().toISOString().slice(0, 10);

  // If the user locked a duration, override the computed daily max so the
  // prompt hard-cap matches their intent.
  const metrics = params.userRequest?.durationMin
    ? {
        ...params.metrics,
        todayMaxHours: params.userRequest.durationMin / 60,
      }
    : params.metrics;

  const check = params.constraints ? (o: CoachOutput) => validatePrescription(o, params.constraints!) : undefined;
  try {
    return await structured(
    [
      { role: "system", content: buildCoachSystemPrompt(params.profile) },
      {
        role: "user",
        content: buildCoachUserPrompt({
          metrics,
          recovery: params.recovery,
          recentActivities: params.recentActivities,
          today,
          userRequest: params.userRequest,
          upcomingWorkouts: params.upcomingWorkouts,
          compliance: params.compliance,
          existingPlan: params.existingPlan,
          milestoneProgress: params.milestoneProgress,
          recoveryPatterns: params.recoveryPatterns,
          recentKeySessions: params.recentKeySessions,
          conversationContext: params.conversationContext,
        }),
      },
    ],
    CoachOutputSchema,
    { temperature: 1, label: "coach" },
    check,
    );
  } catch (err) {
    if (shouldUseFallback(err, { constraints: params.constraints, anyError: params.fallbackOnAnyError ?? false })) {
      console.warn(`[coach] ${err instanceof Error ? err.name : "error"}; using the safe fallback`); // class only, never model text
      params.onFallback?.();
      return safeFallbackPrescription(params.constraints!, params.profile.disciplines?.[0] ?? null);
    }
    throw err;
  }
}
