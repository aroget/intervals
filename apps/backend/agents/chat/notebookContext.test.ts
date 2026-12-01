import { describe, it, expect } from "vitest";
import { renderNotebookBlock } from "./notebookContext.js";
import type { NotebookItem } from "../notebook/types.js";

const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: "abcd1234-aaaa-4aaa-8aaa-aaaaaaaaaaaa", athleteId: "a", kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05",
  status: "active", resolvedAt: null, priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null,
  source: "chat", sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", ...o,
});

describe("renderNotebookBlock", () => {
  it("groups active items by section with refs", () => {
    const out = renderNotebookBlock([
      item({}),
      item({ id: "bbbb2222-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "health", subtype: "pain", summary: "Left knee pain", severity: 5, startsOn: "2026-11-29", endsOn: null }),
      item({ id: "cccc3333-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "preference", summary: "Dislikes treadmills", startsOn: null, endsOn: null }),
    ]);
    expect(out).toContain("ACTIVE HEALTH:\n- [#bbbb2222] Left knee pain");
    expect(out).toContain("CONSTRAINTS:\n- [#abcd1234] Away for work");
    expect(out).toContain("PREFERENCES:\n- [#cccc3333] Dislikes treadmills");
    expect(out.indexOf("ACTIVE HEALTH")).toBeLessThan(out.indexOf("CONSTRAINTS"));
  });
  it("omits resolved and expired items and says so when empty", () => {
    const out = renderNotebookBlock([item({ status: "resolved" }), item({ status: "expired" })]);
    expect(out).toContain("Nothing recorded yet.");
    expect(out).not.toContain("Away for work");
  });
  it("contains no clock timestamps (the block sits in a cached prompt prefix)", () => {
    expect(renderNotebookBlock([item({})])).not.toMatch(/\d{2}:\d{2}/);
  });
  it("accepts a custom header", () => {
    expect(renderNotebookBlock([], "CUSTOM HEADER:").startsWith("CUSTOM HEADER:")).toBe(true);
  });
});
