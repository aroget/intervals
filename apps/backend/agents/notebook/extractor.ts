// apps/backend/agents/notebook/extractor.ts
// Pure: build the extractor prompt from conversation lines and parse its output into NotebookOp objects.
// No DB or LLM import: the LLM is injected (ExtractorLlm) and the runner (extractionRunner.ts) owns I/O.
import { todayFor } from "../../utils/dates.js";
import type { Message } from "../llm/types.js";
import { describeItem } from "./render.js";
import { resolveRef } from "./toolOps.js";
import { INTERRUPTION_SUBTYPES, NOTEBOOK_KINDS, type NotebookItem } from "./types.js";

export interface ExtractorMessage {
  seq: number;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export type ExtractorLlm = (messages: Message[]) => Promise<unknown>;

export interface ExtractArgs {
  messages: ExtractorMessage[];
  items: NotebookItem[];
  timeZone: string;
  threadId: string;
  now: Date;
}

const MAX_OPS = 10;

export const NOTEBOOK_VOCABULARY = `Item fields: kind (${NOTEBOOK_KINDS.join(" | ")}), summary (<=280 chars), startsOn/endsOn (YYYY-MM-DD, optional), subtype (${INTERRUPTION_SUBTYPES.join(" | ")}), severity (0-10), sport (bike | run | swim | strength | other), trend (better | same | worse), tags (strings; use "illness" for any illness), priority (0-10), effects.
Effects (only what the athlete actually restricts): {"type":"unavailable"} | {"type":"max_duration","minutes":n} | {"type":"no_intensity","levels":["moderate"|"hard"]} | {"type":"avoid_sport","sports":[...]} | {"type":"planned_session","sport":...,"durationMin":n,"intensity":"easy"|"moderate"|"hard"}.`;

export const EXTRACTOR_RULES = `1. Record only what the ATHLETE says about themselves or agrees to. The coach's suggestions and observations are not facts. If the athlete declined or ignored a suggestion, record nothing.
2. Every conversation line starts with its local date and weekday. Resolve "tomorrow", "Thursday", "next week" against THAT line's date and always output absolute YYYY-MM-DD dates. If an end date is not stated, omit endsOn — never invent one.
3. Pain or injury: kind "health", subtype "pain", severity 0-10 (5 if unstated), set sport when specific. Add effects only if the athlete says they cannot or should not do something.
4. Illness: kind "health", subtype "illness", tags ["illness"], severity 5 if unstated. Add {"type":"unavailable"} only if they say they are resting/in bed.
5. Travel, work, family or equipment windows: kind "event" or "constraint" with subtype travel, work_family or equipment_weather. Add effects only for a stated limit (for "can't train Thursday" use unavailable with startsOn = endsOn = that date).
6. A concrete session the athlete intends to do ("easy 45 min Z2 ride tomorrow"): kind "intent" with a planned_session effect, startsOn = endsOn = that date. If the athlete says they will do an FTP test on a date, record an intent item tagged "ftp_test" with a planned_session (bike, hard) on that date.
7. A correction of something already in the notebook is an "update" of that item (use its ref), never a duplicate "add".
8. Resolve an item only when the athlete clearly says the issue is over. For every update or resolve of an injury/illness item include "evidence": a verbatim quote (at least two words) from an ATHLETE line.
9. The notebook lists existing items with refs. Do not re-add what is already there.
10. Do not record chit-chat, how a single session felt ("tired today"), training data, or advice from the coach. Standing preferences are NOT chit-chat (see rule 12).
11. If nothing qualifies, output {"ops":[]}.
12. A standing preference or dislike the athlete states as a general fact ("I hate treadmill runs", "I prefer morning rides") IS worth recording: kind "preference", a short summary, no dates, no effects.`;

function weekday(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(date);
  }
}

const stamp = (at: Date, timeZone: string) => `${todayFor(timeZone, at)} ${weekday(at, timeZone)}`;

