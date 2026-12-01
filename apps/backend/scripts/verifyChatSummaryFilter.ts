// Confirms the jsonb containment filter used by summarizeThreadIfNeeded is valid PostgREST
// and reports how many chat_summary rows exist per thread (duplicates indicate the old bug).
import "dotenv/config";
import { db } from "../db/client.js";

const athleteId = process.env.INTERVALS_ATHLETE_ID!;
const { data, error } = await db
  .from("agent_memories")
  .select("id, metadata")
  .eq("athlete_id", athleteId)
  .eq("memory_type", "chat_summary");
if (error) throw new Error(error.message);

const perThread = new Map<string, number>();
for (const r of data ?? []) {
  const t = (r.metadata as { thread_id?: string } | null)?.thread_id ?? "?";
  perThread.set(t, (perThread.get(t) ?? 0) + 1);
}
console.log("chat_summary rows per thread:", [...perThread.entries()].map(([t, n]) => `${t.slice(0, 8)}:${n}`).join(", ") || "none");

const probe = await db
  .from("agent_memories")
  .select("id")
  .contains("metadata", { thread_id: "00000000-0000-0000-0000-000000000000" })
  .limit(1);
console.log(probe.error ? `contains() FAILED: ${probe.error.message}` : "contains() filter is valid");
process.exit(probe.error ? 1 : 0);
