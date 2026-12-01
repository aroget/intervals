/**
 * Read-only view of the current chat thread for the Coach agent (daily
 * prescription, replan, regenerate, ad-hoc generate): the rolling summary and
 * the most recent messages. Without it, anything merely discussed in a thread
 * (planned race week, travel, "keep Thursday easy") would be invisible to the
 * planner.
 *
 * Never writes: unlike getThreadContext (chat/contextWindow.ts) this does not
 * fold the rolling summary, so the daily cron can't mutate chat state. The
 * athlete notebook is added separately by buildAthleteContext.
 *
 * Called by: agents/planning/athleteContext.ts. Reads:
 * athlete_profiles.active_chat_thread_id, chat_threads.rolling_summary,
 * chat_messages.
 */
import { db } from "../../db/client.js";

const MAX_RECENT_MESSAGES = 16;
const MAX_MESSAGE_CHARS = 600;

export async function loadChatTail(athleteId: string): Promise<string | null> {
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

  return sections.length ? sections.join("\n\n") : null;
}
