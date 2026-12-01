// apps/backend/scripts/checkPhase0Schema.ts
// Verifies the Phase 0 migration was applied. Read-only: selects one row per column.
import "dotenv/config";
import { db } from "../db/client.js";

const CHECKS: [string, string][] = [
  ["activities", "feel"],
  ["activities", "session_rpe"],
  ["activities", "icu_chat_id"],
  ["activities", "paired_event_id"],
  ["prescribed_workouts", "provider"],
  ["prescribed_workouts", "provider_event_id"],
  ["prescribed_workouts", "committed_at"],
  ["prescribed_workouts", "provider_sync_pending"],
  ["athlete_profiles", "timezone"],
  ["pending_actions", "expires_at"],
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
console.log(missing ? `\n${missing} column(s) missing — apply the migration.` : "\nAll Phase 0 columns present.");
process.exit(missing ? 1 : 0);
