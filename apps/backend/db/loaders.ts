import { db } from "./client.js";
import type {
  Activity,
  AthleteProfile,
  WellnessLog,
  PrescribedWorkout,
  DailyAnalysis,
} from "../types.js";
import type { EnrichedInterval } from "../data/intervals/processor.js";
import {
  fromActivityRow,
  fromWellnessRow,
  fromIntervalRow,
  fromPrescribedWorkoutRow,
  fromDailyAnalysisRow,
} from "../data/intervals/mapper.js";
import type { MilestoneRow } from "../data/processors/goalHealth.js";
import { todayFor } from "../utils/dates.js";

/**
 * The athlete's "today" (YYYY-MM-DD) in the profile timezone. Falls back to the UTC date
 * when the profile cannot be loaded, so a read-only route never fails just for the date.
 */
export async function loadAthleteToday(athleteId: string): Promise<string> {
  try {
    const { data } = await db
      .from("athlete_profiles")
      .select("timezone")
      .eq("athlete_id", athleteId)
      .single();
    return todayFor((data?.timezone as string | undefined) ?? "UTC", new Date());
  } catch {
    return todayFor("UTC", new Date());
  }
}

const GOAL_MILESTONE_COLUMNS =
  "id, athlete_id, metric_key, description, source_goal_text, baseline_value, baseline_date, target_value, target_date, status, checkpoints";

function fromGoalMilestoneRow(r: Record<string, unknown>): MilestoneRow {
  return {
    id: r.id as string,
    athleteId: r.athlete_id as string,
    metricKey: r.metric_key as MilestoneRow["metricKey"],
    description: r.description as string,
    sourceGoalText: r.source_goal_text as string | null,
    baselineValue: r.baseline_value as number,
    baselineDate: r.baseline_date as string,
    targetValue: r.target_value as number,
    targetDate: r.target_date as string,
    status: r.status as MilestoneRow["status"],
    checkpoints: (r.checkpoints as MilestoneRow["checkpoints"]) ?? [],
  };
}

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
    createdAt: data.created_at ?? null,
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
    timezone: (data.timezone as string | undefined) ?? "UTC",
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
  since.setUTCDate(since.getUTCDate() - daysBack);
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
  since.setUTCDate(since.getUTCDate() - daysBack);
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
    since.setUTCDate(since.getUTCDate() - daysBack);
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
 * Load daily analyses (Recovery Agent output + Training Quality Score) for
 * an athlete — the single source of truth for every consumer (chat context,
 * tools, daily.ts, blockSummary.ts, chart data), replacing what were ~9
 * independently-drifted `.select(...)` shapes against this table, one of
 * which had already silently dropped a field its siblings included.
 *
 * @param opts.from  Earliest analysis_date to include (YYYY-MM-DD), inclusive.
 * @param opts.to    Latest analysis_date to include (YYYY-MM-DD), inclusive.
 * @param opts.limit Max rows to return.
 * @param opts.ascending  Sort order. Defaults to false (most recent first) —
 *                         the common case for "recent history" reads; pass
 *                         true for trend calculations that want chronological order.
 */
export async function loadDailyAnalyses(
  athleteId: string,
  opts: {
    from?: string;
    to?: string;
    limit?: number;
    ascending?: boolean;
  } = {},
): Promise<DailyAnalysis[]> {
  let query = db.from("daily_analyses").select("*").eq("athlete_id", athleteId);

  if (opts.from) query = query.gte("analysis_date", opts.from);
  if (opts.to) query = query.lte("analysis_date", opts.to);

  query = query.order("analysis_date", { ascending: opts.ascending ?? false });
  if (opts.limit != null) query = query.limit(opts.limit);

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  return ((data ?? []) as Record<string, unknown>[]).map(fromDailyAnalysisRow);
}

/**
 * Load the single daily analysis for one exact date, or null if none exists.
 */
export async function loadDailyAnalysis(
  athleteId: string,
  date: string,
): Promise<DailyAnalysis | null> {
  const { data, error } = await db
    .from("daily_analyses")
    .select("*")
    .eq("athlete_id", athleteId)
    .eq("analysis_date", date)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? fromDailyAnalysisRow(data) : null;
}

/**
 * Load goal milestones for an athlete — the single source of truth for every
 * consumer (chat context, tools, the /goals route, daily.ts, blockSummary.ts).
 * Before this existed, the same full `.select(...)` + row→MilestoneRow
 * mapping block was copy-pasted verbatim across 4 files, plus 2 more with
 * their own narrower ad hoc variants.
 *
 * @param opts.status         Exact status to filter to (e.g. "active").
 * @param opts.excludeStatus  Status to exclude (e.g. "superseded"). Ignored
 *                            if `status` is also given.
 */
export async function loadGoalMilestones(
  athleteId: string,
  opts: {
    status?: MilestoneRow["status"];
    excludeStatus?: MilestoneRow["status"];
  } = {},
): Promise<MilestoneRow[]> {
  let query = db
    .from("goal_milestones")
    .select(GOAL_MILESTONE_COLUMNS)
    .eq("athlete_id", athleteId);

  if (opts.status) {
    query = query.eq("status", opts.status);
  } else if (opts.excludeStatus) {
    query = query.neq("status", opts.excludeStatus);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  return ((data ?? []) as Record<string, unknown>[]).map(fromGoalMilestoneRow);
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
