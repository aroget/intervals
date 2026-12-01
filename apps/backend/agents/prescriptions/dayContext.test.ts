import { describe, it, expect } from "vitest";
import type { DayEffects, EffectThresholds } from "../notebook/effects.js";
import type { NotebookItem } from "../notebook/types.js";
import { appliedItems, composeDayContext, constraintsForDay, limitsText, plannedSessionFor } from "./dayContext.js";

const th: EffectThresholds = { painStopSeverity: 4, painClearSeverity: 2, painClearDays: 2, illnessReturnDays: 3, illnessReturnCapFraction: 0.6 };
const fx = (o: Partial<DayEffects> = {}): DayEffects => ({
  unavailable: false, maxDurationMin: null, durationFractionCap: null, noIntensity: [], sportRestrictions: {}, avoidSports: [], plannedSessions: [], reasons: [], ...o,
});
const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: "abcd1234-aaaa-4aaa-8aaa-aaaaaaaaaaaa", athleteId: "a", kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05",
  status: "active", resolvedAt: null, priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null,
  source: "chat", sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", ...o,
});

describe("constraintsForDay", () => {
  it("is just the readiness constraints when no effects apply", () => {
    expect(constraintsForDay("low", fx(), 90)).toMatchObject({ restOnly: false, noIntensity: ["hard"], maxDurationMin: null, avoidSports: [] });
  });
  it("unavailable makes the day rest-only; readiness rest does too", () => {
    expect(constraintsForDay("high", fx({ unavailable: true }), 90).restOnly).toBe(true);
    expect(constraintsForDay("rest", fx(), 90).restOnly).toBe(true);
  });
  it("takes the strictest duration cap: explicit minutes and the illness fraction of today's max", () => {
    expect(constraintsForDay("high", fx({ maxDurationMin: 45 }), 90).maxDurationMin).toBe(45);
    expect(constraintsForDay("high", fx({ durationFractionCap: 0.6 }), 90).maxDurationMin).toBe(54);
    expect(constraintsForDay("high", fx({ maxDurationMin: 60, durationFractionCap: 0.5 }), 90).maxDurationMin).toBe(45);
  });
  it("unions intensity bans, merges sport restrictions and avoided sports, and records notebook reasons", () => {
    const c = constraintsForDay("low", fx({ noIntensity: ["moderate"], sportRestrictions: { run: ["moderate", "hard"] }, avoidSports: ["swim"], reasons: [{ itemId: "i1", summary: "Left knee pain" }] }), 90);
    expect(c.noIntensity.sort()).toEqual(["hard", "moderate"]);
    expect(c.sportRestrictions).toEqual({ run: ["moderate", "hard"] });
    expect(c.avoidSports).toEqual(["swim"]);
    expect(c.reasons).toEqual(["readiness is low", "notebook: Left knee pain"]);
  });
});

describe("plannedSessionFor", () => {
  const planned = (o: Record<string, unknown> = {}) => ({ sport: "bike", durationMin: 45, intensity: "easy" as const, itemId: "i1", ...o });
  it("uses a planned session that respects every limit", () => {
    const r = plannedSessionFor(fx({ plannedSessions: [planned()] }), constraintsForDay("high", fx(), 90));
    expect(r.session).toMatchObject({ sport: "bike", durationMin: 45 });
    expect(r.skipped).toEqual([]);
  });
  it("never overrides a limit: a planned hard session on a no-hard day is skipped with the reason", () => {
    const f = fx({ plannedSessions: [planned({ intensity: "hard", itemId: "i2" })] });
    const r = plannedSessionFor(f, constraintsForDay("low", f, 90));
    expect(r.session).toBeNull();
    expect(r.skipped).toEqual([{ itemId: "i2", reasons: ["hard intensity is not allowed"] }]);
  });
  it("falls through to the next planned session that fits", () => {
    const f = fx({ plannedSessions: [planned({ durationMin: 120, itemId: "i1" }), planned({ durationMin: 40, itemId: "i2" })], maxDurationMin: 60 });
    expect(plannedSessionFor(f, constraintsForDay("high", f, 90)).session?.itemId).toBe("i2");
  });
});

describe("limitsText", () => {
  it("is empty when nothing is limited and lists every limit otherwise", () => {
    expect(limitsText(constraintsForDay("high", fx(), 90))).toEqual([]);
    expect(limitsText(constraintsForDay("rest", fx(), 90))).toContain("REST ONLY — no training today");
    const lines = limitsText(constraintsForDay("low", fx({ maxDurationMin: 45, avoidSports: ["swim"], sportRestrictions: { run: ["moderate", "hard"] } }), 90));
    expect(lines).toEqual(expect.arrayContaining(["Maximum duration: 45 min", "No hard intensity", "Avoid: swim", "run: no moderate/hard intensity"]));
  });
});

describe("appliedItems / composeDayContext", () => {
  it("lists the notebook items that contributed, with short summaries and effect text", () => {
    const knee = item({ kind: "health", subtype: "pain", severity: 6, sport: "run", summary: "Left knee pain", startsOn: "2026-12-01", endsOn: null, updatedAt: "2026-12-02T08:00:00Z" });
    const ctx = composeDayContext([knee], th, "2026-12-02", "high", 90);
    expect(ctx.constraints.sportRestrictions).toEqual({ run: ["moderate", "hard"] });
    expect(ctx.applied).toEqual([{ ref: "abcd1234", summary: "Left knee pain", effects: [] }]);
    expect(appliedItems([knee], ctx.effects)).toEqual(ctx.applied);
  });
  it("skips a planned hard run that the pain restriction forbids and says why", () => {
    const knee = item({ kind: "health", subtype: "pain", severity: 6, sport: "run", summary: "Left knee pain", startsOn: "2026-12-01", endsOn: null });
    const plan = item({ id: "bbbb2222-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "intent", summary: "Hard run", startsOn: "2026-12-02", endsOn: "2026-12-02", effects: [{ type: "planned_session", sport: "run", durationMin: 40, intensity: "hard" }] });
    const ctx = composeDayContext([knee, plan], th, "2026-12-02", "high", 90);
    expect(ctx.planned).toBeNull();
    expect(ctx.skippedPlanned[0].reasons).toEqual(["hard run is not allowed"]);
  });
});
