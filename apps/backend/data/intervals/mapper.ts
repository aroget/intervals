/**
 * Centralized mappers for transforming Intervals.icu API data to/from database rows.
 * Single source of truth for all field transformations.
 */
import type { IntervalsActivity, IntervalsWellness } from "./client.js";
import type {
  Activity,
  WellnessLog,
  PrescribedWorkout,
  DailyAnalysis,
} from "../../types.js";
import type { EnrichedInterval } from "./processor.js";
import { normalizeSport } from "@intervals/shared/validators";

/** Map Intervals.icu activity API response → database row (snake_case) */
export function toActivityRow(a: IntervalsActivity, athleteId: string) {
  return {
    athlete_id: athleteId,
    intervals_id: a.id,
    activity_date: a.start_date_local.slice(0, 10),
    sport: normalizeSport(a.type),
    name: a.name,
    duration_secs: a.moving_time,
    distance_m: a.distance,
    tss: a.icu_training_load,
    intensity_factor: a.icu_intensity,
    atl: a.icu_atl,
    ctl: a.icu_ctl,
    joules: a.icu_joules,
    avg_hr: a.average_heartrate,
    max_hr: a.max_heartrate,
    avg_power: a.icu_average_watts ?? a.average_watts,
    normalized_power: a.normalized_power,
    gap: a.gap,
    decoupling: a.decoupling,
    elevation_m: a.total_elevation_gain,
    average_temp: a.average_temp,
    pace_load: a.pace_load,
    hr_load: a.hr_load,
    power_load: a.power_load,
    efficiency_factor: a.icu_efficiency_factor,
    rpe: a.icu_rpe,
    feel: a.feel ?? null,
    session_rpe: a.session_rpe ?? null,
    icu_chat_id: a.icu_chat_id != null ? String(a.icu_chat_id) : null,
    paired_event_id: a.paired_event_id != null ? String(a.paired_event_id) : null,
    notes: a.description ?? null,
    raw_data: a,
  };
}

/** Map database row (snake_case) → Activity type (camelCase) */
export function fromActivityRow(r: any): Activity {
  return {
    id: r.id,
    athleteId: r.athlete_id,
    intervalsId: r.intervals_id,
    activityDate: r.activity_date,
    sport: r.sport,
    name: r.name,
    durationSecs: r.duration_secs,
    distanceM: r.distance_m,
    tss: r.tss,
    intensityFactor: r.intensity_factor,
    atl: r.atl ?? null,
    ctl: r.ctl ?? null,
    avgHr: r.avg_hr,
    maxHr: r.max_hr,
    avgPower: r.avg_power,
    normalizedPower: r.normalized_power,
    joules: r.joules ?? null,
    gap: r.gap ?? null,
    decoupling: r.decoupling ?? null,
    elevationM: r.elevation_m,
    notes: r.notes,
    average_temp: r.average_temp ?? null,
    rpe: r.rpe ?? null,
    feel: r.feel ?? null,
    sessionRpe: r.session_rpe ?? null,
    icuChatId: r.icu_chat_id ?? null,
    pairedEventId: r.paired_event_id ?? null,
    athleteComments: r.athlete_comments ?? null,
    sessionType: r.session_type ?? null,
    executionTag: r.execution_tag ?? null,
    reflectionNote: r.reflection_note ?? null,
    paceLoad: r.pace_load ?? null,
    hrLoad: r.hr_load ?? null,
    powerLoad: r.power_load ?? null,
    efficiencyFactor: r.efficiency_factor ?? null,
  };
}

/** Map database row (snake_case) → PrescribedWorkout type (camelCase) */
export function fromPrescribedWorkoutRow(r: any): PrescribedWorkout {
  return {
    id: r.id,
    athleteId: r.athlete_id,
    workoutDate: r.workout_date,
    sport: r.sport ?? null,
    durationMin: r.duration_min ?? null,
    intensity: r.intensity ?? null,
    sessionType: r.session_type ?? null,
    energySystem: r.energy_system ?? null,
    hadDeviationFlag: r.had_deviation_flag ?? false,
    deviationSeverity: r.deviation_severity ?? null,
    structure: r.structure ?? null,
    rationale: r.rationale ?? null,
    agentOutput: r.agent_output ?? null,
    modelUsed: r.model_used ?? null,
    completed: r.completed ?? false,
    providerEventId: r.provider_event_id ?? null,
    committedAt: r.committed_at ?? null,
    athleteConfirmedAt: r.athlete_confirmed_at ?? null,
    adaptedReason: r.adapted_reason ?? null,
    source: r.source ?? null,
    providerSyncPending: r.provider_sync_pending ?? false,
    decisionTrace: r.decision_trace ?? null,
  };
}

