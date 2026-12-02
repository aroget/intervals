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

export async function loadFtpTestSettings(athleteId: string): Promise<{ lastTestOn: string | null; everyBlocks: number }> {
  const { data, error } = await db.from("athlete_settings").select("last_ftp_test_on, ftp_test_every_blocks").eq("athlete_id", athleteId).maybeSingle();
  // Defaults when there is no row, or the migration (table/columns) is not applied yet; this is not a safety setting.
  if (error || !data) return { lastTestOn: null, everyBlocks: 3 };
  return { lastTestOn: (data.last_ftp_test_on as string | null) ?? null, everyBlocks: Number(data.ftp_test_every_blocks ?? 3) };
}
