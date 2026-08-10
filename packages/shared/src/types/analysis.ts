export interface RecoveryAgentOutput {
  readiness: "high" | "moderate" | "low" | "rest";
  summary: string;
  flags: string[];
  recommendation: string;
  confidence: number;
}

export interface DailyAnalysis {
  id: string;
  athleteId: string;
  analysisDate: string;
  readinessScore: number;
  hrvTrend: string | null;
  // Loosely typed like PrescribedWorkout.agentOutput: computed by
  // trainingQuality.ts (backend-only — not imported here to avoid the
  // shared package depending on an app), consumers narrow/cast as needed.
  trainingQuality: Record<string, unknown> | null;
  agentOutput: RecoveryAgentOutput;
  modelUsed: string | null;
}
