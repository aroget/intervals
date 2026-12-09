// apps/backend/agents/notebook/ops.test.ts
import { describe, it, expect } from "vitest";
import { planNotebookOps, expiredItemIds, evidenceTiedToItem, isHealthLike, isLoosening, type OpsContext } from "./ops.js";
import type { NotebookItem } from "./types.js";

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const ctx: OpsContext = { today: "2026-12-01", actor: "llm", athleteMessages: ["my knee is fine now, no pain at all"], evidenceMinSeverity: 4 };

const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: ID1, athleteId: "a", kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05",
  status: "active", resolvedAt: null, priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null,
  trend: null, evidence: null, source: "chat", sourceThreadId: null, sourceMessageAt: null, createdAt: "t", updatedAt: "t", ...o,
});
const add = (o: Record<string, unknown>) => ({ op: "add", item: { kind: "constraint", summary: "Dentist", startsOn: "2026-12-02", endsOn: "2026-12-02", ...o } });

describe("planNotebookOps: add", () => {
  it("plans an insert for a valid item", () => {
    const r = planNotebookOps([], [add({})], ctx);
    expect(r.rejected).toEqual([]);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0].change).toMatchObject({ type: "insert", item: { summary: "Dentist" } });
  });
  it("rejects invalid ops and bad dates", () => {
    expect(planNotebookOps([], [{ op: "add", item: { kind: "nope" } }], ctx).rejected[0].reason).toBe("invalid");
    expect(planNotebookOps([], [add({ startsOn: "2026-12-10", endsOn: "2026-12-05" })], ctx).rejected[0].reason).toBe("bad_dates");
    expect(planNotebookOps([], [add({ endsOn: "2031-01-01" })], ctx).rejected[0].reason).toBe("bad_dates");
    expect(planNotebookOps([], [add({ startsOn: "2020-01-01", endsOn: null })], ctx).rejected[0].reason).toBe("bad_dates");
  });
  it("rejects a duplicate of an active item with the same normalised text and overlapping dates", () => {
    const existing = [item({ summary: "Away for work!" })];
    const r = planNotebookOps(existing, [add({ summary: "  away FOR work ", startsOn: "2026-12-04", endsOn: "2026-12-06" })], ctx);
    expect(r.rejected[0]).toMatchObject({ reason: "duplicate", existingId: ID1 });
  });
  it("does not dedupe against non-overlapping, different-kind, or inactive items", () => {
    const sameText = { summary: "Away for work", startsOn: "2026-12-20", endsOn: "2026-12-22" };
    expect(planNotebookOps([item({})], [add(sameText)], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([item({})], [add({ ...sameText, startsOn: "2026-12-04", endsOn: "2026-12-04", kind: "event" })], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([item({ status: "resolved" })], [add({ summary: "Away for work", startsOn: "2026-12-04", endsOn: "2026-12-04" })], ctx).changes).toHaveLength(1);
  });
  it("dedupes within the same batch", () => {
    const r = planNotebookOps([], [add({}), add({})], ctx);
    expect(r.changes).toHaveLength(1);
    expect(r.rejected[0]).toMatchObject({ index: 1, reason: "duplicate" });
  });
});

describe("planNotebookOps: update", () => {
  it("rejects unknown and inactive ids", () => {
    expect(planNotebookOps([], [{ op: "update", id: ID1, patch: { priority: 2 } }], ctx).rejected[0].reason).toBe("unknown_id");
    expect(planNotebookOps([item({ status: "resolved" })], [{ op: "update", id: ID1, patch: { priority: 2 } }], ctx).rejected[0].reason).toBe("not_active");
  });
  it("plans a patch and re-checks date sanity on the merged dates", () => {
    expect(planNotebookOps([item({})], [{ op: "update", id: ID1, patch: { endsOn: "2026-12-09" } }], ctx).changes[0].change).toEqual({ type: "update", id: ID1, patch: { endsOn: "2026-12-09" } });
    expect(planNotebookOps([item({})], [{ op: "update", id: ID1, patch: { endsOn: "2026-12-01" } }], ctx).rejected[0].reason).toBe("bad_dates");
  });
  it("blocks an LLM from loosening a significant health item without evidence, but allows the athlete UI", () => {
    const knee = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null, summary: "Left knee pain", effects: [{ type: "no_intensity", levels: ["hard"] }] });
    const loosen = { op: "update", id: ID1, patch: { effects: [], severity: 1 } };
    expect(planNotebookOps([knee], [loosen], ctx).rejected[0].reason).toBe("evidence_required");
    expect(planNotebookOps([knee], [loosen], { ...ctx, actor: "athlete_ui" }).changes).toHaveLength(1);
    // tightening or unrelated edits are fine for the LLM
    expect(planNotebookOps([knee], [{ op: "update", id: ID1, patch: { priority: 3 } }], ctx).changes).toHaveLength(1);
    expect(
      planNotebookOps([knee], [{ op: "update", id: ID1, patch: { effects: [{ type: "avoid_sport", sports: ["run"] }, { type: "no_intensity", levels: ["hard"] }] } }], ctx),
    ).toMatchObject({ rejected: [{ reason: "evidence_required" }] }); // changing effects at all needs evidence for a significant health item
  });
});

