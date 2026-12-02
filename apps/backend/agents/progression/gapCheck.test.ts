import { describe, it, expect } from "vitest";
import { evaluateGap } from "./gapCheck.js";

describe("evaluateGap", () => {
  it("achieved and past due", () => {
    expect(evaluateGap({ current: 260, target: 260, targetDate: "2027-02-15", today: "2026-12-01" }).verdict).toBe("achieved");
    expect(evaluateGap({ current: 241, target: 260, targetDate: "2026-11-01", today: "2026-12-01" }).verdict).toBe("past_due");
  });
  it("a goal that needs a bit more than a typical ramp is a stretch, with scenarios", () => {
    const r = evaluateGap({ current: 241, target: 260, targetDate: "2027-02-15", today: "2026-12-01" });
    expect(r.verdict).toBe("stretch");
    expect(r.weeksLeft).toBeCloseTo(10.9, 1);
    expect(r.blocksLeft).toBeCloseTo(2.7, 1);
    expect(r.requiredPctPerBlock).toBeCloseTo(0.028, 3);
    expect(r.scenarios.map((s) => s.label)).toEqual(["conservative", "typical", "ceiling"]);
    expect(r.scenarios[1].ftp).toBeGreaterThan(250);
    expect(r.scenarios[1].ftp).toBeLessThan(258);
    expect(r.message).toContain("260 W");
    expect(r.message).toContain("241 W");
  });
  it("on track when a typical ramp is enough; unlikely when even the ceiling is not", () => {
    expect(evaluateGap({ current: 255, target: 260, targetDate: "2027-02-15", today: "2026-12-01" }).verdict).toBe("on_track");
    const far = evaluateGap({ current: 216, target: 260, targetDate: "2027-02-15", today: "2026-12-01" });
    expect(far.verdict).toBe("unlikely");
    expect(far.message).toMatch(/not realistic|unlikely/i);
  });
});
