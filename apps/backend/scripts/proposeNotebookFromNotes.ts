// One-off: turn the legacy `note` memories (saved by the old saveMemory tool) into proposed notebook items.
//   pnpm seed:notebook-from-notes --out <file.json>      print + save proposals (writes nothing to the database)
//   pnpm seed:notebook-from-notes --apply <file.json>    add the (hand-edited) proposals through the notebook write path
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { db } from "../db/client.js";
import { loadProfile } from "../db/loaders.js";
import { structured } from "../agents/llm/adapter.js";
import { NOTEBOOK_VOCABULARY } from "../agents/notebook/extractor.js";
import { applyNotebookOps } from "../agents/notebook/store.js";
import { todayFor } from "../utils/dates.js";

const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");
const arg = (name: string) => process.argv[process.argv.indexOf(name) + 1];
const Output = z.object({ items: z.array(z.record(z.string(), z.unknown())).max(40) });

if (process.argv.includes("--apply")) {
  const items = JSON.parse(readFileSync(arg("--apply"), "utf8")) as Record<string, unknown>[];
  const r = await applyNotebookOps(athleteId, items.map((item) => ({ op: "add", item: { ...item, source: "ui" } })), { actor: "athlete_ui" });
  console.log(`applied ${r.applied.length}, rejected ${r.rejected.length} (${r.rejected.map((x) => x.reason).join(", ")}), failed ${r.failed.length}`);
  process.exit(0);
}

const out = arg("--out");
if (!out) throw new Error("usage: --out <file.json> | --apply <file.json>");
const profile = await loadProfile(athleteId);
const today = todayFor(profile.timezone ?? "UTC");
const { data: notes, error } = await db.from("agent_memories").select("content, created_at").eq("athlete_id", athleteId).eq("memory_type", "note").order("created_at", { ascending: true });
if (error) throw new Error(error.message);

const proposals: Record<string, unknown>[] = [];
for (let i = 0; i < (notes ?? []).length; i += 20) {
  const batch = (notes ?? []).slice(i, i + 20).map((n) => `[saved ${String(n.created_at).slice(0, 10)}] ${n.content}`).join("\n");
  const r = await structured(
    [
      {
        role: "system",
        content: `Convert durable facts about an athlete (saved by an earlier assistant) into structured notebook items. Output {"items":[...]} only. Today is ${today}.
${NOTEBOOK_VOCABULARY}
Skip anything already expired (dated windows that ended before today), duplicates, and trivia. Resolve relative dates against the saved date. Never invent dates.`,
      },
      { role: "user", content: batch },
    ],
    Output,
    { label: "seed-notes" },
  );
  proposals.push(...r.items);
}
writeFileSync(out, JSON.stringify(proposals, null, 2));
console.log(`${notes?.length ?? 0} notes → ${proposals.length} proposed items written to ${out}. Review/edit the file, then run with --apply.`);
process.exit(0);
