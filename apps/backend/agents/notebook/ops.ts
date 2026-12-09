// apps/backend/agents/notebook/ops.ts
// Pure planning of notebook writes. The glue (store.ts) applies the returned changes; nothing else writes the notebook.
import { addDays } from "../../utils/dates.js";
import { NotebookOpSchema, type NewNotebookItem, type NotebookItem, type NotebookItemPatch } from "./types.js";

export type Actor = "athlete_ui" | "llm" | "system";

export interface OpsContext {
  today: string;
  actor: Actor;
  athleteMessages: string[];
  evidenceMinSeverity: number;
  /** Extractor retries: created_at of the first athlete message of the unextracted window. */
  extractionWindowStart?: string | null;
}

export type PlannedChange =
  | { type: "insert"; item: NewNotebookItem }
  | { type: "update"; id: string; patch: NotebookItemPatch }
  | { type: "resolve"; id: string; evidence: string | null };

export interface RejectedOp {
  index: number;
  reason: "invalid" | "unknown_id" | "not_active" | "duplicate" | "bad_dates" | "evidence_required" | "system_protected";
  detail?: string;
  existingId?: string;
}

const PAST_LIMIT_DAYS = 400;
const FUTURE_LIMIT_DAYS = 800;

const normText = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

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

// Words that carry no identity (English + German). Evidence must share a *content* word with the item it relaxes.
const STOPWORDS = new Set(
  ("the and for with that this have has had was were are not but from they them then than into onto over under about just very much more most some any all can could would should will may might must our your their his her its mine also been being does did done doing get got gets going goes went make made like want wanted need needed feel feels felt now today tomorrow yesterday week weeks day days " +
    "der die das und ist sind war waren nicht aber mit von für auf aus bei nach nur noch schon sehr mehr wieder heute morgen gestern woche tage tag ich mein meine meinem meinen mir mich wir sie ihr ein eine einen einem einer eines hab habe hat haben kann können muss will wollen")
    .split(" "),
);
const contentWords = (s: string) => new Set(normText(s).split(" ").filter((w) => w.length >= 3 && !STOPWORDS.has(w)));

// Words that name a category, a sport, a side or a general state, not a specific complaint (EN + DE). They cannot tie a quote
// to an item on their own: "no pain in my shoulder" must not resolve "Left knee pain".
const GENERIC = new Set(
  ("pain pains painful hurt hurts hurting sore soreness ache aches aching injury injured illness ill sick sickness health healthy " +
    "better worse fine good great okay normal again gone left right both " +
    "run runs running ran bike biking ride rides riding cycling swim swimming swam strength training train trained workout workouts session sessions other " +
    "constraint event intent preference travel work family equipment weather cycle " +
    "schmerz schmerzen weh krank verletzt verletzung gesund besser schlechter gut wieder links rechts laufen lauf radfahren rad schwimmen")
    .split(" "),
);
const GENERIC_MORE = new Set(
  ("downhill uphill marathon race track climb trail road treadmill hill hills after before since during still when while lower upper long short easy hard moderate tempo interval intervals mild slight slightly minor severe bit little really muscle tendon issue issues problem niggle strain tight stiff " +
    "monday tuesday wednesday thursday friday saturday sunday montag dienstag mittwoch donnerstag freitag samstag sonntag nach seit noch leicht etwas muskel sehnen").split(" "),
);
for (const w of GENERIC_MORE) GENERIC.add(w);
// Ambiguous words ("back on the bike", "cold outside") only count when the quote also states a condition.
const AMBIGUOUS = new Set(["back", "cold", "head", "hot"]);
const STATE_RE = /\b(pain\w*|hurt\w*|ache\w*|sore\w*|fine|better|healed|cured|gone|recovered|no longer)\b|nicht mehr/i;
export const identityWords = (s: string) => new Set([...contentWords(s)].filter((w) => !GENERIC.has(w)));

/**
 * The quote must be about this item. Strict (resolve / loosening): it shares a specific (non-generic) word with the item.
 * Non-strict (tightening-only patches): any shared content word, as before.
 */
