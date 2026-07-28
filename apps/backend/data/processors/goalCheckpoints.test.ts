import { describe, it, expect } from "vitest";
import {
  computeCheckpoints,
  countConsecutiveIncreaseBlocks,
  capIncreaseStreak,
  classifyPhilosophyShape,
  type Checkpoint,
} from "./goalCheckpoints.js";

const CYCLE_START = "2026-01-01";

function makeCheckpoint(overrides: Partial<Checkpoint>): Checkpoint {
  return {
    blockNumber: 0,
    cycleStartDate: CYCLE_START,
    expectedValue: 100,
    actualValue: null,
    checkedAt: null,
    signal: null,
    ...overrides,
  };
}

describe("classifyPhilosophyShape", () => {
  it("matches polarized/pyramidal case-insensitively, else linear", () => {
    expect(classifyPhilosophyShape("Polarized (80/20)")).toBe("front_loaded");
    expect(classifyPhilosophyShape("pyramidal build")).toBe("back_loaded");
    expect(classifyPhilosophyShape("linear progression")).toBe("linear");
    expect(classifyPhilosophyShape("")).toBe("linear");
  });
});

describe("computeCheckpoints", () => {
  it("produces monotonically increasing checkpoints for a higher_is_better metric (linear)", () => {
    const checkpoints = computeCheckpoints({
      baselineValue: 200,
      baselineDate: CYCLE_START,
      targetValue: 260,
      targetDate: "2026-04-25", // ~ 4 blocks out
      cycleStartDate: CYCLE_START,
      trainingPhilosophy: "linear",
      metricKey: "ftp",
    });

    expect(checkpoints.length).toBeGreaterThan(1);
    for (let i = 1; i < checkpoints.length; i++) {
      expect(checkpoints[i].expectedValue).toBeGreaterThan(
        checkpoints[i - 1].expectedValue,
      );
    }
    expect(checkpoints[checkpoints.length - 1].expectedValue).toBeCloseTo(260, 6);
  });

  it("produces monotonically decreasing checkpoints for a lower_is_better metric (pace)", () => {
    const checkpoints = computeCheckpoints({
      baselineValue: 300,
      baselineDate: CYCLE_START,
      targetValue: 255,
      targetDate: "2026-04-25",
      cycleStartDate: CYCLE_START,
      trainingPhilosophy: "linear",
      metricKey: "runningThresholdPace",
    });

    for (let i = 1; i < checkpoints.length; i++) {
      expect(checkpoints[i].expectedValue).toBeLessThan(
        checkpoints[i - 1].expectedValue,
      );
    }
    expect(checkpoints[checkpoints.length - 1].expectedValue).toBeCloseTo(255, 6);
  });

  it("is monotonic for both front_loaded and back_loaded shaped curves", () => {
    for (const philosophy of ["polarized", "pyramidal"]) {
      const checkpoints = computeCheckpoints({
        baselineValue: 200,
        baselineDate: CYCLE_START,
        targetValue: 260,
        targetDate: "2026-04-25",
        cycleStartDate: CYCLE_START,
        trainingPhilosophy: philosophy,
        metricKey: "ftp",
      });
      for (let i = 1; i < checkpoints.length; i++) {
        expect(checkpoints[i].expectedValue).toBeGreaterThan(
          checkpoints[i - 1].expectedValue,
        );
      }
      expect(checkpoints[checkpoints.length - 1].expectedValue).toBeCloseTo(
        260,
        6,
      );
    }
  });

  it("handles baselineDate === targetDate as a single checkpoint hitting the target", () => {
    const checkpoints = computeCheckpoints({
      baselineValue: 200,
      baselineDate: CYCLE_START,
      targetValue: 220,
      targetDate: CYCLE_START,
      cycleStartDate: CYCLE_START,
      trainingPhilosophy: "linear",
      metricKey: "ftp",
    });
    expect(checkpoints.length).toBe(1);
    expect(checkpoints[0].expectedValue).toBeCloseTo(220, 6);
  });

  it("throws when targetDate is before baselineDate", () => {
    expect(() =>
      computeCheckpoints({
        baselineValue: 200,
        baselineDate: "2026-02-01",
        targetValue: 220,
        targetDate: "2026-01-01",
        cycleStartDate: CYCLE_START,
        trainingPhilosophy: "linear",
        metricKey: "ftp",
      }),
    ).toThrow();
  });

  it("still computes a valid (flat/negative-delta) curve when the target is already met at baseline", () => {
    const checkpoints = computeCheckpoints({
      baselineValue: 260,
      baselineDate: CYCLE_START,
      targetValue: 260,
      targetDate: "2026-04-25",
      cycleStartDate: CYCLE_START,
      trainingPhilosophy: "linear",
      metricKey: "ftp",
    });
    for (const c of checkpoints) {
      expect(c.expectedValue).toBeCloseTo(260, 6);
    }
  });
});

describe("countConsecutiveIncreaseBlocks", () => {
  it("returns 0 for an empty array", () => {
    expect(countConsecutiveIncreaseBlocks([])).toBe(0);
  });

  it("returns 0 when there is no checked entry (all trailing unchecked)", () => {
    const checkpoints = [
      makeCheckpoint({ blockNumber: 0, signal: null, checkedAt: null }),
      makeCheckpoint({ blockNumber: 1, signal: null, checkedAt: null }),
    ];
    expect(countConsecutiveIncreaseBlocks(checkpoints)).toBe(0);
  });

  it("counts only the trailing run in mixed history", () => {
    const checkpoints = [
      makeCheckpoint({ blockNumber: 0, signal: "hold", checkedAt: "2026-01-28" }),
      makeCheckpoint({
        blockNumber: 1,
        signal: "increase",
        checkedAt: "2026-02-25",
      }),
      makeCheckpoint({
        blockNumber: 2,
        signal: "increase",
        checkedAt: "2026-03-25",
      }),
    ];
    expect(countConsecutiveIncreaseBlocks(checkpoints)).toBe(2);
  });
});

describe("capIncreaseStreak", () => {
  function checkedIncreaseStreak(count: number): Checkpoint[] {
    return Array.from({ length: count }, (_, i) =>
      makeCheckpoint({
        blockNumber: i,
        signal: "increase",
        checkedAt: `2026-0${i + 1}-25`,
      }),
    );
  }

  it("passes through non-increase signals unchanged", () => {
    expect(capIncreaseStreak("hold", [])).toBe("hold");
    expect(capIncreaseStreak("consolidate", checkedIncreaseStreak(5))).toBe(
      "consolidate",
    );
  });

  it("does not cap one block before the threshold", () => {
    // default maxConsecutive=3: a streak of 2 prior increases must not cap the 3rd
    expect(capIncreaseStreak("increase", checkedIncreaseStreak(2))).toBe(
      "increase",
    );
  });

  it("caps exactly at the threshold", () => {
    // a streak of 3 prior increases must force the next one to consolidate
    expect(capIncreaseStreak("increase", checkedIncreaseStreak(3))).toBe(
      "consolidate",
    );
  });

  it("respects a custom maxConsecutive", () => {
    expect(
      capIncreaseStreak("increase", checkedIncreaseStreak(2), 2),
    ).toBe("consolidate");
    expect(
      capIncreaseStreak("increase", checkedIncreaseStreak(1), 2),
    ).toBe("increase");
  });
});
