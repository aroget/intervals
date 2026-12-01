import { describe, it, expect } from "vitest";
import { describeEffect, describeItem, describeWindow, refFor } from "./render.js";
import type { NotebookItem } from "./types.js";

const item = (o: Partial<NotebookItem> = {}): NotebookItem => ({
  id: "abcd1234-aaaa-4aaa-8aaa-aaaaaaaaaaaa", athleteId: "a", kind: "health", summary: "Left knee pain", startsOn: "2026-11-29", endsOn: null,
  status: "active", resolvedAt: null, priority: 0, effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }], tags: [], subtype: "pain",
  severity: 5, sport: "run", trend: "worse", evidence: null, source: "chat", sourceThreadId: null, sourceMessageAt: null,
  createdAt: "2026-11-29T10:00:00Z", updatedAt: "2026-11-29T10:00:00Z", ...o,
});

describe("render", () => {
  it("refFor is the first 8 id chars", () => expect(refFor("abcd1234-aaaa")).toBe("abcd1234"));
  it("describes every effect type", () => {
    expect(describeEffect({ type: "unavailable" })).toBe("unavailable");
    expect(describeEffect({ type: "max_duration", minutes: 45 })).toBe("max 45 min");
    expect(describeEffect({ type: "no_intensity", levels: ["hard"] })).toBe("no hard intensity");
    expect(describeEffect({ type: "avoid_sport", sports: ["run", "swim"] })).toBe("avoid run/swim");
    expect(describeEffect({ type: "planned_session", sport: "bike", durationMin: 45, intensity: "easy" })).toBe("planned: 45 min easy bike");
  });
  it("describes windows", () => {
    expect(describeWindow({ startsOn: "2026-12-03", endsOn: "2026-12-03" })).toBe("on 2026-12-03");
    expect(describeWindow({ startsOn: "2026-12-03", endsOn: "2026-12-05" })).toBe("2026-12-03 to 2026-12-05");
    expect(describeWindow({ startsOn: "2026-12-03", endsOn: null })).toBe("since 2026-12-03");
    expect(describeWindow({ startsOn: null, endsOn: "2026-12-05" })).toBe("until 2026-12-05");
    expect(describeWindow({ startsOn: null, endsOn: null })).toBe("open-ended");
  });
  it("describes an item with its ref", () => {
    expect(describeItem(item())).toBe("[#abcd1234] Left knee pain (since 2026-11-29; severity 5/10; worse; run; no moderate/hard intensity)");
  });
});
