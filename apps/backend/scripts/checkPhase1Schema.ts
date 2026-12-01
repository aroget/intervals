// apps/backend/scripts/checkPhase1Schema.ts
// Verifies the Phase 1 migration was applied. Read-only: selects one row per column.
import "dotenv/config";
import { db } from "../db/client.js";

const CHECKS: [string, string][] = [
  ["athlete_notebook", "id"],
  ["athlete_notebook", "kind"],
  ["athlete_notebook", "effects"],
  ["athlete_notebook", "subtype"],
  ["athlete_notebook", "severity"],
  ["athlete_notebook", "source_thread_id"],
  ["athlete_settings", "level"],
  ["athlete_settings", "overrides"],
  ["athlete_settings", "calibration"],
  ["chat_messages", "seq"],
  ["chat_messages", "kind"],
  ["chat_messages", "meta"],
  ["chat_threads", "extracted_seq"],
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
console.log(missing ? `\n${missing} column(s) missing — apply the migration.` : "\nAll Phase 1 columns present.");
process.exit(missing ? 1 : 0);
