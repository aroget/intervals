// Deletes duplicate chat_summary rows in agent_memories: keeps the newest row per thread_id.
// Rows without a thread_id are never touched. Dry run by default.
// Usage: pnpm tsx scripts/dedupeChatSummaries.ts [--apply]
import "dotenv/config";
import { db } from "../db/client.js";

const apply = process.argv.includes("--apply");
const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");

type Row = { id: string; created_at: string; content: string; metadata: { thread_id?: string; message_count?: number } | null };
const rows: Row[] = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await db
    .from("agent_memories")
    .select("id, created_at, content, metadata")
    .eq("athlete_id", athleteId)
    .eq("memory_type", "chat_summary")
    .order("created_at", { ascending: false })
    .range(from, from + 999);
  if (error) throw new Error(error.message);
  rows.push(...(data as Row[]));
  if ((data?.length ?? 0) < 1000) break;
}

const byThread = new Map<string, Row[]>();
let noThread = 0;
for (const r of rows) {
  const t = r.metadata?.thread_id;
  if (!t) {
    noThread++;
    continue;
  }
  byThread.set(t, [...(byThread.get(t) ?? []), r]);
}

const toDelete: string[] = [];
for (const [t, list] of byThread) {
  if (list.length < 2) continue;
  const [keep, ...dupes] = list; // newest first
  const counts = list.map((r) => r.metadata?.message_count ?? 0);
  const identical = dupes.filter((d) => d.content === keep.content).length;
  console.log(
    `thread ${t.slice(0, 8)}: ${list.length} rows | message_count ${Math.min(...counts)}..${Math.max(...counts)} | keep newest ${keep.created_at} (count ${keep.metadata?.message_count}) | ${identical}/${dupes.length} identical content to kept`,
  );
  toDelete.push(...dupes.map((d) => d.id));
}
console.log(`${rows.length} chat_summary rows | ${byThread.size} threads | ${noThread} without thread_id (untouched) | ${apply ? "deleting" : "would delete"} ${toDelete.length}`);

if (apply) {
  for (let i = 0; i < toDelete.length; i += 100) {
    const { error } = await db.from("agent_memories").delete().in("id", toDelete.slice(i, i + 100));
    if (error) throw new Error(error.message);
  }
} else {
  console.log("dry run — re-run with --apply to delete");
}
process.exit(0);
