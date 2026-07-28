/**
 * Hard gate on whether the athlete has been managing current load well enough
 * to justify progressing toward a goal milestone. "Behind pace → push harder"
 * is only ever consulted if this gate passes — it is never blended against
 * how far behind the athlete is. If it fails, any "increase" signal is capped
 * to "hold", full stop.
 */
import type { ComputedMetrics } from "../../types.js";
import type { WeeklyComplianceReport } from "./weeklyCompliance.js";

export interface LoadGateResult {
  passed: boolean;
  reasons: string[];
}

const MIN_COMPLIANCE_RATE = 70;

/** Mean of `.complianceRate` across the given weeks, or 0 if there are none. */
function avgComplianceRate(weeks: WeeklyComplianceReport[]): number {
  if (!weeks.length) return 0;
  return (
    weeks.reduce((sum, w) => sum + w.complianceRate, 0) / weeks.length
  );
}

export function evaluateLoadGate(params: {
  blockComplianceSoFar: WeeklyComplianceReport[];
  hrvTrend: ComputedMetrics["hrvTrend"];
  recoveryFlags: string[];
  isRecoveryWeek: boolean;
}): LoadGateResult {
  const { blockComplianceSoFar, hrvTrend, recoveryFlags, isRecoveryWeek } =
    params;

  const compliance = avgComplianceRate(blockComplianceSoFar);
  const reasons: string[] = [];

  if (compliance < MIN_COMPLIANCE_RATE) {
    reasons.push(
      `Average compliance ${Math.round(compliance)}% is below the ${MIN_COMPLIANCE_RATE}% threshold`,
    );
  }
  if (hrvTrend === "declining") {
    reasons.push("HRV trend is declining");
  }
  if (recoveryFlags.length > 0) {
    reasons.push(`Active recovery flags: ${recoveryFlags.join(", ")}`);
  }
  if (isRecoveryWeek) {
    reasons.push("Currently in the recovery week");
  }

  return { passed: reasons.length === 0, reasons };
}
