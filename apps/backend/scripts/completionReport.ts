// apps/backend/scripts/completionReport.ts
// Read-only: how many prescribed workouts were committed and done (paired / unpaired / not done).
// Usage: pnpm report:completion [--days N]
import "dotenv/config";
import { db } from "../db/client.js";
import { loadProfile } from "../db/loaders.js";
import { classifyCompletion, completionRates, type CompletionResult } from "../data/processors/completion.js";
import { excusedDates } from "../agents/notebook/effects.js";
import { loadNotebook } from "../agents/notebook/store.js";
import { addDays, todayFor } from "../utils/dates.js";
import { adherenceRates, commitProfile } from "../data/processors/adherence.js";
import { loadProgressInputs } from "../agents/progression/progressData.js";

const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");
const daysArg = process.argv.indexOf("--days");
const days = daysArg > -1 ? Number(process.argv[daysArg + 1]) : 90;

const profile = await loadProfile(athleteId);
const today = todayFor(profile.timezone ?? "UTC", new Date());
const from = addDays(today, -days);

const { data: rx, error: rxErr } = await db
  .from("prescribed_workouts")
  .select("workout_date, sport, intensity, duration_min, provider_event_id, committed_at")
  .eq("athlete_id", athleteId)
  .gte("workout_date", from)
  .lte("workout_date", today)
  .neq("intensity", "rest");
if (rxErr) throw new Error(rxErr.message);

const { data: acts, error: actErr } = await db
  .from("activities")
  .select("activity_date, name, paired_event_id, duration_secs")
  .eq("athlete_id", athleteId)
  .gte("activity_date", from);
if (actErr) throw new Error(actErr.message);

let excused = new Set<string>();
try {
  excused = excusedDates(await loadNotebook(athleteId, { includeInactiveSince: from }), from, today);
} catch (e) {
  const msg = e instanceof Error ? e.message : String(e);
  if (!/athlete_notebook|does not exist|PGRST205/.test(msg)) throw e;
  console.log("(notebook not available yet — no excused days applied)");
}

const byDate = new Map<string, { name: string | null; pairedEventId: string | null; durationSecs: number | null }[]>();
for (const a of acts ?? []) {
  const list = byDate.get(a.activity_date) ?? [];
  list.push({ name: a.name, pairedEventId: a.paired_event_id, durationSecs: a.duration_secs });
  byDate.set(a.activity_date, list);
}

const rows: { date: string; r: CompletionResult }[] = [];
for (const p of rx ?? []) {
  const r = classifyCompletion(
    { workoutDate: p.workout_date, sport: p.sport, intensity: p.intensity, durationMin: p.duration_min, providerEventId: p.provider_event_id, committedAt: p.committed_at },
    byDate.get(p.workout_date) ?? [],
    { today, excused: excused.has(p.workout_date) },
  );
  rows.push({ date: p.workout_date, r });
}

const rates = completionRates(rows.map((x) => x.r));
console.log(`${from} → ${today} (${days} days), non-rest prescriptions`);
console.log(rates);
console.log("inferredCommits (name match, never linked to an Intervals event):", rates.inferredCommits);
console.log("commitRate:", rates.commitRate === null ? "n/a" : rates.commitRate.toFixed(2), "| completionGivenCommit:", rates.completionGivenCommit === null ? "n/a" : rates.completionGivenCommit.toFixed(2));
const unpaired = rows.filter((x) => x.r.state === "done_unpaired").sort((a, b) => a.date.localeCompare(b.date));
console.log(`\ndone_unpaired (done, but Intervals did not pair — off target): ${unpaired.length}`);
for (const u of unpaired) console.log(`  ${u.date}  ${u.r.activityName}  durationRatio=${u.r.durationRatio?.toFixed(2) ?? "n/a"}${u.r.inferredCommit ? "  [inferred commit]" : ""}`);

// Adherence (independent of push): classifyDay over the same prescriptions and activities, plus the weekday commit profile.
const progress = await loadProgressInputs(athleteId, today);
console.log("\nadherence (last 90 days, independent of push):", adherenceRates(progress.results));
console.log("weekday commit profile (1=Mon..7=Sun):");
for (const p of commitProfile(progress.results)) console.log(`  ${p.weekday}  rate=${p.rate === null ? "n/a" : p.rate.toFixed(2)}  done=${p.done}/${p.prescribed}  medianMin=${p.medianMin ?? "n/a"}  p80Min=${p.p80Min ?? "n/a"}`);
process.exit(0);
