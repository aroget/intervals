// apps/backend/agents/notebook/types.test.ts
import { describe, it, expect } from "vitest";
import { EffectSchema, ItemPatchSchema, NewItemSchema, NotebookOpSchema } from "./types.js";

describe("EffectSchema", () => {
  it("accepts the five closed effects", () => {
    expect(EffectSchema.safeParse({ type: "unavailable" }).success).toBe(true);
    expect(EffectSchema.safeParse({ type: "max_duration", minutes: 45 }).success).toBe(true);
    expect(EffectSchema.safeParse({ type: "no_intensity", levels: ["hard"] }).success).toBe(true);
    expect(EffectSchema.safeParse({ type: "avoid_sport", sports: ["run"] }).success).toBe(true);
    expect(
      EffectSchema.safeParse({ type: "planned_session", sport: "bike", durationMin: 45, intensity: "easy" }).success,
    ).toBe(true);
  });
  it("rejects unknown effect types and out-of-range values", () => {
    expect(EffectSchema.safeParse({ type: "volume_scale", factor: 2 }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "max_duration", minutes: -1 }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "max_duration", minutes: 9999 }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "no_intensity", levels: [] }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "no_intensity", levels: ["easy"] }).success).toBe(false);
    expect(EffectSchema.safeParse({ type: "avoid_sport", sports: ["curling"] }).success).toBe(false);
  });
});

describe("NewItemSchema", () => {
  const base = { kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05" };
  it("accepts a minimal item and fills defaults", () => {
    const r = NewItemSchema.parse(base);
    expect(r.effects).toEqual([]);
    expect(r.tags).toEqual([]);
    expect(r.priority).toBe(0);
    expect(r.source).toBe("chat");
  });
  it("rejects bad dates, empty or oversized text, and bad severity", () => {
    expect(NewItemSchema.safeParse({ ...base, startsOn: "2026-02-30" }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, summary: "  " }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, summary: "x".repeat(281) }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, severity: 11 }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, kind: "memory" }).success).toBe(false);
  });
});

describe("NotebookOpSchema", () => {
  it("parses add / update / resolve", () => {
    expect(NotebookOpSchema.safeParse({ op: "add", item: { kind: "health", summary: "Sore knee", subtype: "pain", severity: 5 } }).success).toBe(true);
    expect(NotebookOpSchema.safeParse({ op: "update", id: "11111111-1111-4111-8111-111111111111", patch: { severity: 3 } }).success).toBe(true);
    expect(NotebookOpSchema.safeParse({ op: "resolve", id: "11111111-1111-4111-8111-111111111111", evidence: "knee is fine now" }).success).toBe(true);
  });
  it("rejects an update with an empty patch and a non-uuid id", () => {
    expect(NotebookOpSchema.safeParse({ op: "update", id: "11111111-1111-4111-8111-111111111111", patch: {} }).success).toBe(false);
    expect(NotebookOpSchema.safeParse({ op: "resolve", id: "abc" }).success).toBe(false);
  });
});

describe("ItemPatchSchema", () => {
  it("carries only provided keys (no injected defaults)", () => {
    expect(ItemPatchSchema.parse({ severity: 3 })).toEqual({ severity: 3 });
  });
});

describe("NewItemSchema.sourceMessageAt", () => {
  const base = { kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05" };
  it("must be an ISO datetime when present", () => {
    expect(NewItemSchema.safeParse({ ...base, sourceMessageAt: "yesterday" }).success).toBe(false);
    expect(NewItemSchema.safeParse({ ...base, sourceMessageAt: "2026-12-01T10:00:00+00:00" }).success).toBe(true);
    expect(NewItemSchema.safeParse({ ...base, sourceMessageAt: null }).success).toBe(true);
  });
});
