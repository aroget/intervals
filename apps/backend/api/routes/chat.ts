import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { runChatAgentStreaming } from "../../agents/chat/agent.js";
import { getOrCreateActiveThread, startNewThread } from "../../agents/chat/threads.js";
import { db } from "../../db/client.js";
import { runExtractionForThread } from "../../agents/notebook/extractionRunner.js";

const chat = new Hono();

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
      await runChatAgentStreaming(
        {
          athleteId: thread.athlete_id as string,
          athleteName: (profile?.name as string) ?? "Athlete",
          athleteGoals: (profile?.goals as string) ?? "",
          coachingNotes: (profile?.coaching_notes as string | null) ?? null,
          threadId,
          userMessage: body.message,
          attachment: body.attachment,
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
