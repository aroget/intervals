// apps/backend/settings/loadSettings.ts
import { db } from "../db/client.js";
import { DEFAULT_SETTINGS, thresholdValue, type AthleteSettings, type Level, type ThresholdKey } from "./thresholds.js";

const LEVELS: Level[] = ["beginner", "intermediate", "advanced"];

export async function loadAthleteSettings(athleteId: string): Promise<AthleteSettings> {
  const { data, error } = await db.from("athlete_settings").select("level, overrides, calibration").eq("athlete_id", athleteId).maybeSingle();
  // Missing row or missing table (migration not applied yet): behave as defaults.
  if (error || !data) return DEFAULT_SETTINGS;
  return {
    level: LEVELS.includes(data.level as Level) ? (data.level as Level) : "intermediate",
    overrides: (data.overrides ?? {}) as AthleteSettings["overrides"],
    calibration: (data.calibration ?? {}) as AthleteSettings["calibration"],
  };
}

export async function getThreshold(athleteId: string, key: ThresholdKey): Promise<number> {
  return thresholdValue(key, await loadAthleteSettings(athleteId));
}