describe("planNotebookOps: resolve", () => {
  const knee = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null, summary: "Left knee pain" });
  it("requires verbatim athlete evidence to resolve a significant health item (LLM)", () => {
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1 }], ctx).rejected[0].reason).toBe("evidence_required");
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: "feeling great" }], ctx).rejected[0].reason).toBe("evidence_required");
    const ok = planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: "My knee is   FINE now" }], ctx);
    expect(ok.rejected).toEqual([]);
    expect(ok.changes[0].change).toEqual({ type: "resolve", id: ID1, evidence: "My knee is   FINE now" });
  });
  it("lets the athlete UI resolve without evidence, and non-health or mild items resolve freely", () => {
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1 }], { ...ctx, actor: "athlete_ui" }).changes).toHaveLength(1);
    expect(planNotebookOps([item({})], [{ op: "resolve", id: ID1 }], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([item({ kind: "health", severity: 2 })], [{ op: "resolve", id: ID1 }], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([item({ kind: "health", severity: null })], [{ op: "resolve", id: ID1 }], ctx).changes).toHaveLength(1);
  });
  it("rejects unknown and already-resolved ids; respects a lower evidence threshold", () => {
    expect(planNotebookOps([], [{ op: "resolve", id: ID2 }], ctx).rejected[0].reason).toBe("unknown_id");
    expect(planNotebookOps([item({ status: "resolved" })], [{ op: "resolve", id: ID1 }], ctx).rejected[0].reason).toBe("not_active");
    const mild = item({ kind: "health", severity: 3 });
    expect(planNotebookOps([mild], [{ op: "resolve", id: ID1 }], { ...ctx, evidenceMinSeverity: 3 }).rejected[0].reason).toBe("evidence_required");
  });
});

describe("expiredItemIds", () => {
  it("expires active non-health items whose end date has passed, never health items", () => {
    const items = [
      item({ id: "a", endsOn: "2026-11-30" }),
      item({ id: "b", endsOn: "2026-12-01" }),
      item({ id: "c", endsOn: null }),
      item({ id: "d", kind: "health", endsOn: "2026-11-01" }),
      item({ id: "e", endsOn: "2026-11-01", status: "resolved" }),
    ];
    expect(expiredItemIds(items, "2026-12-01")).toEqual(["a"]);
  });

  it("expires lapsed system/calendar/ui health items after the grace, never chat ones or open-ended flags", () => {
    const soft = item({ id: ID1, kind: "health", source: "system", tags: ["red_flag_soft"], startsOn: "2026-11-20", endsOn: "2026-11-21" });
    const cal = item({ id: ID2, kind: "health", subtype: "illness", source: "intervals_calendar", startsOn: "2026-11-27", endsOn: "2026-11-28" });
    const chat = item({ id: "33333333-3333-4333-8333-333333333333", kind: "health", source: "chat", endsOn: "2026-11-01" });
    const hard = item({ id: "44444444-4444-4444-8444-444444444444", kind: "health", source: "system", tags: ["red_flag"], endsOn: null });
    const ui = item({ id: "55555555-5555-4555-8555-555555555555", kind: "health", source: "ui", endsOn: "2026-11-28" });
    const ext = item({ id: "66666666-6666-4666-8666-666666666666", kind: "health", source: "extractor", endsOn: "2026-11-01" });
    expect(expiredItemIds([soft, cal, chat, hard], "2026-12-01", 3)).toEqual([ID1]);
    expect(expiredItemIds([soft, cal, chat, hard], "2026-12-02", 3)).toEqual([ID1, ID2]);
    expect(expiredItemIds([ui, ext], "2026-12-02", 3)).toEqual([ui.id]);
    expect(expiredItemIds([cal], "2026-12-01", 0)).toEqual([ID2]);
  });
});

