import { db } from "./client.js";
import type {
  Activity,
  AthleteProfile,
  WellnessLog,
  PrescribedWorkout,
} from "../types.js";
import type { EnrichedInterval } from "../data/intervals/processor.js";
import {
  fromActivityRow,
  fromWellnessRow,
  fromIntervalRow,
  fromPrescribedWorkoutRow,
} from "../data/intervals/mapper.js";

export async function loadProfile(athleteId: string): Promise<AthleteProfile> {
  const { data, error } = await db
    .from("athlete_profiles")
    .select("*")
    .eq("athlete_id", athleteId)
    .single();
  if (error || !data)
    throw new Error(
      `No athlete profile found for ${athleteId}: ${error?.message ?? "no data"} (code: ${error?.code})`,
    );
  return {
    id: data.id,
    athleteId: data.athlete_id,
    name: data.name,
    goals: data.goals,
    trainingPhilosophy: data.training_philosophy,
    disciplines: data.disciplines ?? [],
    weeklyMaxHours: data.weekly_max_hours ?? {},
    preferredMetrics: data.preferred_metrics ?? [],
    cycleStartDate: data.cycle_start_date,
    coachingNotes: data.coaching_notes ?? null,
    preferredTheme:
      (data.preferred_theme as "light" | "dark" | "system") ?? "system",
    ftp: data.ftp ?? null,
    runningThresholdPace: data.running_threshold_pace ?? null,
    lthr: data.lthr ?? null,
    maxHrCycling: data.max_hr_cycling ?? null,
    maxHrRunning: data.max_hr_running ?? null,
    weightKg: data.weight_kg ?? null,
  };
}

/**
 * Load wellness logs for an athlete.
 * @param asOf  Reference date (YYYY-MM-DD). Defaults to today. Used to compute `since = asOf - daysBack`.
 */
export async function loadWellness(
  athleteId: string,
  daysBack: number,
  asOf?: string,
): Promise<WellnessLog[]> {
  const since = asOf ? new Date(asOf) : new Date();
  since.setDate(since.getDate() - daysBack);
  const { data } = await db
    .from("wellness_logs")
    .select("*")
    .eq("athlete_id", athleteId)
    .gte("log_date", since.toISOString().slice(0, 10))
    .order("log_date", { ascending: true });
  return (data ?? []).map((r: any) => fromWellnessRow(r));
}

/**
 * Load activities for an athlete.
 * @param asOf  Reference date (YYYY-MM-DD). Defaults to today. Used to compute `since = asOf - daysBack`.
 */
export async function loadActivities(
  athleteId: string,
  daysBack: number,
  asOf?: string,
): Promise<Activity[]> {
  const since = asOf ? new Date(asOf) : new Date();
  since.setDate(since.getDate() - daysBack);
  const { data } = await db
    .from("activities")
    .select("*")
    .eq("athlete_id", athleteId)
    .gte("activity_date", since.toISOString().slice(0, 10))
    .order("activity_date", { ascending: true });
  return (data ?? []).map((r: any) => fromActivityRow(r));
}

/**
 * Load prescribed workouts for an athlete — the single source of truth for
 * every consumer (chat context, tools, compliance analysis, block summaries)
 * so nobody hand-rolls a `.select(...)` column list that's missing fields
 * (e.g. `structure`/`rationale`) another consumer already needs.
 *
 * @param opts.from  Earliest workout_date to include (YYYY-MM-DD), inclusive.
 * @param opts.to    Latest workout_date to include (YYYY-MM-DD), inclusive.
 * @param opts.daysBack  Alternative to `from`: look back this many days from
 *                       `opts.asOf` (or today). Ignored if `from` is given.
 * @param opts.asOf  Reference date for `daysBack`. Defaults to today.
 */
export async function loadPrescribedWorkouts(
  athleteId: string,
  opts: { from?: string; to?: string; daysBack?: number; asOf?: string } = {},
): Promise<PrescribedWorkout[]> {
  const { from, to, daysBack, asOf } = opts;

  let query = db.from("prescribed_workouts").select("*").eq("athlete_id", athleteId);

  if (from) {
    query = query.gte("workout_date", from);
  } else if (daysBack != null) {
    const since = asOf ? new Date(asOf) : new Date();
    since.setDate(since.getDate() - daysBack);
    query = query.gte("workout_date", since.toISOString().slice(0, 10));
  }
  if (to) query = query.lte("workout_date", to);

  const { data, error } = await query.order("workout_date", {
    ascending: true,
  });
  if (error) throw new Error(error.message);

  return ((data ?? []) as Record<string, unknown>[]).map(
    fromPrescribedWorkoutRow,
  );
}

/**
 * Load intervals for a specific activity.
 * Returns empty array if no intervals found.
 */
/**
 * Load all intervals for an activity, ordered by start time.
 * Returns empty array if no intervals found or on error (graceful fallback).
 * 
 * @param activityId - UUID of the activity
 * @returns Array of enriched intervals with sport-specific metrics
 */
export async function loadActivityIntervals(
  activityId: string,
): Promise<EnrichedInterval[]> {
  const { data, error } = await db
    .from("activity_intervals")
    .select("*")
    .eq("activity_id", activityId)
    .order("start_index", { ascending: true });
  
  if (error) {
    console.error(`Failed to load intervals for ${activityId}:`, error.message);
    return []; // Graceful fallback
  }
  
  return (data ?? []).map((r: any) => fromIntervalRow(r));
}
