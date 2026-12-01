// apps/backend/settings/loadSettings.ts
import { db } from "../db/client.js";
import { isMissingTableError } from "./missingTable.js";
import { DEFAULT_SETTINGS, thresholdValue, type AthleteSettings, type Level, type ThresholdKey } from "./thresholds.js";

const LEVELS: Level[] = ["beginner", "intermediate", "advanced"];

export async function loadAthleteSettings(athleteId: string): Promise<AthleteSettings> {
  const { data, error } = await db.from("athlete_settings").select("level, overrides, calibration").eq("athlete_id", athleteId).maybeSingle();
  // Missing table (migration not applied yet) or no row: behave as defaults. Any other error must not silently
  // loosen tightened safety overrides, so it propagates.
  if (error && !isMissingTableError(error)) throw new Error(`loadAthleteSettings failed: ${error.message}`);
  if (error || !data) return { ...DEFAULT_SETTINGS, overrides: {}, calibration: {} };
  return {
    level: LEVELS.includes(data.level as Level) ? (data.level as Level) : "intermediate",
    overrides: (data.overrides ?? {}) as AthleteSettings["overrides"],
    calibration: (data.calibration ?? {}) as AthleteSettings["calibration"],
  };
}

export async function getThreshold(athleteId: string, key: ThresholdKey): Promise<number> {
  return thresholdValue(key, await loadAthleteSettings(athleteId));
}
