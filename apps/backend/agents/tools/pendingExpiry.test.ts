import { describe, it, expect } from "vitest";
import { computeExpiry, DEFAULT_PENDING_TTL_MIN } from "./pendingExpiry.js";

describe("computeExpiry", () => {
  const now = new Date("2026-12-01T10:00:00.000Z");
  it("defaults to 30 minutes", () => {
    expect(DEFAULT_PENDING_TTL_MIN).toBe(30);
    expect(computeExpiry(now)).toBe("2026-12-01T10:30:00.000Z");
  });
  it("supports longer proposals (e.g. 48 hours)", () => {
    expect(computeExpiry(now, 48 * 60)).toBe("2026-12-03T10:00:00.000Z");
  });
});