describe("hardening: evidence quoting", () => {
  const knee = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null, summary: "Left knee pain" });
  const msgs = (m: string[]) => ({ ...ctx, athleteMessages: m });
  it("rejects short or single-word evidence and partial-word matches", () => {
    for (const ev of ["a", "no", "my", "fine"]) {
      expect(planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: ev }], msgs(["my knee hurts badly", "not fine"])).rejected[0]?.reason).toBe("evidence_required");
    }
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: "knee hur" }], msgs(["my knee hurts badly"])).rejected[0]?.reason).toBe("evidence_required");
  });
  it("accepts punctuation/case/spacing differences", () => {
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: "My knee is   FINE now," }], ctx).rejected).toEqual([]);
  });
  it("applies to update evidence too", () => {
    const op = { op: "update", id: ID1, patch: { severity: 1, evidence: "fine" } };
    expect(planNotebookOps([knee], [op], ctx).rejected[0]?.reason).toBe("evidence_required");
    const ok = { op: "update", id: ID1, patch: { severity: 1, evidence: "my knee is fine now" } };
    expect(planNotebookOps([knee], [ok], ctx).rejected).toEqual([]);
  });
});

describe("hardening: startsOn, date window, batch staleness, source", () => {
  const sick = item({ kind: "health", subtype: "pain", severity: 6, startsOn: "2026-11-01", endsOn: null });
  it("gates startsOn changes on significant health items for the LLM only", () => {
    const op = { op: "update", id: ID1, patch: { startsOn: "2027-06-01" } };
    expect(planNotebookOps([sick], [op], ctx).rejected[0]?.reason).toBe("evidence_required");
    expect(planNotebookOps([sick], [op], { ...ctx, actor: "athlete_ui" }).changes).toHaveLength(1);
  });
  it("applies the date window only to touched fields", () => {
    const old = item({ startsOn: "2025-09-01", endsOn: null });
    const op = { op: "update", id: ID1, patch: { severity: 8 } };
    expect(planNotebookOps([old], [op], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([old], [op], { ...ctx, actor: "athlete_ui" }).changes).toHaveLength(1);
  });
  it("plans later ops against earlier ops in the same batch", () => {
    const r = planNotebookOps([item({})], [{ op: "resolve", id: ID1 }, { op: "update", id: ID1, patch: { priority: 2 } }], ctx);
    expect(r.rejected[0]).toMatchObject({ index: 1, reason: "not_active" });
    const base = item({ startsOn: "2026-12-03", endsOn: "2026-12-20" });
    const r2 = planNotebookOps([base], [
      { op: "update", id: ID1, patch: { startsOn: "2026-12-10" } },
      { op: "update", id: ID1, patch: { endsOn: "2026-12-05" } },
    ], ctx);
    expect(r2.changes).toHaveLength(1);
    expect(r2.rejected[0]).toMatchObject({ index: 1, reason: "bad_dates" });
  });
  it("uses max(original, working) severity so a split loosening cannot dodge the gate", () => {
    const knee = item({ kind: "health", severity: 6, endsOn: null, summary: "Left knee pain", effects: [{ type: "no_intensity", levels: ["hard"] }] });
    const r = planNotebookOps([knee], [
      { op: "update", id: ID1, patch: { severity: 1, evidence: "my knee is fine now" } },
      { op: "update", id: ID1, patch: { effects: [] } },
    ], ctx);
    expect(r.changes).toHaveLength(1);
    expect(r.rejected[0]).toMatchObject({ index: 1, reason: "evidence_required" });
  });
  it("coerces non-chat/extractor sources to chat for the LLM only", () => {
    for (const source of ["ui", "system", "intervals_calendar"]) {
      const r = planNotebookOps([], [add({ source })], ctx);
      expect(r.changes[0].change).toMatchObject({ item: { source: "chat" } });
    }
    expect(planNotebookOps([], [add({ source: "extractor" })], ctx).changes[0].change).toMatchObject({ item: { source: "extractor" } });
    expect(planNotebookOps([], [add({ source: "ui" })], { ...ctx, actor: "athlete_ui" }).changes[0].change).toMatchObject({ item: { source: "ui" } });
  });
});

describe("safety protection beyond kind==='health'", () => {
  const ui = { ...ctx, actor: "athlete_ui" as const };
  const resolve = { op: "resolve", id: ID1 };
  const expectGated = (items: NotebookItem[], op: Record<string, unknown>) => {
    expect(planNotebookOps(items, [op], ctx).rejected[0]?.reason).toBe("evidence_required");
    expect(planNotebookOps(items, [op], ui).changes).toHaveLength(1);
  };
  it("gates resolving a constraint with pain subtype and high severity", () => {
    expectGated([item({ kind: "constraint", subtype: "pain", severity: 8 })], resolve);
  });
  it("gates resolving a health item with null severity that carries a restrictive effect", () => {
    expectGated([item({ kind: "health", severity: null, effects: [{ type: "no_intensity", levels: ["hard"] }] })], resolve);
  });
  it("gates resolving a low-severity pain item whose trend is worse", () => {
    expectGated([item({ kind: "health", subtype: "pain", severity: 3, trend: "worse" })], resolve);
  });
  it("gates clearing tags on an illness-tagged item (removes the return ramp)", () => {
    const sick = item({ kind: "constraint", tags: ["illness"], severity: 5, effects: [{ type: "unavailable" }] });
    expectGated([sick], { op: "update", id: ID1, patch: { tags: [] } });
  });
  it("gates trend and summary changes on a protected item", () => {
    const knee = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null });
    expectGated([knee], { op: "update", id: ID1, patch: { trend: "better" } });
    expectGated([knee], { op: "update", id: ID1, patch: { summary: "Knee is great" } });
  });
  it("does not gate an ordinary travel constraint with a max_duration effect", () => {
    const trip = item({ kind: "constraint", subtype: "travel", effects: [{ type: "max_duration", minutes: 45 }] });
    expect(planNotebookOps([trip], [resolve], ctx).changes).toHaveLength(1);
    expect(planNotebookOps([trip], [{ op: "update", id: ID1, patch: { tags: [] } }], ctx).changes).toHaveLength(1);
  });
});

