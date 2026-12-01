// apps/backend/scripts/checkPhase2Schema.ts
// Verifies the Phase 2 migration was applied. Read-only: selects one row per column.
// (The unique index cannot be checked through PostgREST; the migration's own pre-check covers it.)
import "dotenv/config";
import { db } from "../db/client.js";

const CHECKS: [string, string][] = [
  ["chat_threads", "extraction_lease_until"],
  ["athlete_settings", "calendar_ignore_names"],
  ["calendar_event_links", "athlete_id"],
  ["calendar_event_links", "provider"],
  ["calendar_event_links", "provider_event_id"],
  ["calendar_event_links", "category"],
  ["calendar_event_links", "state"],
  ["calendar_event_links", "notebook_id"],
  ["calendar_event_links", "fingerprint"],
  ["calendar_event_links", "meta"],
];

let missing = 0;
for (const [table, column] of CHECKS) {
  const { error } = await db.from(table).select(column).limit(1);
  if (error) {
    missing++;
    console.log(`MISSING ${table}.${column}: ${error.message}`);
  } else {
    console.log(`ok      ${table}.${column}`);
  }
}
console.log(missing ? `\n${missing} column(s) missing — apply the migration.` : "\nAll Phase 2 columns present.");
process.exit(missing ? 1 : 0);