export function evidenceTiedToItem(
  evidence: string | null | undefined,
  item: Pick<NotebookItem, "summary" | "tags" | "sport" | "subtype">,
  opts: { strict?: boolean } = {},
): boolean {
  if (!evidence) return false;
  const words = opts.strict === false ? contentWords : identityWords;
  // strict: tags are excluded so an LLM cannot widen the identity set by adding a tag first
  const have = words(opts.strict === false ? [item.summary, item.tags.join(" "), item.sport ?? "", item.subtype ?? ""].join(" ") : [item.summary, item.sport ?? "", item.subtype ?? ""].join(" "));
  if (have.size === 0) return false; // nothing specific to tie a quote to: only the athlete (notebook page) can relax it
  const stateOk = STATE_RE.test(evidence);
  for (const w of words(evidence)) if (have.has(w) && (opts.strict === false || !AMBIGUOUS.has(w) || stateOk)) return true;
  return false;
}

const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon).map((x) => JSON.stringify(x)).sort() : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v;
const effKey = (e: unknown) => JSON.stringify(canon(e));
/** Does this patch relax the item in any way? (Anything not provably tightening counts as loosening.) */
export function isLoosening(original: NotebookItem, patch: NotebookItemPatch): boolean {
  if (patch.severity !== undefined && (patch.severity ?? 0) < (original.severity ?? 0)) return true;
  if (patch.trend !== undefined && original.trend === "worse" && patch.trend !== "worse") return true;
  if (patch.endsOn !== undefined && patch.endsOn !== null && (original.endsOn === null || patch.endsOn < original.endsOn)) return true;
  if (patch.startsOn !== undefined && patch.startsOn !== null && original.startsOn !== patch.startsOn && (original.startsOn === null || patch.startsOn > original.startsOn)) return true;
  if (patch.effects !== undefined) {
    const kept = new Set(patch.effects.map(effKey));
    if (original.effects.some((e) => !kept.has(effKey(e)))) return true;
  }
  if (patch.tags !== undefined && original.tags.some((t) => !patch.tags!.includes(t))) return true;
  if (patch.summary !== undefined && patch.summary !== original.summary) return true;
  return false;
}

/** A quote that really is in an athlete message AND is about the item (strict identity-word tie unless the patch only tightens). */
const evidenceOk = (evidence: string | null | undefined, messages: string[], item: NotebookItem, strict = true) =>
  evidenceQuoted(evidence, messages) && (!strict || evidenceShortClause(evidence)) && evidenceTiedToItem(evidence, item, { strict });

/** Loosening evidence: at most 15 words and a single clause, so one clause cannot vouch for an unrelated one. */
function evidenceShortClause(evidence: string | null | undefined): boolean {
  const t = (evidence ?? "").trim().replace(/[.,;:!?\s]+$/, "");
  return t.split(/\s+/).filter(Boolean).length <= 15 && !/[,;.!?\n]/.test(t);
}

const RESTRICTIVE_EFFECTS = new Set(["unavailable", "max_duration", "no_intensity", "avoid_sport"]);

/**
 * Items whose loosening could put the athlete at risk. Mirrors what resolveDayEffects acts on regardless of `kind`:
 * health-like (kind health, pain/illness subtype, illness tag) AND (significant severity, worsening trend, or a restrictive effect).
 */
export function isHealthLike(item: { kind: string; subtype?: string | null; tags?: string[] }): boolean {
  return item.kind === "health" || item.subtype === "pain" || item.subtype === "illness" || (item.tags ?? []).includes("illness");
}

export function isSafetyProtected(
  item: Pick<NotebookItem, "kind" | "subtype" | "tags" | "severity" | "trend" | "effects">,
  evidenceMinSeverity: number,
): boolean {
  if (!isHealthLike(item)) return false;
  return (item.severity ?? 0) >= evidenceMinSeverity || item.trend === "worse" || item.effects.some((e) => RESTRICTIVE_EFFECTS.has(e.type));
}

