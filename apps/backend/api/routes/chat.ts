import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { runChatAgentStreaming } from "../../agents/chat/agent.js";
import { getOrCreateActiveThread, startNewThread } from "../../agents/chat/threads.js";
import { db } from "../../db/client.js";
import { detectSymptoms } from "../../agents/safety/symptoms.js";
import { stopItem } from "../../agents/safety/redFlags.js";
import { stopNotice } from "../../agents/safety/stopNotice.js";
import { replaceTodayForStop } from "../../agents/safety/stopRxRunner.js";
import { applyNotebookOps } from "../../agents/notebook/store.js";
import { loadProfile } from "../../db/loaders.js";
import { todayFor } from "../../utils/dates.js";
import { runExtractionForThread } from "../../agents/notebook/extractionRunner.js";

const chat = new Hono();

const CHECKIN_NOTE =
  "The athlete may have mentioned a possible symptom. Ask one brief, calm check-in question about it. Do not diagnose and do not alarm.";

const StartThreadSchema = z.object({ athleteId: z.string() });

const MAX_CSV_CHARS = 100_000;
const MAX_IMAGE_DATA_CHARS = 7_000_000; // ~5MB raw file as base64

const AttachmentSchema = z
  .object({
    type: z.enum(["image", "csv"]),
    name: z.string().max(255),
    data: z.string(), // data URL for image, raw text for csv
  })
  .refine(
    (a) =>
      a.type === "csv"
        ? a.data.length <= MAX_CSV_CHARS
        : a.data.length <= MAX_IMAGE_DATA_CHARS,
    { message: "Attachment too large" },
  );

const MessageSchema = z
  .object({
    message: z.string().max(4000),
    attachment: AttachmentSchema.optional(),
  })
  .refine((v) => v.message.trim().length > 0 || v.attachment, {
    message: "message or attachment required",
  });

/**
 * GET /chat/threads/active?athleteId=... — resolve (or create) the
 * athlete's current active thread and hydrate its history in one call.
 * This is the normal way a chat UI should open — no thread list needed.
 */
chat.get("/threads/active", async (c) => {
  const athleteId = c.req.query("athleteId");
  if (!athleteId) return c.json({ error: "athleteId is required" }, 400);

  try {
    const result = await getOrCreateActiveThread(athleteId);
    return c.json(result);
  } catch (err) {
    return c.json({ error: String(err) }, 500);
  }
});

/**
 * POST /chat/threads — start a brand-new thread and make it the athlete's
 * active one ("clear context"). The previous thread and its messages are
 * NOT deleted — they're just no longer where new messages go.
 */
chat.post("/threads", async (c) => {
  const body = StartThreadSchema.parse(await c.req.json());

  try {
    const threadId = await startNewThread(body.athleteId);
    return c.json({ threadId });
  } catch (err) {
    return c.json({ error: String(err) }, 500);
  }
});

/** POST /chat/threads/:threadId/messages — send a message (streams SSE) */
chat.post("/threads/:threadId/messages", async (c) => {
  const threadId = c.req.param("threadId");
  const body = MessageSchema.parse(await c.req.json());

  // Fetch thread + athlete profile
  const { data: thread, error: threadErr } = await db
    .from("chat_threads")
    .select("athlete_id")
    .eq("id", threadId)
    .single();

  if (threadErr || !thread) return c.json({ error: "Thread not found" }, 404);

  const { data: profile } = await db
    .from("athlete_profiles")
    .select("name, goals, coaching_notes")
    .eq("athlete_id", thread.athlete_id as string)
    .single();

  return streamSSE(c, async (stream) => {
    try {
      const symptom = detectSymptoms(body.message);
      if (symptom.level === "stop") {
        // Deterministic stop: pause intensity, tell the athlete plainly, and do not call the LLM.
        const tz = await loadProfile(thread.athlete_id as string).then((p) => p.timezone ?? "UTC").catch(() => "UTC");
        // applyNotebookOps does not throw on a failed insert: inspect the result, and only claim a pause that exists.
        const today = todayFor(tz, new Date());
        const opsResult = await applyNotebookOps(thread.athlete_id as string, [{ op: "add", item: stopItem(today) }], { actor: "system" }).catch((e) => {
          console.warn("[chat] stop item not written:", e instanceof Error ? e.name : "error");
          return null;
        });
        if (opsResult) {
          console.log(`[chat] stop item: applied ${opsResult.applied.length}, rejected [${opsResult.rejected.map((r) => r.reason).join(",")}], failed ${opsResult.failed.length}`);
        }
        // Replace today's workout before the notice is written, so the notice says what really happened.
        const replaced = await replaceTodayForStop(thread.athlete_id as string, today);
        console.log(`[chat] stop replacement: ${replaced}`);
        const notice = stopNotice(opsResult, replaced);
        await stream.writeSSE({ data: JSON.stringify({ type: "chunk", text: notice }) });
        const { error: persistErr } = await db.from("chat_messages").insert([
          { thread_id: threadId, role: "user", content: body.message },
          { thread_id: threadId, role: "assistant", content: notice },
        ]);
        if (persistErr) console.warn("[chat] stop messages not persisted:", persistErr.message);
        await db.from("chat_threads").update({ updated_at: new Date().toISOString() }).eq("id", threadId);
        await stream.writeSSE({ data: JSON.stringify({ type: "done" }) });
        return;
      }
      await runChatAgentStreaming(
        {
          athleteId: thread.athlete_id as string,
          athleteName: (profile?.name as string) ?? "Athlete",
          athleteGoals: (profile?.goals as string) ?? "",
          coachingNotes: (profile?.coaching_notes as string | null) ?? null,
          threadId,
          userMessage: body.message,
          attachment: body.attachment,
          safetyNote: symptom.level === "checkin" ? CHECKIN_NOTE : undefined,
        },
        async (chunk) => {
          await stream.writeSSE({
            data: JSON.stringify({ type: "chunk", text: chunk }),
          });
        },
        async (text) => {
          await stream.writeSSE({
            data: JSON.stringify({ type: "status", text }),
          });
        },
        async (items) => {
          await stream.writeSSE({
            data: JSON.stringify({ type: "action_items", items }),
          });
        },
      );
      await stream.writeSSE({ data: JSON.stringify({ type: "done" }) });
      // The reply is complete (the client clears `loading` on "done"); capture facts afterwards.
      await runExtractionForThread(threadId, thread.athlete_id as string).catch((e) =>
        console.warn("[chat] extraction skipped:", e instanceof Error ? e.message : String(e)),
      );
    } catch (err) {
      await stream.writeSSE({
        data: JSON.stringify({ type: "error", message: String(err) }),
      });
    }
  });
});

/** GET /chat/threads/:threadId/messages — get thread history */
chat.get("/threads/:threadId/messages", async (c) => {
  const threadId = c.req.param("threadId");
  const { data, error } = await db
    .from("chat_messages")
    .select("id, role, content, created_at")
    .eq("thread_id", threadId)
    .order("created_at", { ascending: true });

  if (error) return c.json({ error: error.message }, 500);
  return c.json({ messages: data });
});

export default chat;
