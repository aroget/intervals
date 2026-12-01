// Links already-pushed Intervals.icu workout events to prescribed_workouts rows
// (sets provider/provider_event_id/committed_at). Unmatched events are only reported — never deleted.
// Usage: pnpm tsx scripts/linkPushedEvents.ts [--apply]
import "dotenv/config";
import { db } from "../db/client.js";
import { fetchEvents } from "../data/intervals/client.js";
import { matchEventsToPrescriptions } from "../data/intervals/eventLinker.js";
import { loadPrescribedWorkouts } from "../db/loaders.js";

const apply = process.argv.includes("--apply");
const athleteId = process.env.INTERVALS_ATHLETE_ID!;

const all = await loadPrescribedWorkouts(athleteId, {});
const unlinked = all.filter((r) => !r.providerEventId && r.sport && r.intensity && r.durationMin != null);
if (!unlinked.length) {
  console.log("Nothing to link.");
  process.exit(0);
}
const oldest = unlinked[0].workoutDate;
const newest = unlinked[unlinked.length - 1].workoutDate;
const events = await fetchEvents(oldest, newest);

const { matches, fallbackMatches, unmatchedEvents, unmatchedDates } = matchEventsToPrescriptions(
  events,
  unlinked.map((r) => ({ workoutDate: r.workoutDate, sport: r.sport!, intensity: r.intensity!, durationMin: r.durationMin! })),
);

console.log(`${events.length} calendar events fetched (${oldest}→${newest})`);
console.log(`matched ${matches.length} (name ${matches.length - fallbackMatches.length}, fallback ${fallbackMatches.length}) | prescriptions without an event ${unmatchedDates.length} | workout events without a prescription ${unmatchedEvents.length}`);
for (const e of unmatchedEvents.slice(0, 20)) console.log(`  unlinked event ${e.id} ${e.start_date_local.slice(0, 10)} "${e.name}"`);

// Fallback (non-name) matches are the risky ones: list each so they can be eyeballed before --apply.
for (const f of fallbackMatches) {
  const ev = events.find((e) => String(e.id) === String(f.eventId));
  const rx = unlinked.find((r) => r.workoutDate === f.date);
  console.log(
    `  fallback ${f.date} event ${f.eventId} "${ev?.name ?? "?"}" -> ${rx?.sport}/${rx?.intensity}/${rx?.durationMin}min`,
  );
}

if (apply) {
  for (const m of matches) {
    const { error } = await db
      .from("prescribed_workouts")
      .update({ provider: "intervals", provider_event_id: m.eventId, committed_at: `${m.date}T07:00:00Z` })
      .eq("athlete_id", athleteId)
      .eq("workout_date", m.date)
      .is("provider_event_id", null);
    if (error) throw new Error(error.message);
  }
  console.log(`linked ${matches.length} rows`);
} else {
  console.log("dry run — re-run with --apply to write");
}
process.exit(0);
