// One-off: imports activities and wellness older than what is already stored (Intervals.icu → Supabase).
// Only fetches dates strictly before the oldest stored row of each kind, so existing rows are never overwritten.
// Usage: pnpm tsx scripts/importHistory.ts --from=2025-01-01 [--apply]
import "dotenv/config";
import { db } from "../db/client.js";
import { fetchActivities, fetchWellness } from "../data/intervals/client.js";
import { toActivityRow, toWellnessRow } from "../data/intervals/mapper.js";
import { addDays, isIsoDate } from "../utils/dates.js";

const apply = process.argv.includes("--apply");
const from = process.argv.find((a) => a.startsWith("--from="))?.slice(7);
if (!from || !isIsoDate(from)) throw new Error("--from=YYYY-MM-DD is required");
const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");

async function oldest(table: "activities" | "wellness_logs", col: string): Promise<string> {
  const { data, error } = await db
    .from(table)
    .select(col)
    .eq("athlete_id", athleteId)
    .order(col, { ascending: true })
    .limit(1);
  if (error) throw new Error(error.message);
  const v = (data?.[0] as unknown as Record<string, string> | undefined)?.[col];
  if (!v) throw new Error(`${table} is empty; use the normal sync`);
  return v;
}

const actOldest = await oldest("activities", "activity_date");
const wellOldest = await oldest("wellness_logs", "log_date");
const actTo = addDays(actOldest, -1);
const wellTo = addDays(wellOldest, -1);
console.log(`stored since: activities ${actOldest}, wellness ${wellOldest}`);

const acts = from <= actTo ? await fetchActivities(from, actTo) : [];
const well = from <= wellTo ? await fetchWellness(from, wellTo) : [];
console.log(`Intervals has ${acts.length} activities (${from} → ${actTo}) and ${well.length} wellness days (${from} → ${wellTo}) to import`);
const sports = new Map<string, number>();
for (const a of acts) sports.set(a.type ?? "?", (sports.get(a.type ?? "?") ?? 0) + 1);
console.log("activity types:", [...sports.entries()].map(([k, v]) => `${k}:${v}`).join(", ") || "none");

if (!apply) {
  console.log("dry run — re-run with --apply to write");
  process.exit(0);
}
if (acts.length) {
  const { error } = await db.from("activities").upsert(acts.map((a) => toActivityRow(a, athleteId)), { onConflict: "intervals_id", ignoreDuplicates: true });
  if (error) throw new Error(`activities: ${error.message}`);
}
if (well.length) {
  const { error } = await db.from("wellness_logs").upsert(well.map((w) => toWellnessRow(w, athleteId)), { onConflict: "athlete_id,log_date", ignoreDuplicates: true });
  if (error) throw new Error(`wellness: ${error.message}`);
}
console.log("imported. Activity intervals/streams are not fetched here; run it separately if wanted.");
process.exit(0);
