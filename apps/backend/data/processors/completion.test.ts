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
    const r = classifyCompletion(rx(), [{ name: "Springfield - Run — easy 50min", pairedEventId: null, durationSecs: 2700 }], opts);
    expect(r).toMatchObject({ state: "done_unpaired", activityName: "Springfield - Run — easy 50min" });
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
  it("an uncommitted past prescription on an excused day is excused; today/future stays uncommitted", () => {
    const ex = { ...opts, excused: true };
    const unc = { providerEventId: null, committedAt: null };
    expect(classifyCompletion(rx(unc), [], ex).state).toBe("excused");
    expect(classifyCompletion(rx({ ...unc, workoutDate: "2026-12-01" }), [], ex).state).toBe("uncommitted");
    expect(classifyCompletion(rx({ ...unc, workoutDate: "2026-12-02" }), [], ex).state).toBe("uncommitted");
    expect(classifyCompletion(rx(unc), [], opts).state).toBe("uncommitted");
  });
  it("omits durationRatio when durations are unknown", () => {
    expect(classifyCompletion(rx({ durationMin: null }), [{ name: "Run — easy null" }], opts).durationRatio).toBeUndefined();
  });
});

describe("inferred commits (never linked, but the activity carries the pushed name)", () => {
  it("uncommitted + name match -> done_unpaired with inferredCommit", () => {
    const r = classifyCompletion(rx({ committedAt: null, providerEventId: null }), [{ name: "Run — easy 50min", durationSecs: 3000 }], opts);
    expect(r).toMatchObject({ state: "done_unpaired", inferredCommit: true, activityName: "Run — easy 50min" });
    expect(r.durationRatio).toBeCloseTo(50 / 50);
  });
  it("uncommitted + non-matching activity stays uncommitted", () => {
    expect(classifyCompletion(rx({ committedAt: null, providerEventId: null }), [{ name: "Indoor Cycling" }], opts).state).toBe("uncommitted");
  });
  it("committed + paired is unchanged and not inferred", () => {
    const r = classifyCompletion(rx(), [{ name: "x", pairedEventId: "E1" }], opts);
    expect(r.state).toBe("done_paired");
    expect(r.inferredCommit).toBeUndefined();
  });
  it("committed + name match is not flagged inferred", () => {
    expect(classifyCompletion(rx(), [{ name: "Run — easy 50min" }], opts).inferredCommit).toBeUndefined();
  });
  it("rates count inferredCommits and include them in committed/commitRate", () => {
    const r = completionRates([
      { state: "done_unpaired", inferredCommit: true },
      { state: "done_paired" },
      { state: "uncommitted" },
      { state: "uncommitted" },
    ]);
    expect(r).toMatchObject({ inferredCommits: 1, committed: 2, prescribed: 4, done: 2 });
    expect(r.commitRate).toBeCloseTo(0.5);
    expect(r.completionGivenCommit).toBe(1);
  });
});

describe("completionRates", () => {
  it("computes commit rate and completion-given-commit with excused/pending excluded", () => {
    const states = (["done_paired", "done_paired", "done_unpaired", "not_done", "uncommitted", "uncommitted", "excused", "pending"] as const).map((state) => ({ state }));
    const r = completionRates(states);
    expect(r).toMatchObject({ prescribed: 8, committed: 5, done: 3, donePaired: 2, doneUnpaired: 1, notDone: 1, excused: 1, pending: 1 });
    expect(r.commitRate).toBeCloseTo(5 / 7); // excused excluded from both sides
    expect(r.completionGivenCommit).toBeCloseTo(3 / 4);
  });
  it("excused rows (committed or not) leave both sides of the commit rate", () => {
    // 2 committed done, 1 uncommitted, 2 excused (one was committed, one was not: indistinguishable by state)
    const r = completionRates((["done_paired", "done_unpaired", "uncommitted", "excused", "excused"] as const).map((state) => ({ state })));
    expect(r).toMatchObject({ prescribed: 5, committed: 2, excused: 2 });
    expect(r.commitRate).toBeCloseTo(2 / 3);
  });
  it("returns null commit rate when everything is excused", () => {
    expect(completionRates([{ state: "excused" }]).commitRate).toBeNull();
  });
  it("returns null ratios with no data", () => {
    expect(completionRates([])).toMatchObject({ prescribed: 0, commitRate: null, completionGivenCommit: null });
  });
});
