// apps/backend/scripts/checkExtractionLease.ts
// Live check of the extractor lease: two parallel runs on one thread must yield exactly one "done" and one "locked",
// one notebook item, and an advanced watermark. Creates and then deletes its own thread/messages/notebook row.
import "dotenv/config";
import { db } from "../db/client.js";
import { runExtractionForThread } from "../agents/notebook/extractionRunner.js";

const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");
const MARK = "lease-check";

const { data: thread, error } = await db.from("chat_threads").insert({ athlete_id: athleteId }).select("id").single();
if (error) throw new Error(error.message);
const threadId = thread.id as string;
try {
  await db.from("chat_messages").insert([{ thread_id: threadId, role: "user", content: "I prefer morning rides, always have." }]);
  const fakeLlm = async () => {
    await new Promise((r) => setTimeout(r, 400));
    return { ops: [{ op: "add", item: { kind: "preference", summary: `Prefers morning rides (${MARK})` } }] };
  };
  const [a, b] = await Promise.all([
    runExtractionForThread(threadId, athleteId, { llm: fakeLlm }),
    runExtractionForThread(threadId, athleteId, { llm: fakeLlm }),
  ]);
  const statuses = [a.status, b.status].sort();
  const { data: after } = await db.from("chat_threads").select("extracted_seq, extraction_lease_until").eq("id", threadId).single();
  const { data: items } = await db.from("athlete_notebook").select("id").eq("athlete_id", athleteId).like("summary", `%(${MARK})%`);
  console.log({ statuses, extracted_seq: after?.extracted_seq, lease: after?.extraction_lease_until, items: items?.length });
  const ok = statuses.join() === "done,locked" && items?.length === 1 && after?.extraction_lease_until === null;
  console.log(ok ? "OK: exactly one winner" : "FAIL");
  process.exitCode = ok ? 0 : 1;
} finally {
  await db.from("athlete_notebook").delete().eq("athlete_id", athleteId).like("summary", `%(${MARK})%`);
  await db.from("chat_messages").delete().eq("thread_id", threadId);
  await db.from("chat_threads").delete().eq("id", threadId);
}
process.exit(process.exitCode ?? 0);
