// apps/backend/agents/notebook/ops.ts
// Pure planning of notebook writes. The glue (store.ts) applies the returned changes; nothing else writes the notebook.
import { addDays } from "../../utils/dates.js";
import { NotebookOpSchema, type NewNotebookItem, type NotebookItem, type NotebookItemPatch } from "./types.js";

export type Actor = "athlete_ui" | "llm";

export interface OpsContext {
  today: string;
  actor: Actor;
  athleteMessages: string[];
  evidenceMinSeverity: number;
}

export type PlannedChange =
  | { type: "insert"; item: NewNotebookItem }
  | { type: "update"; id: string; patch: NotebookItemPatch }
  | { type: "resolve"; id: string; evidence: string | null };

export interface RejectedOp {
  index: number;
  reason: "invalid" | "unknown_id" | "not_active" | "duplicate" | "bad_dates" | "evidence_required";
  detail?: string;
  existingId?: string;
}

const PAST_LIMIT_DAYS = 400;
const FUTURE_LIMIT_DAYS = 800;

const normText = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();

function datesSane(startsOn: string | null | undefined, endsOn: string | null | undefined, today: string): boolean {
  const lo = addDays(today, -PAST_LIMIT_DAYS);
  const hi = addDays(today, FUTURE_LIMIT_DAYS);
  for (const d of [startsOn, endsOn]) if (d && (d < lo || d > hi)) return false;
  if (startsOn && endsOn && startsOn > endsOn) return false;
  return true;
}

/** Inclusive range overlap; null start = unbounded past, null end = open-ended. */
function overlaps(aS: string | null | undefined, aE: string | null | undefined, bS: string | null | undefined, bE: string | null | undefined): boolean {
  const aEnd = aE ?? "9999-12-31";
  const bEnd = bE ?? "9999-12-31";
  const aStart = aS ?? "0000-01-01";
  const bStart = bS ?? "0000-01-01";
  return aStart <= bEnd && bStart <= aEnd;
}

const squash = normText;
const EVIDENCE_MIN_CHARS = 12;
const EVIDENCE_MIN_WORDS = 2;

/** Evidence must be a substantial, whole-word, punctuation/case/space-insensitive quote of an athlete message. */
function evidenceQuoted(evidence: string | null | undefined, messages: string[]): boolean {
  if (!evidence) return false;
  const needle = squash(evidence);
  if (needle.length < EVIDENCE_MIN_CHARS || needle.split(" ").length < EVIDENCE_MIN_WORDS) return false;
  return messages.some((m) => ` ${squash(m)} `.includes(` ${needle} `));
}

const isLlmSource = (s: string | undefined) => s === "chat" || s === "extractor";

export function planNotebookOps(
  existing: NotebookItem[],
  ops: unknown[],
  ctx: OpsContext,
): { changes: { index: number; change: PlannedChange }[]; rejected: RejectedOp[] } {
  const changes: { index: number; change: PlannedChange }[] = [];
  const rejected: RejectedOp[] = [];
  const byId = new Map(existing.map((i) => [i.id, i]));
  // Working copy: planned updates/resolves are applied so later ops in the batch see current state.
  const working = new Map(existing.map((i) => [i.id, { ...i }]));
  // Items added earlier in this batch participate in dedupe only.
  const batchAdds: NewNotebookItem[] = [];

  ops.forEach((raw, index) => {
    const parsed = NotebookOpSchema.safeParse(raw);
    if (!parsed.success) {
      rejected.push({ index, reason: "invalid", detail: parsed.error.issues[0]?.message });
      return;
    }
    const op = parsed.data;

    if (op.op === "add") {
      const it = ctx.actor === "llm" && isLlmSource(op.item.source) ? op.item : ctx.actor === "llm" ? { ...op.item, source: "chat" as const } : op.item;
      if (!datesSane(it.startsOn, it.endsOn, ctx.today)) {
        rejected.push({ index, reason: "bad_dates" });
        return;
      }
      const text = normText(it.summary);
      const dupExisting = existing.find(
        (e) => e.status === "active" && e.kind === it.kind && normText(e.summary) === text && overlaps(e.startsOn, e.endsOn, it.startsOn, it.endsOn),
      );
      if (dupExisting) {
        rejected.push({ index, reason: "duplicate", existingId: dupExisting.id });
        return;
      }
      if (batchAdds.some((b) => b.kind === it.kind && normText(b.summary) === text && overlaps(b.startsOn, b.endsOn, it.startsOn, it.endsOn))) {
        rejected.push({ index, reason: "duplicate" });
        return;
      }
      batchAdds.push(it);
      changes.push({ index, change: { type: "insert", item: it } });
      return;
    }

    const original = byId.get(op.id);
    const target = working.get(op.id);
    if (!original || !target) {
      rejected.push({ index, reason: "unknown_id" });
      return;
    }
    if (target.status !== "active") {
      rejected.push({ index, reason: "not_active" });
      return;
    }

    if (op.op === "update") {
      const patch = op.patch;
      const startsOn = patch.startsOn !== undefined ? patch.startsOn : target.startsOn;
      const endsOn = patch.endsOn !== undefined ? patch.endsOn : target.endsOn;
      // Window applies only to touched fields; ordering applies to the merged pair.
      const windowOk = datesSane(patch.startsOn, patch.endsOn, ctx.today);
      if (!windowOk || (startsOn && endsOn && startsOn > endsOn)) {
        rejected.push({ index, reason: "bad_dates" });
        return;
      }
      const gateSeverity = Math.max(original.severity ?? 0, target.severity ?? 0);
      if (ctx.actor === "llm" && target.kind === "health" && gateSeverity >= ctx.evidenceMinSeverity) {
        const touchesSafety =
          patch.effects !== undefined ||
          patch.endsOn !== undefined ||
          (patch.startsOn !== undefined && patch.startsOn !== target.startsOn) ||
          (patch.severity !== undefined && (patch.severity ?? 0) < gateSeverity);
        if (touchesSafety && !evidenceQuoted(patch.evidence, ctx.athleteMessages)) {
          rejected.push({ index, reason: "evidence_required" });
          return;
        }
      }
      working.set(target.id, { ...target, ...patch } as NotebookItem);
      changes.push({ index, change: { type: "update", id: target.id, patch } });
      return;
    }

    // resolve
    const resolveSeverity = Math.max(original.severity ?? 0, target.severity ?? 0);
    if (ctx.actor === "llm" && target.kind === "health" && resolveSeverity >= ctx.evidenceMinSeverity && !evidenceQuoted(op.evidence, ctx.athleteMessages)) {
      rejected.push({ index, reason: "evidence_required" });
      return;
    }
    working.set(target.id, { ...target, status: "resolved" });
    changes.push({ index, change: { type: "resolve", id: target.id, evidence: op.evidence ?? null } });
  });

  return { changes, rejected };
}

/** Active, non-health items whose end date is before `today`. Health items are cleared only by the athlete. */
export function expiredItemIds(items: NotebookItem[], today: string): string[] {
  return items.filter((i) => i.status === "active" && i.kind !== "health" && i.endsOn !== null && i.endsOn < today).map((i) => i.id);
}