describe("phase 2 hardening", () => {
  const kneeItem = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null, summary: "Left knee pain" });

  it("ties resolve evidence to the item: a genuine quote about something else is rejected", () => {
    const msgs = { ...ctx, athleteMessages: ["the weather is lovely and I feel great today"] };
    const r = planNotebookOps([kneeItem], [{ op: "resolve", id: ID1, evidence: "I feel great today" }], msgs);
    expect(r.rejected[0]?.reason).toBe("evidence_required");
  });
  it("accepts a quote that shares a content word with the item", () => {
    const r = planNotebookOps([kneeItem], [{ op: "resolve", id: ID1, evidence: "my knee is fine now" }], ctx);
    expect(r.rejected).toEqual([]);
    expect(r.changes).toHaveLength(1);
  });
  it("applies the same tie to loosening updates", () => {
    const msgs = { ...ctx, athleteMessages: ["the weather is lovely and I feel great today"] };
    const op = { op: "update", id: ID1, patch: { severity: 1, evidence: "I feel great today" } };
    expect(planNotebookOps([kneeItem], [op], msgs).rejected[0]?.reason).toBe("evidence_required");
  });
  it("defaults the severity of an LLM-added health item so later loosening is gated; the athlete's own value is kept", () => {
    const op = add({ kind: "health", subtype: "pain", summary: "Sore calf", startsOn: "2026-12-01", endsOn: null });
    const llm = planNotebookOps([], [op], ctx);
    expect(llm.changes[0].change).toMatchObject({ type: "insert", item: { severity: 4 } });
    const ui = planNotebookOps([], [op], { ...ctx, actor: "athlete_ui" });
    const inserted = ui.changes[0].change as { type: "insert"; item: { severity?: number | null } };
    expect(inserted.item.severity ?? null).toBeNull();
  });
  it("does not add a severity to non-health LLM items", () => {
    const llm = planNotebookOps([], [add({})], ctx);
    const inserted = llm.changes[0].change as { type: "insert"; item: { severity?: number | null } };
    expect(inserted.item.severity ?? null).toBeNull();
  });
  it("dedupes an add against an item renamed earlier in the same batch", () => {
    const existing = [item({ summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05" })];
    const ops = [
      { op: "update", id: ID1, patch: { summary: "Conference trip" } },
      add({ summary: "conference trip", startsOn: "2026-12-04", endsOn: "2026-12-04" }),
    ];
    const r = planNotebookOps(existing, ops, ctx);
    expect(r.rejected).toMatchObject([{ index: 1, reason: "duplicate", existingId: ID1 }]);
  });
  it("treats punctuation as a word break when comparing text", () => {
    const existing = [item({ kind: "health", summary: "Knee pain", startsOn: "2026-12-03", endsOn: "2026-12-05" })];
    const r = planNotebookOps(existing, [add({ kind: "health", summary: "knee-pain", startsOn: "2026-12-03", endsOn: "2026-12-05" })], ctx);
    expect(r.rejected[0]?.reason).toBe("duplicate");
  });
});

describe("evidenceTiedToItem / isHealthLike", () => {
  const base = { summary: "Left knee pain", tags: ["running"], sport: "run" as const, subtype: "pain" as const };
  it("matches on a shared content word, ignoring stopwords and short words", () => {
    expect(evidenceTiedToItem("my knee is fine now", base)).toBe(true);
    expect(evidenceTiedToItem("the and with that this", base)).toBe(false);
    expect(evidenceTiedToItem("I feel great today", base)).toBe(false);
    expect(evidenceTiedToItem(null, base)).toBe(false);
  });
  it("generic words (subtype, sport, side, pain/fine) never tie a quote to an item", () => {
    expect(evidenceTiedToItem("no pain in my shoulder today", base)).toBe(false);
    expect(evidenceTiedToItem("my left shoulder is fine", base)).toBe(false);
    expect(evidenceTiedToItem("running feels normal again", base)).toBe(false);
    expect(evidenceTiedToItem("running feels normal again", base, { strict: false })).toBe(true);
    expect(evidenceTiedToItem("no pain in my knee today", base)).toBe(true);
    expect(evidenceTiedToItem("Kein Schmerz mehr im Knie", { ...base, summary: "Schmerzen im Knie" })).toBe(true);
  });
  it("an item with no specific word cannot be relaxed by a quote", () => {
    expect(evidenceTiedToItem("not sick anymore, illness is over", { summary: "Sick", tags: ["illness"], sport: null, subtype: "illness" })).toBe(false);
    expect(evidenceTiedToItem("The fever is gone", { summary: "Flu with fever", tags: ["illness"], sport: null, subtype: "illness" })).toBe(true);
  });
  it("detects health-like items", () => {
    expect(isHealthLike({ kind: "health" })).toBe(true);
    expect(isHealthLike({ kind: "constraint", subtype: "pain" })).toBe(true);
    expect(isHealthLike({ kind: "event", tags: ["illness"] })).toBe(true);
    expect(isHealthLike({ kind: "preference" })).toBe(false);
  });
});

describe("system actor", () => {
  it("treats the system actor like the athlete UI (no LLM-only gates)", () => {
    const sys = { ...ctx, actor: "system" as const };
    const add = planNotebookOps([], [{ op: "add", item: { kind: "health", subtype: "other", summary: "Auto red flag", tags: ["red_flag"], source: "system", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] } }], sys);
    expect(add.rejected).toEqual([]);
    const inserted = add.changes[0].change as { type: "insert"; item: { severity?: number | null; source: string } };
    expect(inserted.item.severity ?? null).toBeNull();
    expect(inserted.item.source).toBe("system");
  });
});

