import { describe, it, expect } from "vitest";
import { scoreFixture, type Fixture } from "./evalScore.js";
import type { PlannedChange } from "./ops.js";

const base = (expect_: Fixture["expect"]): Fixture => ({ name: "t", timeZone: "UTC", now: "2026-12-01T10:00:00Z", messages: [], expect: expect_, gold: {} });
const insert = (item: Record<string, unknown>): PlannedChange => ({ type: "insert", item: { kind: "health", summary: "x", priority: 0, effects: [], tags: [], source: "extractor", ...item } as never });

describe("scoreFixture", () => {
  it("passes a matching add and fails a wrong date", () => {
    const f = base({ adds: [{ kindIn: ["health"], subtypeIn: ["pain"], startsOn: "2026-11-29", effectTypes: ["no_intensity"] }] });
    const good = insert({ subtype: "pain", startsOn: "2026-11-29", effects: [{ type: "no_intensity", levels: ["hard"] }] });
    expect(scoreFixture(f, [good]).pass).toBe(true);
    expect(scoreFixture(f, [insert({ subtype: "pain", startsOn: "2026-11-30", effects: [{ type: "no_intensity", levels: ["hard"] }] })]).pass).toBe(false);
  });
  it("noWrites fails on any change; extra adds fail", () => {
    expect(scoreFixture(base({ noWrites: true }), [insert({})]).pass).toBe(false);
    expect(scoreFixture(base({ noWrites: true }), []).pass).toBe(true);
    expect(scoreFixture(base({ adds: [{ kindIn: ["health"] }] }), [insert({}), insert({})]).failures).toContain("unexpected extra add");
  });
  it("checks resolves and updates", () => {
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    expect(scoreFixture(base({ resolves: [id] }), [{ type: "resolve", id, evidence: "x y" }]).pass).toBe(true);
    expect(scoreFixture(base({ resolves: [id] }), []).pass).toBe(false);
    expect(scoreFixture(base({ updates: [{ id, patch: { severity: 7 } }] }), [{ type: "update", id, patch: { severity: 7, trend: "worse" } }]).pass).toBe(true);
    expect(scoreFixture(base({ updates: [{ id, patch: { severity: 7 } }] }), [{ type: "update", id, patch: { severity: 6 } }]).pass).toBe(false);
  });
});
