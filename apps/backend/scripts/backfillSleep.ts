// Fills wellness_logs.sleep_hours / sleep_quality from the stored raw_data (no re-sync needed).
// Usage: pnpm tsx scripts/backfillSleep.ts [--apply]
import "dotenv/config";
import { db } from "../db/client.js";
import { sleepFromRaw } from "../data/intervals/mapper.js";

const apply = process.argv.includes("--apply");
const { data, error } = await db
  .from("wellness_logs")
  .select("id, log_date, raw_data")
  .is("sleep_hours", null);
if (error) throw new Error(error.message);

let updated = 0;
let skipped = 0;
for (const row of data ?? []) {
  const s = sleepFromRaw((row.raw_data ?? {}) as Record<string, number | null>);
  if (s.sleep_hours == null && s.sleep_quality == null) {
    skipped++;
    continue;
  }
  if (apply) {
    const { error: upErr } = await db.from("wellness_logs").update(s).eq("id", row.id);
    if (upErr) throw new Error(upErr.message);
  }
  updated++;
}
console.log(`${apply ? "updated" : "would update"} ${updated} rows, skipped ${skipped} (no sleep data)`);
process.exit(0);
