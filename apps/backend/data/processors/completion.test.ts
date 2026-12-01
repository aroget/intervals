// apps/backend/data/processors/completion.test.ts
import { describe, it, expect } from "vitest";
import { classifyCompletion, completionRates, type CompletionPrescription } from "./completion.js";

const rx = (o: Partial<CompletionPrescription> = {}): CompletionPrescription => ({
  workoutDate: "2026-11-25", sport: "run", intensity: "easy", durationMin: 50, providerEventId: "E1", committedAt: "2026-11-25T06:00:00Z", ...o,
});
const opts = { today: "2026-12-01", excused: false };

describe("classifyCompletion", () => {
  it("uncommitted when never pushed", () => {
    expect(classifyCompletion(rx({ committedAt: null }), [], opts).state).toBe("uncommitted");
    expect(classifyCompletion(rx({ providerEventId: null }), [], opts).state).toBe("uncommitted");
  });
  it("done_paired when an activity is paired to the pushed event", () => {
    expect(classifyCompletion(rx(), [{ name: "Anything", pairedEventId: "E1" }], opts).state).toBe("done_paired");
  });
  it("done_unpaired when the activity carries the pushed workout name but Intervals did not pair it", () => {
    const r = classifyCompletion(rx(), [{ name: "Wolfratshausen - Run — easy 50min", pairedEventId: null, durationSecs: 2700 }], opts);
    expect(r).toMatchObject({ state: "done_unpaired", activityName: "Wolfratshausen - Run — easy 50min" });
    expect(r.durationRatio).toBeCloseTo(0.9);
  });
  it("matches names ignoring case, dash style and whitespace", () => {
    expect(classifyCompletion(rx(), [{ name: "run - EASY  50min" }], opts).state).toBe("done_unpaired");
  });
  it("paired beats name match; a different workout name does not match", () => {
    expect(classifyCompletion(rx(), [{ name: "Run — easy 50min" }, { name: "x", pairedEventId: "E1" }], opts).state).toBe("done_paired");
    expect(classifyCompletion(rx(), [{ name: "Indoor Cycling" }], opts).state).toBe("not_done");
  });
  it("pending for today without an activity and for future dates; done today still counts", () => {
    expect(classifyCompletion(rx({ workoutDate: "2026-12-01" }), [], opts).state).toBe("pending");
    expect(classifyCompletion(rx({ workoutDate: "2026-12-02" }), [], opts).state).toBe("pending");
    expect(classifyCompletion(rx({ workoutDate: "2026-12-01" }), [{ name: "x", pairedEventId: "E1" }], opts).state).toBe("done_paired");
  });
  it("excused when not done on an excused day, otherwise not_done", () => {
    expect(classifyCompletion(rx(), [], { ...opts, excused: true }).state).toBe("excused");
    expect(classifyCompletion(rx(), [], opts).state).toBe("not_done");
  });
  it("omits durationRatio when durations are unknown", () => {
    expect(classifyCompletion(rx({ durationMin: null }), [{ name: "Run — easy null" }], opts).durationRatio).toBeUndefined();
  });
});

describe("completionRates", () => {
  it("computes commit rate and completion-given-commit with excused/pending excluded", () => {
    const states = (["done_paired", "done_paired", "done_unpaired", "not_done", "uncommitted", "uncommitted", "excused", "pending"] as const).map((state) => ({ state }));
    const r = completionRates(states);
    expect(r).toMatchObject({ prescribed: 8, committed: 6, done: 3, donePaired: 2, doneUnpaired: 1, notDone: 1, excused: 1, pending: 1 });
    expect(r.commitRate).toBeCloseTo(5 / 7); // excused excluded from the denominator and numerator
    expect(r.completionGivenCommit).toBeCloseTo(3 / 4);
  });
  it("returns null ratios with no data", () => {
    expect(completionRates([])).toMatchObject({ prescribed: 0, commitRate: null, completionGivenCommit: null });
  });
});
