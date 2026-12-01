/**
 * Active-thread resolution — keeps "which conversation is the athlete
 * currently on" as a server-side fact (athlete_profiles.active_chat_thread_id)
 * rather than something the frontend has to track itself. This is what lets
 * a follow-up message retain context after a reload or from a different
 * device, without the UI needing a thread list/switcher — there's exactly
 * one active thread per athlete at a time.
 *
 * Called by: api/routes/chat.ts (GET /chat/threads/active, POST /chat/threads).
 * Reads/writes: athlete_profiles.active_chat_thread_id, chat_threads,
 * chat_messages (read-only, for hydration).
 */
import { db } from "../../db/client.js";
import { runExtractionForThread } from "../notebook/extractionRunner.js";

export interface ThreadMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

async function loadThreadMessages(threadId: string): Promise<ThreadMessage[]> {
  const { data, error } = await db
    .from("chat_messages")
    .select("role, content")
    .eq("thread_id", threadId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as ThreadMessage[];
}

/**
 * Returns the athlete's current active thread and its message history,
 * creating a fresh thread if none is set yet (first-ever chat) or the
 * previously-active one no longer exists.
 */
export async function getOrCreateActiveThread(
  athleteId: string,
): Promise<{ threadId: string; messages: ThreadMessage[] }> {
  const { data: profile, error: profileError } = await db
    .from("athlete_profiles")
    .select("active_chat_thread_id")
    .eq("athlete_id", athleteId)
    .single();
  if (profileError) throw new Error(profileError.message);

  const activeId = profile?.active_chat_thread_id as string | null;
  if (activeId) {
    const { data: existing } = await db
      .from("chat_threads")
      .select("id")
      .eq("id", activeId)
      .maybeSingle();
    if (existing) {
      return { threadId: activeId, messages: await loadThreadMessages(activeId) };
    }
    // Pointer was stale (shouldn't normally happen — ON DELETE SET NULL
    // handles real thread deletion — but don't trust it blindly either).
  }

  const threadId = await startNewThread(athleteId);
  return { threadId, messages: [] };
}

/**
 * Creates a brand-new thread and makes it the athlete's active one. This is
 * the "clear context" action — the old thread and its messages aren't
 * deleted, just no longer the one new messages attach to.
 */
export async function startNewThread(athleteId: string): Promise<string> {
  // Best effort: capturing the old thread's facts must never block or break "clear context".
  try {
    const { data: prev } = await db.from("athlete_profiles").select("active_chat_thread_id").eq("athlete_id", athleteId).maybeSingle();
    const prevThreadId = prev?.active_chat_thread_id as string | null | undefined;
    if (prevThreadId) {
      void runExtractionForThread(prevThreadId, athleteId).catch((e) =>
        console.warn("[threads] extraction on clear skipped:", e instanceof Error ? e.name : "error"),
      );
    }
  } catch (e) {
    console.warn("[threads] could not read the previous thread:", e instanceof Error ? e.name : "error");
  }
  const { data: thread, error: insertError } = await db
    .from("chat_threads")
    .insert({ athlete_id: athleteId })
    .select("id")
    .single();
  if (insertError) throw new Error(insertError.message);

  const threadId = thread.id as string;

  const { error: updateError } = await db
    .from("athlete_profiles")
    .update({ active_chat_thread_id: threadId })
    .eq("athlete_id", athleteId);
  if (updateError) throw new Error(updateError.message);

  return threadId;
}
