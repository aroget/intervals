import { describe, it, expect } from "vitest";
import { findConflicts } from "./conflicts.js";
import type { EffectThresholds } from "./effects.js";
import type { NotebookItem } from "./types.js";

const th: EffectThresholds = { painStopSeverity: 4, painClearSeverity: 2, painClearDays: 2, illnessReturnDays: 3, illnessReturnCapFraction: 0.6 };
const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: "11111111-1111-4111-8111-111111111111", athleteId: "a", kind: "constraint", summary: "x", startsOn: "2026-12-03", endsOn: "2026-12-05",
  status: "active", resolvedAt: null, priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null,
  source: "chat", sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", ...o,
});
const rx = (workoutDate: string, sport: string, intensity: string, durationMin: number) => ({ workoutDate, sport, intensity, durationMin });

describe("findConflicts", () => {
  it("flags a prescription that breaks a no_intensity effect inside the window only", () => {
    const items = [item({ effects: [{ type: "no_intensity", levels: ["hard"] }] })];
    const c = findConflicts(items, [rx("2026-12-04", "bike", "hard", 60), rx("2026-12-04", "bike", "easy", 60), rx("2026-12-06", "bike", "hard", 60)], th);
    expect(c).toEqual([{ date: "2026-12-04", sport: "bike", intensity: "hard", durationMin: 60, reasons: ["hard intensity is not allowed"] }]);
  });
  it("flags unavailable days, duration caps and avoided sports", () => {
    const items = [
      item({ effects: [{ type: "unavailable" }], startsOn: "2026-12-03", endsOn: "2026-12-03" }),
      item({ id: "22222222-2222-4222-8222-222222222222", effects: [{ type: "max_duration", minutes: 45 }, { type: "avoid_sport", sports: ["run"] }], startsOn: "2026-12-04", endsOn: "2026-12-04" }),
    ];
    const c = findConflicts(items, [rx("2026-12-03", "run", "easy", 30), rx("2026-12-04", "run", "easy", 60)], th);
    expect(c[0].reasons).toEqual(["athlete is unavailable that day"]);
    expect(c[1].reasons).toEqual(["60 min exceeds the 45 min cap", "run should be avoided"]);
  });
  it("flags sport-specific pain restrictions only for that sport", () => {
    const items = [item({ kind: "health", subtype: "pain", severity: 6, sport: "run", startsOn: "2026-12-01", endsOn: null })];
    const c = findConflicts(items, [rx("2026-12-04", "run", "moderate", 40), rx("2026-12-04", "bike", "moderate", 40)], th);
    expect(c).toHaveLength(1);
    expect(c[0].sport).toBe("run");
  });
  it("returns conflicts sorted by date and nothing when there are none", () => {
    expect(findConflicts([], [rx("2026-12-04", "bike", "hard", 60)], th)).toEqual([]);
  });
});
