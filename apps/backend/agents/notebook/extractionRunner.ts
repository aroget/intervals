// apps/backend/agents/notebook/extractionRunner.ts
// Glue: lease-guarded extraction of new chat lines into the notebook. The watermark (chat_threads.extracted_seq)
// only advances after the ops were applied; the lease (extraction_lease_until) makes concurrent runs yield one winner.
import { z } from "zod";
import { db } from "../../db/client.js";
import { loadProfile } from "../../db/loaders.js";
import { structured } from "../llm/adapter.js";
import { extractOps, type ExtractorLlm, type ExtractorMessage } from "./extractor.js";
import { applyNotebookOps, loadNotebook } from "./store.js";

const LEASE_MS = 5 * 60_000;
const MAX_BATCH = 60;
const OutputSchema = z.object({ ops: z.array(z.record(z.string(), z.unknown())).max(10) });

export type ExtractionStatus = "skipped" | "locked" | "done" | "failed";

const defaultLlm: ExtractorLlm = (messages) =>
  structured(messages, OutputSchema, { model: process.env.LLM_EXTRACT_MODEL || undefined, label: "extract" });

/** Error class only: structured() errors can embed the model's raw reply, which may echo athlete text. */
const safeError = (e: unknown) => (e instanceof Error ? e.name : "error");

export async function runExtractionForThread(
  threadId: string,
  athleteId: string,
  deps: { llm?: ExtractorLlm; now?: Date } = {},
): Promise<{ status: ExtractionStatus; applied: number }> {
  const now = deps.now ?? new Date();
  const { data: thread, error: threadErr } = await db.from("chat_threads").select("extracted_seq").eq("id", threadId).maybeSingle();
  if (threadErr) throw new Error(`extraction: ${threadErr.message}`);
  if (!thread) return { status: "skipped", applied: 0 };
  const from = Number(thread.extracted_seq ?? 0);

  const { data: rows, error: rowsErr } = await db
    .from("chat_messages")
    .select("seq, role, content, created_at")
    .eq("thread_id", threadId)
    .eq("kind", "chat")
    .in("role", ["user", "assistant"])
    .gt("seq", from)
    .order("seq", { ascending: true })
    .limit(MAX_BATCH);
  if (rowsErr) throw new Error(`extraction: ${rowsErr.message}`);
  if (!rows?.length) return { status: "skipped", applied: 0 };

  // Claim: only one concurrent run wins (watermark unchanged AND no live lease).
  const { data: claimed, error: claimErr } = await db
    .from("chat_threads")
    .update({ extraction_lease_until: new Date(now.getTime() + LEASE_MS).toISOString() })
    .eq("id", threadId)
    .eq("extracted_seq", from)
    .or(`extraction_lease_until.is.null,extraction_lease_until.lt.${now.toISOString()}`)
    .select("id");
  if (claimErr) throw new Error(`extraction: ${claimErr.message}`);
  if (!claimed?.length) return { status: "locked", applied: 0 };

  try {
    const profile = await loadProfile(athleteId);
    const items = await loadNotebook(athleteId);
    const messages: ExtractorMessage[] = rows.map((r) => ({
      seq: Number(r.seq), role: r.role as "user" | "assistant", content: String(r.content), createdAt: String(r.created_at),
    }));
    const { ops, athleteMessages } = await extractOps(
      { messages, items, timeZone: profile.timezone ?? "UTC", threadId, now },
      deps.llm ?? defaultLlm,
    );
    let applied = 0;
    if (ops.length) {
      const r = await applyNotebookOps(athleteId, ops, { actor: "llm", athleteMessages });
      applied = r.applied.length;
      console.log(`[extract] thread ${threadId.slice(0, 8)}: ${applied} applied, ${r.rejected.length} rejected, ${r.failed.length} failed`);
      // A failed write keeps the watermark so catch-up retries (adds are de-duplicated, updates/resolves idempotent).
      if (r.failed.length) throw new Error("some notebook writes failed");
    }
    const lastSeq = Number(rows[rows.length - 1].seq);
    const { error: advanceErr } = await db.from("chat_threads").update({ extracted_seq: lastSeq, extraction_lease_until: null }).eq("id", threadId).eq("extracted_seq", from);
    if (advanceErr) throw new Error("could not advance the extraction watermark");
    return { status: "done", applied };
  } catch (e) {
    await db.from("chat_threads").update({ extraction_lease_until: null }).eq("id", threadId).eq("extracted_seq", from);
    console.warn(`[extract] thread ${threadId.slice(0, 8)} failed — ${safeError(e)}`);
    return { status: "failed", applied: 0 };
  }
}

/** Cron / clear-context backstop: extract any thread of this athlete touched in the last 7 days that is behind. */
export async function runExtractionCatchUp(athleteId: string): Promise<number> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data: threads, error } = await db.from("chat_threads").select("id").eq("athlete_id", athleteId).gte("updated_at", since);
  if (error) throw new Error(`extraction catch-up: ${error.message}`);
  let applied = 0;
  for (const t of threads ?? []) {
    for (let i = 0; i < 5; i++) {
      const r = await runExtractionForThread(String(t.id), athleteId);
      applied += r.applied;
      if (r.status !== "done") break;
    }
  }
  return applied;
}
