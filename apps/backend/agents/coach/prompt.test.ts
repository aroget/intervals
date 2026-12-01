import { describe, it, expect } from "vitest";
import { buildCoachUserPrompt } from "./prompt.js";

const base = {
  metrics: { todayMaxHours: 1.5, trainingQuality: null, cycleWeekNumber: 2, cycleWeekType: "build", tsb: 0, atl: 0, ctl: 0 },
  recovery: { readiness: "moderate", summary: "s", recommendation: "r", flags: [] },
  recentActivities: [],
  today: "2026-11-29",
} as any;

const hard = (date: string) => ({ date, sport: "bike", durationMin: 60, intensity: "hard" });

describe("buildCoachUserPrompt — yesterday detection", () => {
  it("warns when YESTERDAY (by date) was hard", () => {
    const p = buildCoachUserPrompt({ ...base, upcomingWorkouts: [hard("2026-11-28")] });
    expect(p).toContain("Yesterday was HARD");
  });

  it("does not warn when the last hard session was earlier in the week", () => {
    const p = buildCoachUserPrompt({ ...base, upcomingWorkouts: [hard("2026-11-26")] });
    expect(p).not.toContain("Yesterday was HARD");
    expect(p).toContain("Hard sessions this week so far: 1");
  });

  it("does not treat a future-dated entry as yesterday", () => {
    const p = buildCoachUserPrompt({ ...base, upcomingWorkouts: [hard("2026-11-30")] });
    expect(p).not.toContain("Yesterday was HARD");
  });
});
