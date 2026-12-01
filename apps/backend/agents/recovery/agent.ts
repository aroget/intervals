import { structured } from "../llm/adapter.js";
import {
  buildRecoverySystemPrompt,
  buildRecoveryUserPrompt,
} from "./prompt.js";
import { RecoveryOutputSchema, type RecoveryOutput } from "./schema.js";
import type { ComputedMetrics } from "../../types.js";
import type { RecoveryPattern } from "../../data/processors/recoveryPatterns.js";

/**
 * Recovery Analysis Agent — receives pre-computed metrics (never raw HRV/
 * activity numbers) and returns a structured readiness assessment.
 *
 * Called by: daily.ts, immediately before runCoachAgent (its output is the
 * `recovery` param every Coach Agent call takes). No other caller — this is
 * daily.ts-only, not exposed as a chat tool or its own route.
 * Reads/writes nothing itself — same contract as coach/agent.ts.
 */
export interface YesterdayActivity {
  sport: string | null;
  durationSecs: number | null;
  tss: number | null;
  intensityFactor: number | null;
  avgHr: number | null;
}

export async function runRecoveryAgent(
  metrics: ComputedMetrics,
  today: string = new Date().toISOString().slice(0, 10),
  yesterdayActivity?: YesterdayActivity | null,
  coachingNotes?: string | null,
  recoveryPatterns?: RecoveryPattern[],
): Promise<RecoveryOutput> {
  return structured(
    [
      { role: "system", content: buildRecoverySystemPrompt() },
      {
        role: "user",
        content: buildRecoveryUserPrompt(
          metrics,
          today,
          yesterdayActivity,
          coachingNotes,
          recoveryPatterns,
        ),
      },
    ],
    RecoveryOutputSchema,
    { temperature: 0.2, label: "recovery" },
  );
}