const isRedFlagTag = (t: string) => t === "red_flag" || t === "red_flag_soft";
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
      // An LLM-added health item with no severity would never be gated: give it the evidence threshold.
      const withSeverity = ctx.actor === "llm" && isHealthLike(it) && it.severity == null ? { ...it, severity: ctx.evidenceMinSeverity } : it;
      if (!datesSane(it.startsOn, it.endsOn, ctx.today)) {
        rejected.push({ index, reason: "bad_dates" });
        return;
      }
      const text = normText(withSeverity.summary);
      // A retried extraction re-adds the same fact reworded: an extractor item of the same thread written from this unextracted window,
      // same kind/subtype/sport, and the same SUBJECT (identity words overlap and one set contains the other). When unsure, insert.
      const winStart = ctx.extractionWindowStart ? Date.parse(ctx.extractionWindowStart) : NaN;
      const sameSubject = (a: string, b: string) => {
        const x = identityWords(a), y = identityWords(b);
        const inter = [...x].filter((w) => y.has(w)).length;
        return inter > 0 && (inter === x.size || inter === y.size);
      };
      const sameSource = (e: NotebookItem) =>
        !Number.isNaN(winStart) && withSeverity.source === "extractor" && e.source === "extractor" && !!withSeverity.sourceThreadId && e.sourceThreadId === withSeverity.sourceThreadId &&
        !!e.sourceMessageAt && Date.parse(e.sourceMessageAt) >= winStart &&
        e.kind === withSeverity.kind && (e.subtype ?? null) === (withSeverity.subtype ?? null) && (e.sport ?? null) === (withSeverity.sport ?? null) &&
        sameSubject(withSeverity.summary, e.summary);
      const dupExisting = [...working.values()].find(
        (e) => e.status === "active" && ((e.kind === withSeverity.kind && normText(e.summary) === text && overlaps(e.startsOn, e.endsOn, withSeverity.startsOn, withSeverity.endsOn)) || sameSource(e)),
      );
      if (dupExisting) {
        rejected.push({ index, reason: "duplicate", existingId: dupExisting.id });
        return;
      }
      if (batchAdds.some((b) => b.kind === withSeverity.kind && normText(b.summary) === text && overlaps(b.startsOn, b.endsOn, withSeverity.startsOn, withSeverity.endsOn))) {
        rejected.push({ index, reason: "duplicate" });
        return;
      }
      batchAdds.push(withSeverity);
      changes.push({ index, change: { type: "insert", item: withSeverity } });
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

    // System-created red-flag items (physiology / symptom stop) can be changed only by the athlete UI or the system:
    // an item's own summary words could otherwise satisfy the evidence rule, so no quote is enough for the LLM.
    if (ctx.actor === "llm" && (original.tags.some(isRedFlagTag) || target.tags.some(isRedFlagTag))) {
      rejected.push({ index, reason: "system_protected" });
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
      if (
        ctx.actor === "llm" &&
        (isSafetyProtected(original, ctx.evidenceMinSeverity) || isSafetyProtected({ ...target, severity: gateSeverity }, ctx.evidenceMinSeverity))
      ) {
        const touchesSafety =
          patch.effects !== undefined ||
          patch.tags !== undefined ||
          patch.trend !== undefined ||
          patch.summary !== undefined ||
          patch.endsOn !== undefined ||
          (patch.startsOn !== undefined && patch.startsOn !== target.startsOn) ||
          (patch.severity !== undefined && (patch.severity ?? 0) < gateSeverity);
        if (touchesSafety && !evidenceOk(patch.evidence, ctx.athleteMessages, original, isLoosening(original, patch))) {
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
    const protectedItem =
      isSafetyProtected(original, ctx.evidenceMinSeverity) || isSafetyProtected({ ...target, severity: resolveSeverity }, ctx.evidenceMinSeverity);
    if (ctx.actor === "llm" && protectedItem && !evidenceOk(op.evidence, ctx.athleteMessages, original)) {
      rejected.push({ index, reason: "evidence_required" });
      return;
    }
    working.set(target.id, { ...target, status: "resolved" });
    changes.push({ index, change: { type: "resolve", id: target.id, evidence: op.evidence ?? null } });
  });

  return { changes, rejected };
}

/**
 * Active items whose end date has passed. Non-health items expire the day after their end. Health items with an exact,
 * rule- or athlete-set end (system, calendar, notebook page) expire `healthGraceDays` days later (the illness return ramp);
 * chat/extractor health items are cleared only by the athlete; open-ended items never expire.
 */
export function expiredItemIds(items: NotebookItem[], today: string, healthGraceDays = 0): string[] {
  return items
    .filter((i) => {
      if (i.status !== "active" || i.endsOn === null) return false;
      if (i.kind !== "health") return i.endsOn < today;
      if (i.source === "chat" || i.source === "extractor") return false;
      return i.endsOn < addDays(today, -healthGraceDays);
    })
    .map((i) => i.id);
}
