/**
 * Read-only view of what the athlete has told / agreed with the chat coach,
 * for the Coach agent (daily prescription, regenerate, ad-hoc generate).
 * Without this the two agents share only DB rows the chat explicitly writes
 * (prescribed_workouts via regenerateWorkout) — anything merely discussed in
 * a thread (planned race week, travel, "keep Thursday easy") was invisible
 * to the planner.
 *
 * Never writes: unlike getThreadContext (contextWindow.ts) this does not fold
 * the rolling summary, so the daily cron can't mutate chat state.
 *
 * Also reads the athlete notebook (interim, until the planner consumes
 * effects in Phase 3b).
 *
 * Called by: agents/daily.ts, agents/tools/regenerateWorkout.ts,
 * api/routes/workout.ts. Reads: athlete_profiles.active_chat_thread_id,
 * chat_threads.rolling_summary, chat_messages, agent_memories.
 */
import { db } from "../../db/client.js";
import { loadNotebook } from "../notebook/store.js";
import { renderNotebookBlock } from "./notebookContext.js";

const MAX_RECENT_MESSAGES = 16;
const MAX_MESSAGE_CHARS = 600;
const MAX_NOTES = 10;

export async function loadConversationContext(
  athleteId: string,
): Promise<string | null> {
  const sections: string[] = [];

  const { data: profile } = await db
    .from("athlete_profiles")
    .select("active_chat_thread_id")
    .eq("athlete_id", athleteId)
    .maybeSingle();
  const threadId = (profile?.active_chat_thread_id as string | null) ?? null;

  if (threadId) {
    const { data: thread } = await db
      .from("chat_threads")
      .select("rolling_summary")
      .eq("id", threadId)
      .maybeSingle();
    const summary = thread?.rolling_summary as string | null | undefined;
    if (summary) sections.push(`Earlier in the current conversation (summary):\n${summary}`);

    const { data: recent } = await db
      .from("chat_messages")
      .select("role, content")
      .eq("thread_id", threadId)
      .in("role", ["user", "assistant"])
      .order("created_at", { ascending: false })
      .limit(MAX_RECENT_MESSAGES);
    if (recent?.length) {
      const lines = (recent as { role: string; content: string }[])
        .reverse()
        .map((m) => {
          const text =
            m.content.length > MAX_MESSAGE_CHARS
              ? `${m.content.slice(0, MAX_MESSAGE_CHARS)}…`
              : m.content;
          return `${m.role === "user" ? "Athlete" : "Coach"}: ${text}`;
        });
      sections.push(`Most recent messages:\n${lines.join("\n")}`);
    }
  }

  const { data: notes } = await db
    .from("agent_memories")
    .select("content, created_at")
    .eq("athlete_id", athleteId)
    .eq("memory_type", "note")
    .order("created_at", { ascending: false })
    .limit(MAX_NOTES);
  if (notes?.length) {
    sections.push(
      `Durable facts the athlete shared:\n${(notes as { content: string; created_at: string }[])
        .map((n) => `- (${n.created_at.slice(0, 10)}) ${n.content}`)
        .join("\n")}`,
    );
  }

  try {
    const items = await loadNotebook(athleteId);
    if (items.length) {
      sections.push(renderNotebookBlock(items, "ATHLETE NOTEBOOK (current facts the athlete has shared — respect them when prescribing):"));
    }
  } catch {
    // The notebook table may not exist yet; the planner must still run.
  }

  return sections.length ? sections.join("\n\n") : null;
}