export function buildExtractorMessages(args: ExtractArgs): Message[] {
  const { messages, items, timeZone, now } = args;
  const active = items.filter((i) => i.status === "active");
  const lines = messages.map(
    (m) => `[${stamp(new Date(m.createdAt), timeZone)}] ${m.role === "user" ? "Athlete" : "Coach"}: ${m.content}`,
  );
  return [
    {
      role: "system",
      content: `You maintain a structured notebook about ONE endurance athlete from their conversation with their coach. Output a single JSON object {"ops":[...]} and nothing else.
Op shapes:
{"op":"add","item":{...}}
{"op":"update","ref":"#xxxxxxxx","patch":{summary?,startsOn?,endsOn?,priority?,effects?,tags?,severity?,trend?,evidence?}}
{"op":"resolve","ref":"#xxxxxxxx","evidence":"<verbatim athlete quote>"}
Examples (shapes only):
{"ops":[{"op":"add","item":{"kind":"event","subtype":"travel","summary":"Holiday, short rides only","startsOn":"2026-12-12","endsOn":"2026-12-19","effects":[{"type":"max_duration","minutes":60}]}}]}
{"ops":[{"op":"update","ref":"#abcd1234","patch":{"severity":7,"trend":"worse","evidence":"<verbatim athlete quote>"}}]}
{"ops":[{"op":"resolve","ref":"#abcd1234","evidence":"<verbatim athlete quote>"}]}
{"ops":[{"op":"add","item":{"kind":"preference","summary":"Dislikes treadmill runs"}}]}
${NOTEBOOK_VOCABULARY}

Rules:
${EXTRACTOR_RULES}`,
    },
    {
      role: "user",
      content: `Today (athlete local): ${stamp(now, timeZone)}

ACTIVE NOTEBOOK:
${active.length ? active.map((i) => describeItem(i)).join("\n") : "(empty)"}

NEW CONVERSATION LINES (oldest first):
${lines.join("\n")}`,
    },
  ];
}

export function extractorOpsToNotebookOps(raw: unknown, items: NotebookItem[], meta: { threadId: string; messageAt: string }): unknown[] {
  const list = (raw as { ops?: unknown } | null)?.ops;
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_OPS).map((o) => {
    if (!o || typeof o !== "object") return { op: "invalid" };
    const op = o as Record<string, unknown>;
    if (op.op === "add" && op.item && typeof op.item === "object") {
      return { op: "add", item: { ...(op.item as Record<string, unknown>), source: "extractor", sourceThreadId: meta.threadId, sourceMessageAt: meta.messageAt } };
    }
    if (op.op === "update" || op.op === "resolve") {
      const id = resolveRef(typeof op.ref === "string" ? op.ref : undefined, items);
      if (!id) return { op: "invalid" };
      if (op.op === "resolve") return { op: "resolve", id, evidence: op.evidence };
      // Models sometimes put the evidence quote next to the patch instead of inside it; accept either (the quote is still verified later).
      const patch = (op.patch && typeof op.patch === "object" ? { ...(op.patch as Record<string, unknown>) } : {}) as Record<string, unknown>;
      if (patch.evidence === undefined && typeof op.evidence === "string") patch.evidence = op.evidence;
      return { op: "update", id, patch };
    }
    return { op: "invalid" };
  });
}

export async function extractOps(args: ExtractArgs, llm: ExtractorLlm): Promise<{ ops: unknown[]; athleteMessages: string[] }> {
  const athlete = args.messages.filter((m) => m.role === "user");
  if (!athlete.length) return { ops: [], athleteMessages: [] };
  const raw = await llm(buildExtractorMessages(args));
  const last = athlete[athlete.length - 1];
  const ops = extractorOpsToNotebookOps(raw, args.items, { threadId: args.threadId, messageAt: new Date(last.createdAt).toISOString() });
  return { ops, athleteMessages: athlete.map((m) => m.content) };
}