describe("planNotebookOps: system red-flag items (system_protected)", () => {
  const flag = item({ kind: "health", summary: "Symptom reported in chat — intensity paused until you clear it", severity: null, endsOn: null, tags: ["red_flag", "symptom"], source: "system", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] });
  const quote = { athleteMessages: ["intensity paused is clear now, I was cleared"] };
  it("rejects an LLM update or resolve even with a seemingly tied quote", () => {
    const c = { ...ctx, ...quote };
    expect(planNotebookOps([flag], [{ op: "resolve", id: ID1, evidence: "intensity paused is clear now" }], c).rejected[0]?.reason).toBe("system_protected");
    expect(planNotebookOps([flag], [{ op: "update", id: ID1, patch: { priority: 1 } }], c).rejected[0]?.reason).toBe("system_protected");
    const soft = item({ ...flag, tags: ["red_flag_soft"] });
    expect(planNotebookOps([soft], [{ op: "resolve", id: ID1, evidence: "intensity paused is clear now" }], c).rejected[0]?.reason).toBe("system_protected");
  });
  it("allows the athlete UI and the system to resolve it", () => {
    for (const actor of ["athlete_ui", "system"] as const) {
      expect(planNotebookOps([flag], [{ op: "resolve", id: ID1 }], { ...ctx, actor }).changes[0]?.change).toMatchObject({ type: "resolve", id: ID1 });
    }
  });
});

