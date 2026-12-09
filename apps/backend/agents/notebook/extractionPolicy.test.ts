// apps/backend/agents/notebook/extractionPolicy.test.ts
import { describe, it, expect } from "vitest";
import { watermarkAfter } from "./extractionPolicy.js";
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