/** Map database row (snake_case) → DailyAnalysis type (camelCase) */
export function fromDailyAnalysisRow(r: any): DailyAnalysis {
  return {
    id: r.id,
    athleteId: r.athlete_id,
    analysisDate: r.analysis_date,
    readinessScore: r.readiness_score,
    hrvTrend: r.hrv_trend ?? null,
    trainingQuality: r.training_quality ?? null,
    agentOutput: r.agent_output,
    modelUsed: r.model_used ?? null,
  };
}

/** Sleep fields from an Intervals.icu wellness payload (also used by the backfill script). */
export function sleepFromRaw(raw: {
  sleepSecs?: number | null;
  sleepQuality?: number | null;
}): { sleep_hours: number | null; sleep_quality: string | null } {
  const secs = raw.sleepSecs;
  return {
    sleep_hours: secs ? Math.round((secs / 3600) * 10) / 10 : null,
    sleep_quality: raw.sleepQuality != null ? String(raw.sleepQuality) : null,
  };
}

/** Map Intervals.icu wellness API response → database row (snake_case) */
export function toWellnessRow(e: IntervalsWellness, athleteId: string) {
  return {
    athlete_id: athleteId,
    log_date: e.id,
    hrv: e.hrv,
    hrv_score: e.hrvScore,
    rhr: e.restingHR,
    sleep_score: e.sleepScore,
    ...sleepFromRaw(e),
    raw_source: "intervals.icu",
    raw_data: e,
  };
}

/** Map database row (snake_case) → WellnessLog type (camelCase) */
export function fromWellnessRow(r: any): WellnessLog {
  return {
    id: r.id,
    athleteId: r.athlete_id,
    logDate: r.log_date,
    hrv: r.hrv,
    hrvScore: r.hrv_score,
    rhr: r.rhr,
    sleepScore: r.sleep_score,
    sleepHours: r.sleep_hours,
    sleepQuality: r.sleep_quality,
  };
}

/** Map EnrichedInterval → database row (snake_case) */
export function toIntervalRow(interval: EnrichedInterval, activityId: string) {
  return {
    activity_id: activityId,
    intervals_icu_id: interval.id,
    start_index: interval.start_index,
    end_index: interval.end_index,
    start_time: interval.start_time,
    end_time: interval.end_time,
    moving_time: interval.moving_time,
    elapsed_time: interval.elapsed_time,
    interval_type: interval.type,
    distance: interval.distance,
    average_speed: interval.average_speed,
    gap: interval.gap,
    average_heartrate: interval.average_heartrate,
    min_heartrate: interval.min_heartrate,
    max_heartrate: interval.max_heartrate,
    average_cadence: interval.average_cadence,
    average_stride: interval.average_stride,
    run_cadence: interval.RunCadence,
    avg_vertical_oscillation: interval.avg_vertical_oscillation,
    avg_ground_contact_time: interval.avg_ground_contact_time,
    avg_vertical_ratio: interval.avg_vertical_ratio,
    average_watts: interval.average_watts,
    weighted_average_watts: interval.weighted_average_watts,
    max_watts: interval.max_watts,
    intensity: interval.intensity,
    zone: interval.zone,
    label: interval.label,
    decoupling: interval.decoupling,
  };
}

/** Map database row (snake_case) → EnrichedInterval (camelCase) */
export function fromIntervalRow(r: any): EnrichedInterval {
  return {
    id: r.intervals_icu_id,
    type: r.interval_type,
    start_index: r.start_index,
    end_index: r.end_index,
    start_time: r.start_time ?? r.start_index, // Fallback to index if time not stored
    end_time: r.end_time ?? r.end_index,
    moving_time: r.moving_time,
    elapsed_time: r.elapsed_time,
    distance: r.distance,
    average_speed: r.average_speed,
    gap: r.gap ?? null,
    average_heartrate: r.average_heartrate,
    min_heartrate: r.min_heartrate ?? null,
    max_heartrate: r.max_heartrate ?? null,
    average_cadence: r.average_cadence,
    min_cadence: null, // Not stored
    max_cadence: null, // Not stored
    average_watts: r.average_watts,
    max_watts: r.max_watts ?? null,
    weighted_average_watts: r.weighted_average_watts,
    intensity: r.intensity,
    zone: r.zone,
    average_stride: r.average_stride,
    RunCadence: r.run_cadence,
    average_respiration: null, // Not stored
    total_elevation_gain: null, // Not stored
    average_gradient: null, // Not stored
    average_temp: null, // Not stored
    group_id: null, // Not stored
    label: r.label ?? null,
    avg_vertical_oscillation: r.avg_vertical_oscillation,
    avg_ground_contact_time: r.avg_ground_contact_time,
    avg_vertical_ratio: r.avg_vertical_ratio,
    decoupling: r.decoupling,
  };
}
