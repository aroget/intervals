// Fills activities.feel / session_rpe / icu_chat_id / paired_event_id / notes for rows older than the
// 90-day sync window, from Intervals.icu. Only touches those columns on rows that already exist.
// Usage: pnpm tsx scripts/backfillActivityFields.ts [--apply]
import "dotenv/config";
import { db } from "../db/client.js";
import { fetchActivities } from "../data/intervals/client.js";
import { toActivityRow } from "../data/intervals/mapper.js";

const apply = process.argv.includes("--apply");
const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");

const { data: existing, error } = await db
  .from("activities")
  .select("id, intervals_id, activity_date, feel, session_rpe, icu_chat_id, paired_event_id, notes")
  .eq("athlete_id", athleteId)
  .order("activity_date", { ascending: true });
if (error) throw new Error(error.message);
if (!existing?.length) {
  console.log("no activities stored");
  process.exit(0);
}

const byIntervalsId = new Map(existing.map((r) => [String(r.intervals_id), r]));
const oldest = existing[0].activity_date as string;
const newest = new Date().toISOString().slice(0, 10);
const entries = await fetchActivities(oldest, newest);

let changed = 0;
let unchanged = 0;
let notStored = 0;
for (const a of entries) {
  const row = byIntervalsId.get(String(a.id));
  if (!row) {
    notStored++;
    continue;
  }
  const m = toActivityRow(a, athleteId);
  const patch = {
    feel: m.feel,
    session_rpe: m.session_rpe,
    icu_chat_id: m.icu_chat_id,
    paired_event_id: m.paired_event_id,
    notes: m.notes,
  };
  const differs = (Object.keys(patch) as (keyof typeof patch)[]).some(
    (k) => (row[k] ?? null) !== (patch[k] ?? null),
  );
  if (!differs) {
    unchanged++;
    continue;
  }
  if (apply) {
    const { error: upErr } = await db.from("activities").update(patch).eq("id", row.id);
    if (upErr) throw new Error(upErr.message);
  }
  changed++;
}
console.log(
  `${oldest} → ${newest}: ${entries.length} fetched | ${apply ? "updated" : "would update"} ${changed} | already current ${unchanged} | not stored locally ${notStored}`,
);
if (!apply) console.log("dry run — re-run with --apply to write");
process.exit(0);
