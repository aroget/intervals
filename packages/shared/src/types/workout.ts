/**
 * A workout prescribed by the Coach Agent for a specific date, as stored in
 * `prescribed_workouts` and returned by `loadPrescribedWorkouts`.
 *
 * `structure` is the raw Intervals.icu workout code produced by the Coach
 * Agent (see `CoachOutputSchema.workoutStructure` in agents/coach/schema.ts)
 * — plain text like "- 15m 60-70% FTP\n\n4x\n- 15m 95-100% FTP", not a
 * structured phases object. `agentOutput` is the full Coach Agent JSONB
 * blob (sport, durationMin, workoutStructure, rationale, phases for
 * charting, energySystem, etc.) — treat its shape as agent-defined and
 * read from it defensively.
 */
export interface PrescribedWorkout {
  id: string;
  athleteId: string;
  workoutDate: string;
  sport: string | null;
  durationMin: number | null;
  intensity: string | null;
  sessionType: string | null; // key | endurance | recovery | rest
  energySystem: string | null; // recovery | base | tempo | threshold | vo2max | anaerobic
  hadDeviationFlag: boolean; // Was there a readiness warning?
  deviationSeverity: string | null; // moderate | major
  structure: string | null;
  rationale: string | null;
  agentOutput: Record<string, unknown> | null;
  modelUsed: string | null;
  completed: boolean;
  providerEventId?: string | null; // calendar provider event id once pushed
  committedAt?: string | null; // when the athlete pushed (committed) this workout
  athleteConfirmedAt?: string | null;
  adaptedReason?: string | null;
  source?: string | null;
  providerSyncPending?: boolean;
  decisionTrace?: unknown;
}
