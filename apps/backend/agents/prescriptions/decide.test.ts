import { describe, it, expect } from "vitest";
import { constraintsFromReadiness } from "./constraints.js";
import { decideWrite, isLocked, planDailyWrite, type ExistingRx } from "./decide.js";

const row = (o: Partial<ExistingRx> = {}): ExistingRx => ({ committedAt: null, athleteConfirmedAt: null, providerEventId: null, sport: "bike", durationMin: 60, intensity: "hard", ...o });
const pushed = row({ committedAt: "2026-12-01T07:00:00Z", providerEventId: "e1" });
const confirmed = row({ athleteConfirmedAt: "2026-12-01T08:00:00Z" });

describe("isLocked", () => {
  it("is locked when committed or confirmed", () => {
    expect(isLocked(row())).toBe(false);
    expect(isLocked(pushed)).toBe(true);
    expect(isLocked(confirmed)).toBe(true);
    expect(isLocked(null)).toBe(false);
  });
});

describe("decideWrite", () => {
  it("inserts when there is no row (and records a chat confirmation)", () => {
    expect(decideWrite(null, { intent: "system", source: "daily" })).toEqual({ action: "insert", confirmedAt: "none", adaptedReason: null });
    expect(decideWrite(null, { intent: "athlete", source: "regenerate", confirmed: true })).toEqual({ action: "insert", confirmedAt: "set", adaptedReason: null });
  });
  it("updates an unlocked row in place for any intent", () => {
    expect(decideWrite(row(), { intent: "system", source: "replan" })).toEqual({ action: "update", confirmedAt: "keep", syncPending: false, adaptedReason: null });
  });
  it("never lets a system write change a locked row", () => {
    expect(decideWrite(pushed, { intent: "system", source: "daily" })).toEqual({ action: "skip", reason: "locked" });
    expect(decideWrite(confirmed, { intent: "system", source: "replan" })).toEqual({ action: "skip", reason: "locked" });
  });
  it("lets an athlete action change a pushed row and flags the Intervals event for sync", () => {
    expect(decideWrite(pushed, { intent: "athlete", source: "force" })).toEqual({ action: "update", confirmedAt: "clear", syncPending: true, adaptedReason: null });
    expect(decideWrite(pushed, { intent: "athlete", source: "regenerate", confirmed: true })).toEqual({ action: "update", confirmedAt: "set", syncPending: true, adaptedReason: null });
  });
  it("lets a safety write change a locked row, clears the confirmation and records the reason", () => {
    expect(decideWrite(confirmed, { intent: "safety", source: "daily", adaptedReason: "readiness is low" })).toEqual({ action: "update", confirmedAt: "clear", syncPending: false, adaptedReason: "readiness is low" });
    expect(decideWrite(pushed, { intent: "safety", source: "daily", adaptedReason: "readiness is rest" })).toMatchObject({ syncPending: true, adaptedReason: "readiness is rest" });
  });
});

describe("planDailyWrite", () => {
  it("does not regenerate a locked rest row with an empty phase under rest constraints", async () => {
    const { constraintsFromReadiness } = await import("./constraints.js");
    const ex: ExistingRx = { committedAt: "2026-01-01T00:00:00Z", athleteConfirmedAt: null, providerEventId: null, sport: "rest", durationMin: 0, intensity: "rest", structure: "", phases: [{ durationMin: 0, intensityPct: 0 }] };
    expect(planDailyWrite(ex, constraintsFromReadiness("rest"), { force: false, isToday: true }).generate).toBe(false);
  });
  const ok = constraintsFromReadiness("high");
  const low = constraintsFromReadiness("low");
  it("generates when there is no row or it is unlocked (system intent)", () => {
    expect(planDailyWrite(null, ok, { force: false, isToday: true })).toEqual({ generate: true, intent: "system", reason: null });
    expect(planDailyWrite(row(), ok, { force: false, isToday: true })).toEqual({ generate: true, intent: "system", reason: null });
  });
  it("keeps an existing row for a non-today date unless forced", () => {
    expect(planDailyWrite(row(), ok, { force: false, isToday: false }).generate).toBe(false);
    expect(planDailyWrite(row(), ok, { force: true, isToday: false }).generate).toBe(true);
  });
  it("skips generation for a locked row that still satisfies the day's constraints", () => {
    expect(planDailyWrite(pushed, ok, { force: false, isToday: true })).toEqual({ generate: false, intent: "system", reason: null });
    expect(planDailyWrite({ ...pushed, intensity: "easy" }, low, { force: false, isToday: true }).generate).toBe(false);
  });
  it("generates with safety intent when a locked row violates the constraints", () => {
    expect(planDailyWrite(pushed, low, { force: false, isToday: true })).toEqual({ generate: true, intent: "safety", reason: "hard intensity is not allowed" });
  });
  it("force on a locked row is an athlete action", () => {
    expect(planDailyWrite(pushed, ok, { force: true, isToday: true })).toEqual({ generate: true, intent: "athlete", reason: null });
  });
});
