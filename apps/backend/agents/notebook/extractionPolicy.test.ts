// apps/backend/agents/notebook/extractionPolicy.test.ts
import { describe, it, expect } from "vitest";
import { watermarkAfter, advanceSeqAfter } from "./extractionPolicy.js";
const now = new Date("2026-12-02T12:00:00Z");
describe("watermarkAfter", () => {
  it("advances on success; holds a partial failure so no health fact is lost (re-adds are deduplicated)", () => {
    expect(watermarkAfter({ applied: 2, failed: 0, oldestMessageAt: "2026-12-02T11:00:00Z", now, threw: false })).toBe("advance");
    expect(watermarkAfter({ applied: 1, failed: 1, oldestMessageAt: "2026-12-02T11:00:00Z", now, threw: false })).toBe("hold");
    expect(watermarkAfter({ applied: 1, failed: 1, oldestMessageAt: "2026-11-30T11:00:00Z", now, threw: false })).toBe("advance");
  });
  it("holds a total failure for retry until the batch is 48 h old, then gives up (messages stay in the chat)", () => {
    expect(watermarkAfter({ applied: 0, failed: 2, oldestMessageAt: "2026-12-02T11:00:00Z", now, threw: false })).toBe("hold");
    expect(watermarkAfter({ applied: 0, failed: 0, oldestMessageAt: "2026-12-02T11:00:00Z", now, threw: true })).toBe("hold");
    expect(watermarkAfter({ applied: 0, failed: 2, oldestMessageAt: "2026-11-30T11:00:00Z", now, threw: false })).toBe("advance");
    expect(watermarkAfter({ applied: 0, failed: 0, oldestMessageAt: "2026-11-30T11:00:00Z", now, threw: true })).toBe("advance");
  });
});

describe("advanceSeqAfter", () => {
  const row = (seq: number, createdAt: string) => ({ seq, createdAt });
  it("advances to the last row on success", () => {
    expect(advanceSeqAfter({ rows: [row(1, "2026-12-02T11:00:00Z"), row(2, "2026-12-02T11:59:00Z")], failed: 0, threw: false, now })).toBe(2);
  });
  it("on failure gives up only on rows at least 48 h old (exactly 48 h counts)", () => {
    const rows = [row(1, "2026-11-29T12:00:00Z"), row(2, "2026-11-30T12:00:00Z"), row(3, "2026-12-02T11:55:00Z")];
    expect(advanceSeqAfter({ rows, failed: 1, threw: false, now })).toBe(2);
    expect(advanceSeqAfter({ rows, failed: 0, threw: true, now })).toBe(2);
  });
  it("holds when the newest message is minutes old and nothing is old enough", () => {
    expect(advanceSeqAfter({ rows: [row(5, "2026-12-02T11:55:00Z")], failed: 2, threw: false, now })).toBeNull();
    expect(advanceSeqAfter({ rows: [row(1, "2026-11-30T12:00:01Z"), row(2, "2026-12-02T11:55:00Z")], failed: 1, threw: false, now })).toBeNull();
  });
});