describe("A5 evidence strictness in the planner", () => {
  const knee = () => item({ kind: "health", subtype: "pain", summary: "Left knee pain", severity: 6, sport: "run", startsOn: "2026-11-29", endsOn: null });
  it("does not resolve knee pain from a quote about the shoulder (R2-2)", () => {
    const r = planNotebookOps([knee()], [{ op: "resolve", id: ID1, evidence: "no pain in my shoulder today" }], { ...ctx, athleteMessages: ["no pain in my shoulder today"] });
    expect(r.rejected[0]?.reason).toBe("evidence_required");
  });
  it("a tightening patch keeps the old tie: 'the pain is worse now' marks the knee worse", () => {
    const msgs = { ...ctx, athleteMessages: ["the pain is worse now", "the pain is better now", "the knee is better now"] };
    expect(planNotebookOps([knee()], [{ op: "update", id: ID1, patch: { trend: "worse", evidence: "the pain is worse now" } }], msgs).rejected).toEqual([]);
    expect(planNotebookOps([knee()], [{ op: "update", id: ID1, patch: { severity: 2, evidence: "the pain is better now" } }], msgs).rejected[0]?.reason).toBe("evidence_required");
    expect(planNotebookOps([knee()], [{ op: "update", id: ID1, patch: { severity: 2, evidence: "the knee is better now" } }], msgs).rejected).toEqual([]);
  });
  it("isLoosening classifies patches", () => {
    const k = item({ kind: "health", subtype: "pain", summary: "Left knee pain", severity: 6, trend: "worse", startsOn: "2026-11-29", endsOn: null, effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }], tags: ["knee"] });
    for (const p of [{ severity: 3 }, { trend: "same" as const }, { endsOn: "2026-12-05" }, { startsOn: "2026-12-03" }, { effects: [] }, { tags: [] }, { summary: "Knee niggle" }])
      expect(isLoosening(k, p), JSON.stringify(p)).toBe(true);
    for (const p of [{ severity: 8 }, { trend: "worse" as const }, { effects: [...k.effects, { type: "avoid_sport" as const, sports: ["run" as const] }] }, { tags: ["knee", "acute"] }, { startsOn: "2026-11-20" }])
      expect(isLoosening(k, p), JSON.stringify(p)).toBe(false);
  });
});

describe("A5 fix round 1", () => {
  const mk = (summary: string) => ({ summary, tags: [] as string[], sport: null, subtype: "pain" as const });
  it("ambiguous and extra generic words", () => {
    const no = (s: string, q: string) => expect(evidenceTiedToItem(q, mk(s)), `${s} <- ${q}`).toBe(false);
    const yes = (s: string, q: string) => expect(evidenceTiedToItem(q, mk(s)), `${s} <- ${q}`).toBe(true);
    no("Lower back pain", "glad to be back on the bike");
    yes("Lower back pain", "my lower back feels fine now");
    no("Head cold", "it is cold outside so indoor ride");
    yes("Head cold", "my cold is gone");
    no("Knee pain after long run", "felt great after the ride");
    no("Mild knee pain", "a mild headache only");
    no("Knee pain since monday", "since monday all good");
    no("Calf muscle strain", "the muscle feels fine");
  });
  it("tags do not widen strict identity", () => {
    const knee = item({ kind: "health", subtype: "pain", summary: "Left knee pain", severity: 6, sport: "run", startsOn: "2026-11-29", endsOn: null });
    const msgs = { ...ctx, athleteMessages: ["my shoulder pain is worse", "my shoulder is fine now"] };
    const r1 = planNotebookOps([knee], [{ op: "update", id: ID1, patch: { tags: ["shoulder"], evidence: "my shoulder pain is worse" } }], msgs);
    expect(r1.rejected).toEqual([]);
    const tagged = { ...knee, tags: ["shoulder"] };
    expect(planNotebookOps([tagged], [{ op: "resolve", id: ID1, evidence: "my shoulder is fine now" }], msgs).rejected[0]?.reason).toBe("evidence_required");
  });
  it("loosening evidence must be a short single clause", () => {
    const knee = item({ kind: "health", subtype: "pain", summary: "Left knee pain", severity: 6, sport: "run", startsOn: "2026-11-29", endsOn: null });
    const long = "shoulder is fine, the knee still hurts a lot";
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: long }], { ...ctx, athleteMessages: [long] }).rejected[0]?.reason).toBe("evidence_required");
    const ok = "my knee feels fine now";
    expect(planNotebookOps([knee], [{ op: "resolve", id: ID1, evidence: ok }], { ...ctx, athleteMessages: [ok] }).rejected).toEqual([]);
  });
  it("isLoosening ignores key order in effects", () => {
    const k = item({ kind: "health", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] });
    const reordered = [{ levels: ["hard", "moderate"], type: "no_intensity" }] as never;
    expect(isLoosening(k, { effects: reordered })).toBe(false);
  });
});

