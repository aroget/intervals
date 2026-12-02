// apps/backend/agents/review/weekBoundaryRunner.ts
// Glue: real deps for runBoundary. Reads/writes only week_reviews (plus the read-only loaders).
import { db } from "../../db/client.js";
import { loadProfile } from "../../db/loaders.js";
import { loadAthleteSettings } from "../../settings/loadSettings.js";
import { isMissingTableError } from "../../settings/missingTable.js";
import { thresholdValue } from "../../settings/thresholds.js";
import { loadWeekInput } from "./reviewDeps.js";
import { runBoundary, type BoundaryDeps, type BoundaryResult } from "./weekBoundary.js";

export function realBoundaryDeps(athleteId: string): BoundaryDeps {
  return {
    async loadProfile() {
      const p = await loadProfile(athleteId);
      return { cycleStartDate: p.cycleStartDate ?? null, timezone: p.timezone ?? null };
    },
    async loadThresholds() {
      const s = await loadAthleteSettings(athleteId);
      return { lookbackWeeks: thresholdValue("review.lookback_weeks", s), finalizeAfterDays: thresholdValue("review.finalize_after_days", s) };
    },
    async loadExisting() {
      const { data, error } = await db
        .from("week_reviews")
        .select("week_start, cycle_start_date, finalized_at, superseded_at")
        .eq("athlete_id", athleteId);
      if (error) {
        if (isMissingTableError(error as { code?: string; message?: string })) return "table_missing";
        throw new Error("week_reviews load");
      }
      return (data ?? []).map((r: Record<string, string | null>) => ({
        weekStart: r.week_start as string,
        cycleStartDate: r.cycle_start_date as string,
        finalizedAt: r.finalized_at,
        supersededAt: r.superseded_at,
      }));
    },
    loadWeek: (week, today) => loadWeekInput(athleteId, week, today),
    async upsert(row) {
      const { error } = await db.from("week_reviews").upsert(row, { onConflict: "athlete_id,week_start" });
      if (error) throw new Error("week_reviews upsert");
    },
    async supersede(weekStarts, now) {
      const { error } = await db
        .from("week_reviews")
        .update({ superseded_at: now.toISOString() })
        .eq("athlete_id", athleteId)
        .in("week_start", weekStarts)
        .is("finalized_at", null);
      if (error) throw new Error("week_reviews supersede");
    },
  };
}

export async function runWeekBoundary(athleteId: string, now: Date = new Date()): Promise<BoundaryResult> {
  return runBoundary(realBoundaryDeps(athleteId), athleteId, now);
}
