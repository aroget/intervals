/**
 * Sync pipeline: fetches data from Intervals.icu and upserts into Supabase.
 * Called by the GitHub Actions cron or `pnpm sync` manually.
 */
import "dotenv/config";
import { db } from "../../db/client.js";
import {
  fetchWellness,
  fetchActivities,
  fetchAthlete,
  fetchActivityIntervals,
  fetchActivityStreams,
  extractThresholds,
} from "../intervals/client.js";
import {
  toActivityRow,
  toWellnessRow,
  toIntervalRow,
} from "../intervals/mapper.js";
import { enrichIntervalsWithStreams } from "../intervals/processor.js";
import { normalizeSport } from "@intervals/shared/validators";
import { todayFor } from "../../utils/dates.js";

function toIso(daysAgo: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

const ATHLETE_ID = process.env.INTERVALS_ATHLETE_ID!;

export async function syncWellness(daysBack = 60): Promise<void> {
  const oldest = toIso(daysBack);
  const newest = toIso(0);
  console.log(`[sync] wellness ${oldest} → ${newest}`);

  const entries = await fetchWellness(oldest, newest);

  const rows = entries.map((e) => toWellnessRow(e, ATHLETE_ID));

  if (!rows.length) return;

  const { error } = await db.from("wellness_logs").upsert(rows, {
    onConflict: "athlete_id,log_date",
    ignoreDuplicates: false,
  });

  if (error) throw new Error(`wellness upsert failed: ${error.message}`);
  console.log(`[sync] upserted ${rows.length} wellness entries`);
}

export async function syncActivities(daysBack = 1): Promise<void> {
  const oldest = toIso(daysBack);
  const newest = toIso(0);
  console.log(`[sync] activities ${oldest} → ${newest}`);

  const entries = await fetchActivities(oldest, newest);

  const rows = entries.map((a) => toActivityRow(a, ATHLETE_ID));

  if (!rows.length) return;

  const { error } = await db.from("activities").upsert(rows, {
    onConflict: "intervals_id",
    ignoreDuplicates: false,
  });

  if (error) throw new Error(`activities upsert failed: ${error.message}`);
  console.log(`[sync] upserted ${rows.length} activities`);

  // Fetch intervals for each synced activity
  console.log(`[sync] fetching intervals for ${entries.length} activities...`);
  let intervalsProcessed = 0;
  let intervalsSkipped = 0;

  for (const entry of entries) {
    if (!entry.id) continue;

    try {
      const success = await syncActivityIntervals(entry.id, entry.type);
      if (success) intervalsProcessed++;
      else intervalsSkipped++;
    } catch (err) {
      console.error(`[sync] error syncing intervals for ${entry.id}:`, err);
    }
  }

  console.log(
    `[sync] intervals: ${intervalsProcessed} processed, ${intervalsSkipped} skipped`,
  );
}

/**
 * Sync intervals for a single activity.
 * Returns true if intervals were fetched/stored, false if skipped.
 */
async function syncActivityIntervals(
  intervalsId: string,
  activityType: string,
): Promise<boolean> {
  const sport = normalizeSport(activityType);

  // Check if already fetched
  const { data: existing } = await db
    .from("activity_intervals")
    .select("id")
    .eq("activity_id", intervalsId)
    .limit(1);

  // Use intervals_id from activities table to match
  const { data: activity } = await db
    .from("activities")
    .select("id")
    .eq("intervals_id", intervalsId)
    .single();

  if (!activity) {
    console.log(`[sync] no activity found for intervals_id ${intervalsId}`);
    return false;
  }

  // Check if already fetched using our internal activity_id
  const { data: existingCheck } = await db
    .from("activity_intervals")
    .select("id")
    .eq("activity_id", activity.id)
    .limit(1);

  if (existingCheck?.length) {
    return false; // Already have intervals
  }

  try {
    // Fetch intervals
    const intervalsData = await fetchActivityIntervals(intervalsId);

    if (!intervalsData.icu_intervals?.length) {
      console.log(`[sync] no intervals for ${intervalsId}`);
      return false;
    }

    // Fetch streams only for running
    let streams = null;
    if (sport === "run") {
      try {
        streams = await fetchActivityStreams(intervalsId);
      } catch (err: any) {
        if (!err.message?.includes("404")) {
          console.warn(`[sync] streams fetch failed for ${intervalsId}:`, err.message);
        }
      }
    }

    // Process and enrich intervals
    const enriched = enrichIntervalsWithStreams(
      intervalsData.icu_intervals,
      streams,
      sport,
    );

    // Convert to DB rows
    const intervalRows = enriched.map((interval) =>
      toIntervalRow(interval, activity.id),
    );

    // Insert intervals
    const { error } = await db.from("activity_intervals").insert(intervalRows);

    if (error) {
      console.error(`[sync] interval insert failed for ${intervalsId}:`, error.message);
      return false;
    }

    console.log(`[sync] stored ${intervalRows.length} intervals for ${intervalsId}`);
    return true;
  } catch (err: any) {
    if (err.message?.includes("404")) {
      // Activity not analyzed yet by Intervals.icu
      return false;
    }
    throw err;
  }
}

/**
 * @param opts.full  Sync the last 90 days instead of 1. Defaults to the
 *                    `--full` CLI flag when omitted, so direct `pnpm sync:full`
 *                    invocation keeps working — pass it explicitly when
 *                    calling runSync() from another module (e.g. dailyCycle.ts)
 *                    rather than relying on this process's argv.
 */
export async function runSync(opts: { full?: boolean } = {}): Promise<void> {
  const isFullSync = opts.full ?? process.argv.includes("--full");
  const daysBack = isFullSync ? 90 : 1;

  if (isFullSync) {
    console.log("[sync] 🔄 FULL SYNC MODE: syncing last 90 days");
  }

  // Verify a complete athlete profile exists before syncing.
  const { data: profile, error: profileError } = await db
    .from("athlete_profiles")
    .select("athlete_id, name")
    .eq("athlete_id", ATHLETE_ID)
    .single();

  if (profileError || !profile) {
    throw new Error(
      `No athlete profile found for ${ATHLETE_ID}.\n` +
        `Run \`pnpm setup\` first to create your profile.`,
    );
  }

  await Promise.all([
    syncWellness(isFullSync ? 90 : 60),
    syncActivities(daysBack),
    syncAthleteThresholds(),
  ]);
  console.log("[sync] complete");
}

/**
 * Best effort: when the FTP in Intervals moved by 2 W or more from the stored profile FTP, the athlete just tested
 * (or deliberately reviewed) it, so reset the test counter to today in the athlete's timezone. Never throws, never
 * fails the sync; a missing column/table (migration not applied) degrades silently. Logs the error class only.
 */
async function resetFtpTestDateIfFtpChanged(newFtp: number | null): Promise<void> {
  try {
    if (newFtp === null) return;
    const { data } = await db
      .from("athlete_profiles")
      .select("ftp, timezone")
      .eq("athlete_id", ATHLETE_ID)
      .maybeSingle();
    const stored = data?.ftp as number | null | undefined;
    if (stored === null || stored === undefined || Math.abs(newFtp - stored) < 2) return;
    const today = todayFor((data?.timezone as string | undefined) ?? "UTC", new Date());
    const { error } = await db
      .from("athlete_settings")
      .upsert({ athlete_id: ATHLETE_ID, last_ftp_test_on: today }, { onConflict: "athlete_id" });
    if (error) console.warn("[sync] ftp test date not recorded (schema or write error)");
    else console.log("[sync] FTP changed in Intervals: test date reset");
  } catch (err) {
    console.warn(`[sync] ftp test date reset skipped (${err instanceof Error ? err.name : "unknown"})`);
  }
}

/** Sync training thresholds and physical stats from Intervals.icu into the athlete profile */
async function syncAthleteThresholds(): Promise<void> {
  try {
    const athlete = await fetchAthlete();
    const {
      ftp,
      runningThresholdPace,
      lthr,
      maxHrCycling,
      maxHrRunning,
      weightKg,
    } = extractThresholds(athlete);

    // Must read the stored FTP before it is overwritten below.
    await resetFtpTestDateIfFtpChanged(ftp);

    const updates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (ftp !== null) updates.ftp = ftp;
    if (runningThresholdPace !== null)
      updates.running_threshold_pace = runningThresholdPace;
    if (lthr !== null) updates.lthr = lthr;
    if (maxHrCycling !== null) updates.max_hr_cycling = maxHrCycling;
    if (maxHrRunning !== null) updates.max_hr_running = maxHrRunning;
    if (weightKg !== null) updates.weight_kg = weightKg;

    if (Object.keys(updates).length > 1) {
      await db
        .from("athlete_profiles")
        .update(updates)
        .eq("athlete_id", ATHLETE_ID);
      console.log(
        `[sync] thresholds — FTP: ${ftp ?? "n/a"}W, LTHR: ${lthr ?? "n/a"}bpm, maxHR: ${maxHrCycling ?? "n/a"}/${maxHrRunning ?? "n/a"}, weight: ${weightKg ?? "n/a"}kg`,
      );
    } else {
      console.log("[sync] thresholds — none found in Intervals profile");
    }
  } catch (err) {
    // Non-fatal: if Intervals doesn't expose these fields, continue
    console.warn("[sync] thresholds sync skipped:", err);
  }
}

// Only run if this file is executed directly (not imported)
if (import.meta.url === `file://${process.argv[1]}`) {
  runSync({ full: process.argv.includes("--full") }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