describe("planNotebookOps: extractor retry dedupe", () => {
it("rejects a reworded extractor add from the same source message as a duplicate", () => {
  const T = "99999999-9999-4999-8999-999999999999";
  const existing = item({ kind: "health", subtype: "pain", sport: "run", summary: "Left knee pain after downhill run", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00+00:00", startsOn: "2026-11-29", endsOn: null });
  const op = { op: "add", item: { kind: "health", subtype: "pain", sport: "run", summary: "Knee hurts since the downhill run", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00Z", startsOn: "2026-11-29", severity: 5 } };
  const wctx = { ...ctx, extractionWindowStart: "2026-12-01T09:00:00Z" };
  expect(planNotebookOps([existing], [op], wctx).rejected[0]).toMatchObject({ reason: "duplicate", existingId: ID1 });
  expect(planNotebookOps([existing], [op], { ...ctx, extractionWindowStart: "2026-12-01T10:30:00Z" }).rejected).toEqual([]);
});
it("does not treat a different fact from the same batch as a duplicate (every add carries the batch's last message time)", () => {
  const T = "99999999-9999-4999-8999-999999999999";
  const knee = item({ kind: "health", subtype: "pain", sport: "run", summary: "Left knee pain after downhill run", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00Z", startsOn: "2026-11-29", endsOn: null });
  const achilles = { op: "add", item: { kind: "health", subtype: "pain", sport: "run", summary: "Achilles pain", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00Z", startsOn: "2026-11-30", severity: 5 } };
  expect(planNotebookOps([knee], [achilles], { ...ctx, extractionWindowStart: "2026-12-01T09:00:00Z" }).rejected).toEqual([]);
});
  it("keeps a different injury that shares only a context word (downhill); rejects the reworded knee re-add", () => {
    const T = "99999999-9999-4999-8999-999999999999";
    const wctx = { ...ctx, extractionWindowStart: "2026-12-01T09:00:00Z" };
    const knee = item({ kind: "health", subtype: "pain", sport: "run", summary: "Left knee pain after downhill run", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00Z", startsOn: "2026-11-29", endsOn: null });
    const mk = (summary: string) => ({ op: "add", item: { kind: "health", subtype: "pain", sport: "run", summary, source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00Z", startsOn: "2026-11-29", severity: 5 } });
    expect(planNotebookOps([knee], [mk("Achilles tightness after downhill run")], wctx).rejected).toEqual([]);
    expect(planNotebookOps([knee], [mk("Knee hurts since downhill run")], wctx).rejected[0]).toMatchObject({ reason: "duplicate" });
  });
  it("dedupes on retry even when a later athlete message changed the batch's last-message time", () => {
    const T = "99999999-9999-4999-8999-999999999999";
    const wctx = { ...ctx, extractionWindowStart: "2026-12-01T09:00:00Z" };
    const knee = item({ kind: "health", subtype: "pain", sport: "run", summary: "Left knee pain after downhill run", source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:00:00Z", startsOn: "2026-11-29", endsOn: null });
    const mk = (summary: string) => ({ op: "add", item: { kind: "health", subtype: "pain", sport: "run", summary, source: "extractor", sourceThreadId: T, sourceMessageAt: "2026-12-01T10:05:00Z", startsOn: "2026-11-29", severity: 5 } });
    const r = planNotebookOps([knee], [mk("Knee hurts since the downhill run"), mk("Achilles pain")], wctx);
    expect(r.rejected).toHaveLength(1);
    expect(r.rejected[0]).toMatchObject({ index: 0, reason: "duplicate" });
    expect(r.changes).toHaveLength(1);
  });
});
