import { describe, it, expect } from "vitest";
import { shouldRefreshThreadSummary } from "./summaryPolicy.js";

describe("shouldRefreshThreadSummary", () => {
  it("waits until the first threshold when no summary exists", () => {
    expect(shouldRefreshThreadSummary(19, null)).toBe(false);
    expect(shouldRefreshThreadSummary(20, null)).toBe(true);
  });
  it("refreshes only after `step` more messages once a summary exists", () => {
    expect(shouldRefreshThreadSummary(39, 20)).toBe(false);
    expect(shouldRefreshThreadSummary(40, 20)).toBe(true);
  });
  it("never writes twice for the same count (the per-turn-insert bug)", () => {
    expect(shouldRefreshThreadSummary(22, 22)).toBe(false);
  });
});
