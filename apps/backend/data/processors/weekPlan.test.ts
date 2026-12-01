import { describe, it, expect } from "vitest";
import { toPlannedWorkouts } from "./weekPlan.js";
import type { PrescribedWorkout } from "../../types.js";

const row = (over: Partial<PrescribedWorkout>): PrescribedWorkout =>
  ({
    id: "1",
    athleteId: "a1",
    workoutDate: "2026-11-23",
    sport: "run",
    durationMin: 45,
    intensity: "easy",
    agentOutput: { periodizationPhase: "Week 4 Recovery" },
    ...over,
  }) as PrescribedWorkout;

describe("toPlannedWorkouts", () => {
  it("maps prescription rows to the coach prompt's planned-workout shape", () => {
    expect(toPlannedWorkouts([row({})])).toEqual([
      { date: "2026-11-23", sport: "run", durationMin: 45, intensity: "easy", periodizationPhase: "Week 4 Recovery" },
    ]);
  });

  it("drops incomplete rows", () => {
    expect(toPlannedWorkouts([row({ sport: null }), row({ durationMin: null }), row({ intensity: null })])).toEqual([]);
  });
});
