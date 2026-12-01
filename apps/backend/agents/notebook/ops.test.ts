// apps/backend/agents/notebook/ops.test.ts
import { describe, it, expect } from "vitest";
import { planNotebookOps, expiredItemIds, type OpsContext } from "./ops.js";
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
    const knee = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null, effects: [{ type: "no_intensity", levels: ["hard"] }] });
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
  const knee = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null });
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
});

describe("hardening: evidence quoting", () => {
  const knee = item({ kind: "health", subtype: "pain", severity: 6, endsOn: null });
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
    const knee = item({ kind: "health", severity: 6, endsOn: null, effects: [{ type: "no_intensity", levels: ["hard"] }] });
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
