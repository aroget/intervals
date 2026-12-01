/**
 * Bounds how much conversation history gets sent to the LLM per turn,
 * independent of how long the thread has actually grown — otherwise every
 * turn resends the ENTIRE thread (linear cost per turn, quadratic across a
 * whole long-running conversation), which is exactly what letting threads
 * persist indefinitely (agents/chat/threads.ts) would silently turn into an
 * unbounded cost problem.
 *
 * Strategy: append-only, not sliding. Between folds, `recentMessages` only
 * ever GROWS (one more message each turn, nothing dropped from the front),
 * so it — plus everything before it in the prompt — stays a stable,
 * byte-identical prefix call to call. That matters because this app runs
 * through OpenRouter → DeepSeek, which caches automatically on a repeated
 * prefix (no special headers needed), but ONLY if the prefix is actually
 * unchanged; a continuously-sliding "last N messages" window (dropping the
 * oldest as it grows) would invalidate that cache on every single turn.
 * Once the un-summarized count exceeds MAX_WINDOW, the oldest messages are
 * folded into a rolling LLM-authored summary (chat_threads.rolling_summary)
 * in one batch — not every turn — collapsing back down to MIN_WINDOW.
 *
 * Distinct from summarizeThreadIfNeeded (agent.ts), which stores a
 * ONE-TIME thread summary into agent_memories for OTHER future threads to
 * find via semantic search — that's cross-session recall, this is
 * same-thread cost control. Both stay; they serve different purposes and
 * fire on different schedules.
 *
 * Called by: agents/chat/agent.ts (runChatAgentStreaming).
 * Reads/writes: chat_threads.rolling_summary / .summarized_message_count;
 * reads chat_messages (never writes it — that stays agent.ts's job).
 */
import { db } from "../../db/client.js";
import { chat } from "../llm/adapter.js";

/** Raw messages remaining right after a fold. */
const MIN_WINDOW = 8;
/** Fold once the un-summarized count exceeds this. */
const MAX_WINDOW = 20;

export interface ThreadMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

export interface ThreadContext {
  rollingSummary: string | null;
  recentMessages: ThreadMessage[];
  /** Total messages in the thread so far — for summarizeThreadIfNeeded's threshold check. */
  totalMessageCount: number;
}

export async function getThreadContext(threadId: string, opts: { notebookBlock?: string } = {}): Promise<ThreadContext> {
  const { data: thread, error: threadError } = await db
    .from("chat_threads")
    .select("rolling_summary, summarized_message_count")
    .eq("id", threadId)
    .single();
  if (threadError) throw new Error(threadError.message);

  let summarizedCount = (thread?.summarized_message_count as number) ?? 0;
  let rollingSummary = (thread?.rolling_summary as string | null) ?? null;

  const { count: totalCount, error: countError } = await db
    .from("chat_messages")
    .select("*", { count: "exact", head: true })
    .eq("thread_id", threadId);
  if (countError) throw new Error(countError.message);

  const total = totalCount ?? 0;
  const unsummarized = total - summarizedCount;

  if (unsummarized > MAX_WINDOW) {
    // Fold everything down to exactly MIN_WINDOW remaining — not a fixed
    // chunk — so a burst of messages between turns can't leave us behind.
    const foldCount = unsummarized - MIN_WINDOW;
    const { data: toFold, error: foldError } = await db
      .from("chat_messages")
      .select("role, content, created_at")
      .eq("thread_id", threadId)
      .order("created_at", { ascending: true })
      .range(summarizedCount, summarizedCount + foldCount - 1);
    if (foldError) throw new Error(foldError.message);

    if (toFold?.length) {
      rollingSummary = await extendRollingSummary(
        rollingSummary,
        toFold as (ThreadMessage & { created_at: string })[],
        opts.notebookBlock,
      );
      summarizedCount += toFold.length;
      const { error: updateError } = await db
        .from("chat_threads")
        .update({
          rolling_summary: rollingSummary,
          summarized_message_count: summarizedCount,
        })
        .eq("id", threadId);
      if (updateError) throw new Error(updateError.message);
    }
  }

  // Everything since the last fold, in chronological order — grows by one
  // each turn (append-only) until the next fold. Empty for a brand-new
  // thread (total === summarizedCount === 0), guarded explicitly since
  // .range() on an empty span is invalid.
  let recentMessages: ThreadMessage[] = [];
  if (total > summarizedCount) {
    const { data: recent, error: recentError } = await db
      .from("chat_messages")
      .select("role, content")
      .eq("thread_id", threadId)
      .order("created_at", { ascending: true })
      .range(summarizedCount, total - 1);
    if (recentError) throw new Error(recentError.message);
    recentMessages = (recent ?? []) as ThreadMessage[];
  }

  return { rollingSummary, recentMessages, totalMessageCount: total };
}

async function extendRollingSummary(
  existingSummary: string | null,
  newMessages: (ThreadMessage & { created_at: string })[],
  notebookBlock?: string,
): Promise<string> {
  const transcript = newMessages
    .map((m) => `[${m.created_at.slice(0, 10)}] ${m.role === "user" ? "Athlete" : "Coach"}: ${m.content}`)
    .join("\n");
  const notebookNote = notebookBlock
    ? `\n\nFacts already stored in the athlete notebook (do NOT restate them in the summary — keep decisions, advice given and open questions only):\n${notebookBlock}`
    : "";
  const prompt = existingSummary
    ? `Existing summary of this conversation so far:\n${existingSummary}\n\nNew messages to fold in:\n${transcript}${notebookNote}\n\nUpdate the summary to incorporate the new messages. Keep it concise (4-8 sentences), preserve concrete decisions/numbers, drop small talk.`
    : `Summarize this conversation concisely (4-8 sentences), preserving concrete decisions/numbers, dropping small talk:\n\n${transcript}${notebookNote}`;

  return chat(
    [
      {
        role: "system",
        content:
          "You maintain a running summary of an ongoing coaching conversation, used as compact context for that same conversation later — not a public-facing recap. Be concise and factual.",
      },
      { role: "user", content: prompt },
    ],
    { temperature: 0.2 },
  );
}
