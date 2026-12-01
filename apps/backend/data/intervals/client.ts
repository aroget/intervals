/**
 * Intervals.icu API client.
 * Docs: https://forum.intervals.icu/t/api/609
 *
 * Required env vars:
 *   INTERVALS_ATHLETE_ID   - athlete id (e.g. "i12345")
 *   INTERVALS_API_KEY      - API key from Settings → API Access
 */

import { convertIntervalsPaceToMinKm } from "../../utils/converter.js";

const BASE_URL = "https://intervals.icu/api/v1";

function getCredentials() {
  const athleteId = process.env.INTERVALS_ATHLETE_ID;
  const apiKey = process.env.INTERVALS_API_KEY;
  if (!athleteId || !apiKey) {
    throw new Error("INTERVALS_ATHLETE_ID and INTERVALS_API_KEY must be set");
  }
  return { athleteId, apiKey };
}

function authHeader(apiKey: string): string {
  return "Basic " + Buffer.from(`API_KEY:${apiKey}`).toString("base64");
}

export class IntervalsApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
  ) {
    super(`Intervals.icu API error ${status}: ${body}`);
    this.name = "IntervalsApiError";
  }
}

async function request<T>(path: string): Promise<T> {
  const { apiKey } = getCredentials();
  const response = await fetch(`${BASE_URL}${path}`, {
    headers: {
      Authorization: authHeader(apiKey),
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) {
    throw new IntervalsApiError(response.status, await response.text());
  }

  return response.json() as Promise<T>;
}

async function postRequest<T>(path: string, body: unknown): Promise<T> {
  const { apiKey } = getCredentials();
  const response = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: {
      Authorization: authHeader(apiKey),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new IntervalsApiError(response.status, await response.text());
  }

  return response.json() as Promise<T>;
}

async function sendRequest<T>(
  method: "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T | null> {
  const { apiKey } = getCredentials();
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: authHeader(apiKey),
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw new IntervalsApiError(response.status, await response.text());
  }
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : null;
}

const SPORT_TYPE_MAP: Record<string, string> = {
  run: "Run",
  bike: "Ride",
  swim: "Swim",
  strength: "WeightTraining",
};

export interface IntervalsEvent {
  // Intervals returns numeric ids; callers persisting to TEXT must String() it.
  id: string | number;
  start_date_local: string;
  name: string;
  type: string;
  description?: string;
}

export interface WorkoutEventParams {
  name: string;
  sport: string;
  durationMin: number;
  description: string;
  date: string; // YYYY-MM-DD
  /** Stable id used to de-duplicate pushes (e.g. `coach:{athlete}:{date}`). */
  externalId?: string;
}

export function buildWorkoutEventPayload(p: WorkoutEventParams): Record<string, unknown> {
  const type = SPORT_TYPE_MAP[p.sport] ?? "Workout";
  const startLocal = `${p.date}T07:00:00`;
  const endLocal = new Date(
    new Date(`${p.date}T07:00:00`).getTime() + p.durationMin * 60 * 1000,
  )
    .toISOString()
    .replace("Z", "");
  return {
    category: "WORKOUT",
    start_date_local: startLocal,
    end_date_local: endLocal,
    type,
    name: p.name,
    description: p.description,
    moving_time: p.durationMin * 60,
    ...(p.externalId ? { external_id: p.externalId } : {}),
  };
}

/** Create a planned workout event on the Intervals.icu calendar. */
export async function createWorkoutEvent(p: WorkoutEventParams): Promise<IntervalsEvent> {
  const { athleteId } = getCredentials();
  return postRequest<IntervalsEvent>(`/athlete/${athleteId}/events`, buildWorkoutEventPayload(p));
}

/** Update an existing calendar event in place. */
export async function updateWorkoutEvent(eventId: string, p: WorkoutEventParams): Promise<IntervalsEvent> {
  const { athleteId } = getCredentials();
  return (await sendRequest<IntervalsEvent>(
    "PUT",
    `/athlete/${athleteId}/events/${eventId}`,
    buildWorkoutEventPayload(p),
  )) as IntervalsEvent;
}

export async function deleteWorkoutEvent(eventId: string): Promise<void> {
  const { athleteId } = getCredentials();
  await sendRequest<unknown>("DELETE", `/athlete/${athleteId}/events/${eventId}`);
}

export interface IntervalsCalendarEvent {
  id: number | string;
  category: string;
  start_date_local: string;
  name: string;
  /** Intervals activity type (Run, Ride, ...); may be absent on non-workout events. */
  type?: string | null;
  external_id?: string | null;
  paired_activity_id?: number | string | null;
  /** Exclusive end of a multi-day event (the day after the last day). */
  end_date_local?: string | null;
  description?: string | null;
}

/** Calendar events in a date range (all categories). */
export async function fetchEvents(oldest: string, newest: string): Promise<IntervalsCalendarEvent[]> {
  const { athleteId } = getCredentials();
  return request<IntervalsCalendarEvent[]>(
    `/athlete/${athleteId}/events?oldest=${oldest}&newest=${newest}`,
  );
}

/** Find a calendar event on `date` by our own external_id (de-duplication). */
export async function findEventByExternalId(date: string, externalId: string): Promise<IntervalsEvent | null> {
  const events = await fetchEvents(date, date);
  const hit = events.find((e) => e.external_id === externalId);
  return hit ? { id: hit.id, start_date_local: hit.start_date_local, name: hit.name, type: "" } : null;
}

export interface IntervalsWellness {
  id: string; // date string YYYY-MM-DD
  ctl: number | null;
  atl: number | null;
  rampRate: number | null;
  ctlLoad: number | null;
  atlLoad: number | null;
  sportInfo: unknown;
  updated: string;
  hrv: number | null;
  hrvScore: number | null;
  restingHR: number | null;
  hrvSDNN: number | null;
  menstrualPhase: string | null;
  menstrualPhasePredicted: string | null;
  weight: number | null;
  fatigue: number | null;
  mood: number | null;
  sleepSecs: number | null; // seconds (Intervals.icu field name; NOT sleepTime)
  sleepQuality: number | null;
  sleepScore: number | null;
  bio: string | null;
  soreness: number | null;
  injury: boolean | null;
  standing: number | null;
  steps: number | null;
  spO2: number | null;
  systolic: number | null;
  diastolic: number | null;
  respiration: number | null;
}

export interface IntervalsActivity {
  id: string;
  start_date_local: string;
  name: string;
  type: string;
  moving_time: number;
  distance: number;
  total_elevation_gain: number;
  average_temp: number | null;
  average_heartrate: number | null;
  max_heartrate: number | null;
  average_watts: number | null;
  normalized_power: number | null;
  icu_training_load: number | null;
  icu_intensity: number | null;
  icu_atl: number | null;
  icu_ctl: number | null;
  icu_joules: number | null; // total energy (kJ)
  icu_average_watts: number | null; // Intervals' own average power (excludes zeros)
  gap: number | null; // Grade Adjusted Pace (m/s)
  decoupling: number | null; // aerobic decoupling (%)
  icu_rpe: number | null; // RPE 1–10 (Intervals.icu "feel" field)
  feel: number | null; // Intervals.icu 1–5 "feel" (separate from icu_rpe)
  session_rpe: number | null;
  icu_chat_id: number | string | null; // present when the activity has a chat thread
  paired_event_id: number | string | null; // calendar event this activity was paired to
  description: string | null;
  pace_load: number | null; // custom metric: pace * duration
  hr_load: number | null; // custom metric: avg_hr * duration
  power_load: number | null; // custom metric: avg_power * duration
  icu_efficiency_factor: number | null; // custom metric: power_load / pace_load
}

export interface IntervalsActivityInterval {
  id: number;
  type: string; // "WORK" | "RECOVERY"
  start_index: number;
  end_index: number;
  start_time: number;
  end_time: number;
  moving_time: number;
  elapsed_time: number;
  distance: number | null;
  average_speed: number | null;
  gap: number | null;
  average_heartrate: number | null;
  min_heartrate: number | null;
  max_heartrate: number | null;
  average_cadence: number | null;
  min_cadence: number | null;
  max_cadence: number | null;
  average_watts: number | null;
  max_watts: number | null;
  weighted_average_watts: number | null;
  intensity: number | null;
  zone: number | null;
  average_stride: number | null;
  RunCadence: number | null;
  average_respiration: number | null;
  total_elevation_gain: number | null;
  average_gradient: number | null;
  average_temp: number | null;
  group_id: string | null;
  label: string | null;
}

export interface IntervalsActivityIntervals {
  id: string; // activity ID
  analyzed: string; // ISO timestamp
  icu_intervals: IntervalsActivityInterval[];
  icu_groups?: unknown[]; // Not using groups for now
}

export interface IntervalsActivityStream {
  type: string;
  name: string | null;
  data: number[];
}

export type IntervalsActivityStreams = IntervalsActivityStream[];

/** Fetch wellness entries for a date range (inclusive) */
export async function fetchWellness(
  oldest: string,
  newest: string,
): Promise<IntervalsWellness[]> {
  const { athleteId } = getCredentials();
  return request<IntervalsWellness[]>(
    `/athlete/${athleteId}/wellness?oldest=${oldest}&newest=${newest}`,
  );
}

/** Fetch activities for a date range */
export async function fetchActivities(
  oldest: string,
  newest: string,
): Promise<IntervalsActivity[]> {
  const { athleteId } = getCredentials();
  return request<IntervalsActivity[]>(
    `/athlete/${athleteId}/activities?oldest=${oldest}&newest=${newest}&cols=id,start_date_local,name,type,moving_time,distance,total_elevation_gain,average_heartrate,max_heartrate,average_watts,normalized_power,icu_training_load,icu_intensity,icu_atl,icu_ctl,icu_joules,icu_average_watts,gap,decoupling,icu_rpe,pace_load,hr_load,power_load,icu_efficiency_factor,average_temp,feel,session_rpe,icu_chat_id,paired_event_id,description`,
  );
}

/** Fetch a single activity by ID */
export async function fetchActivity(
  activityId: string,
): Promise<IntervalsActivity> {
  return request<IntervalsActivity>(`/activity/${activityId}`);
}

/** Fetch a single athlete record */
export async function fetchAthlete(): Promise<Record<string, unknown>> {
  const { athleteId } = getCredentials();
  return request<Record<string, unknown>>(`/athlete/${athleteId}`);
}

/** Fetch intervals for a specific activity */
export async function fetchActivityIntervals(
  activityId: string,
): Promise<IntervalsActivityIntervals> {
  return request<IntervalsActivityIntervals>(
    `/activity/${activityId}/intervals`,
  );
}

/** Fetch streams (time-series data) for a specific activity */
export async function fetchActivityStreams(
  activityId: string,
): Promise<IntervalsActivityStreams> {
  return request<IntervalsActivityStreams>(
    `/activity/${activityId}/streams-ext`,
  );
}

/** Extract training thresholds and physical stats from an Intervals.icu athlete record */
export function extractThresholds(athlete: Record<string, any>): {
  ftp: number | null;
  runningThresholdPace: string | null;
  lthr: number | null;
  maxHrCycling: number | null;
  maxHrRunning: number | null;
  weightKg: number | null;
} {
  const cycling = athlete.sportSettings?.find(
    ({ types }: { types: string[] }) => types.includes("Ride"),
  );
  const running = athlete.sportSettings?.find(
    ({ types }: { types: string[] }) => types.includes("Run"),
  );

  const ftp = cycling?.ftp ?? null;
  const runningThresholdPace = running?.threshold_pace
    ? convertIntervalsPaceToMinKm(running?.threshold_pace)
    : null;

  // LTHR: prefer cycling value, fall back to running (same physiological threshold)
  const lthr = cycling?.lthr ?? running?.lthr ?? null;
  const maxHrCycling = cycling?.max_hr ?? null;
  const maxHrRunning = running?.max_hr ?? null;
  // weight in kg from athlete root (Intervals.icu stores in kg)
  const weightKg =
    typeof athlete.icu_weight === "number" ? athlete.icu_weight : null;

  return {
    ftp,
    runningThresholdPace,
    lthr,
    maxHrCycling,
    maxHrRunning,
    weightKg,
  };
}
