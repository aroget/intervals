// apps/backend/agents/recovery/fallback.ts
// Pure: the recovery stand-in when the recovery LLM fails. Conservative (no hard intensity) and never stored, so a later run retries.
import type { RecoveryOutput } from "./schema.js";

export function fallbackRecovery(): RecoveryOutput {
  return {
    readiness: "low", confidence: 0, flags: ["recovery analysis unavailable"],
    summary: "The recovery analysis is unavailable right now, so today is planned conservatively.",
    yesterdayImpact: "Not assessed (analysis unavailable).",
    trainingImplication: "No hard intensity today until the analysis is available again.",
    recommendation: "Prescribe an easy session within the day's limits.",
  };
}
