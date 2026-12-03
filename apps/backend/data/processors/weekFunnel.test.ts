import { describe, it, expect } from "vitest";
import { weekFunnel, type FunnelDay } from "./weekFunnel.js";
import type { DayState } from "./adherence.js";

const d = (state: DayState, committed = false, key = false): FunnelDay => ({ date: "2026-11-02", state, committed, key });

describe("weekFunnel", () => {
  it("counts an owner-like week", () => {
    const f = weekFunnel([
      d("done_paired", true), d("done_manual", true),
      d("done_named"), d("done_estimated"), d("done_paired"),
      d("missed"), d("missed"),
    ]);
    expect(f.prescribed).toBe(7);
    expect(f.committed).toBe(2);
    expect(f.commitRate).toBeCloseTo(2 / 7);
    expect(f.doneGivenCommit).toBe(1);
    expect(f.doneUncommitted).toBe(3);
    expect(f.missedCommitted).toBe(0);
  });
  it("excused leaves the denominators", () => {
    const f = weekFunnel([d("done_paired", true), d("excused", true), d("missed")]);
    expect(f.excused).toBe(1);
    expect(f.committed).toBe(1);
    expect(f.commitRate).toBe(1 / 2);
  });
  it("pending leaves the denominators", () => {
    const f = weekFunnel([d("missed", true), d("pending", true), d("done_paired")]);
    expect(f.pending).toBe(1);
    expect(f.committed).toBe(1);
    expect(f.commitRate).toBe(1 / 2);
    expect(f.doneGivenCommit).toBe(0);
    expect(f.missedCommitted).toBe(1);
  });
  it("empty gives null rates", () => {
    const f = weekFunnel([]);
    expect(f.commitRate).toBeNull();
    expect(f.doneGivenCommit).toBeNull();
    expect(f.prescribed).toBe(0);
  });
  it("counts key sessions", () => {
    const f = weekFunnel([d("done_paired", false, true), d("missed", false, true), d("done_manual")]);
    expect(f.keyPrescribed).toBe(2);
    expect(f.keyDone).toBe(1);
  });
});

describe("weekFunnel: unverified", () => {
  it("excludes unverified days from the denominator and from misses", () => {
    const f = weekFunnel([{ date: "d1", state: "unverified", committed: true, key: true }, { date: "d2", state: "done_paired", committed: true, key: true }]);
    expect(f).toMatchObject({ unverified: 1, committed: 1, commitRate: 1, missedCommitted: 0, doneGivenCommit: 1, keyDone: 1 });
  });
});
