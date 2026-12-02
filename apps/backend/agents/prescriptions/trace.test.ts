import { describe, it, expect } from "vitest";
import { buildTrace, explainTrace, type TraceInput } from "./trace.js";

const base: TraceInput = {
  at: "2026-12-02T06:00:00.000Z", source: "daily", intent: "system", outcome: "updated", committed: false, confirmed: false, readiness: "high",
  limits: [], applied: [], plannedSession: false, fallbackUsed: false, adaptedReason: null, redFlag: "none", model: "m1",
};

describe("buildTrace", () => {
  it("derives the lock state and truncates notebook summaries", () => {
    expect(buildTrace({ ...base, committed: true, confirmed: true }).lock).toBe("both");
    expect(buildTrace({ ...base, committed: true }).lock).toBe("pushed");
    expect(buildTrace({ ...base, confirmed: true }).lock).toBe("confirmed");
    expect(buildTrace(base).lock).toBe("none");
    const t = buildTrace({ ...base, applied: [{ ref: "abcd1234", summary: "x".repeat(200), effects: [] }] });
    expect(t.notebook[0].summary.length).toBe(80);
    expect(t.v).toBe(1);
  });
});

describe("progress lines", () => {
  it("are carried (max 3) and explained", () => {
    const t = buildTrace({ ...base, progress: ["vo2max target 22 min"] });
    expect(t.progress).toEqual(["vo2max target 22 min"]);
    expect(explainTrace(t)).toContain("Progression: vo2max target 22 min.");
    expect(buildTrace({ ...base, progress: ["a", "b", "c", "d"] }).progress).toHaveLength(3);
    expect(buildTrace(base).progress).toEqual([]);
  });
});

describe("explainTrace", () => {
  it("explains a kept locked workout", () => {
    expect(explainTrace(buildTrace({ ...base, outcome: "kept", committed: true }))).toEqual([
      "Kept your workout as it was: it is already pushed to Intervals and today's readiness does not require a change.",
    ]);
    expect(explainTrace(buildTrace({ ...base, outcome: "kept", confirmed: true }))[0]).toContain("confirmed in chat");
  });
  it("does not claim a push or confirmation for a kept, unlocked day", () => {
    const lines = explainTrace(buildTrace({ ...base, outcome: "kept" }));
    expect(lines).toEqual(["Kept the existing plan for this day."]);
    expect(lines.join(" ")).not.toMatch(/pushed|confirmed/);
  });
  it("explains the source, limits, notebook items, planned session and fallback", () => {
    const lines = explainTrace(buildTrace({
      ...base, source: "regenerate", intent: "athlete", limits: ["No hard intensity", "Maximum duration: 45 min"],
      applied: [{ ref: "abcd1234", summary: "Left knee pain", effects: ["no moderate/hard intensity"] }], plannedSession: true, fallbackUsed: true,
    }));
    expect(lines).toEqual(expect.arrayContaining([
      "Regenerated at your request.",
      "Limits applied: No hard intensity; Maximum duration: 45 min.",
      "Based on your notebook: Left knee pain.",
      "It uses the session you said you wanted.",
      "The coach could not produce a workout within these limits, so a simple, safe session was used instead.",
    ]));
  });
  it("explains a safety replacement and a red flag", () => {
    const lines = explainTrace(buildTrace({ ...base, intent: "safety", adaptedReason: "hard intensity is not allowed", redFlag: "soft" }));
    expect(lines).toEqual(expect.arrayContaining([
      "Replaced for safety: hard intensity is not allowed.",
      "Your recovery markers are off baseline, so intensity is paused for a couple of days.",
    ]));
  });
  it("always has at least one line", () => {
    expect(explainTrace(buildTrace(base)).length).toBeGreaterThan(0);
  });
});
