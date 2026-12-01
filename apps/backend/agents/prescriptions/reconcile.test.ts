import { describe, it, expect } from "vitest";
import { reconcileCommitted, type PendingRow, type ReconcileDeps } from "./reconcile.js";

const pending = (o: Partial<PendingRow> = {}): PendingRow => ({
  athleteId: "a", workoutDate: "2026-12-01", sport: "bike", intensity: "easy", durationMin: 60, structure: "- 60m 60%", providerEventId: "e1", committedAt: "2026-12-01T07:00:00Z", ...o,
});
function deps(rows: PendingRow[], over: Partial<ReconcileDeps> = {}) {
  const log: string[] = [];
  const d: ReconcileDeps = {
    listPending: async () => rows,
    commit: async (r) => void log.push(`commit ${r.workoutDate}`),
    deleteEvent: async (id) => void log.push(`delete ${id}`),
    clearCommit: async (_a, date) => void log.push(`clear ${date}`),
    ...over,
  };
  return { d, log };
}

describe("reconcileCommitted", () => {
  it("re-pushes a changed prescription", async () => {
    const { d, log } = deps([pending()]);
    expect(await reconcileCommitted(d, "a")).toEqual({ pushed: 1, deleted: 0, failed: 0 });
    expect(log).toEqual(["commit 2026-12-01"]);
  });
  it("deletes the Intervals event and clears the commit when the new prescription is rest", async () => {
    const { d, log } = deps([pending({ intensity: "rest" })]);
    expect(await reconcileCommitted(d, "a")).toEqual({ pushed: 0, deleted: 1, failed: 0 });
    expect(log).toEqual(["delete e1", "clear 2026-12-01"]);
  });
  it("counts a failure and still processes the other rows", async () => {
    const { d, log } = deps([pending({ workoutDate: "2026-12-01" }), pending({ workoutDate: "2026-12-02" })], {
      commit: async (r) => {
        if (r.workoutDate === "2026-12-01") throw new Error("boom");
        log.push(`commit ${r.workoutDate}`);
      },
    });
    expect(await reconcileCommitted(d, "a")).toEqual({ pushed: 1, deleted: 0, failed: 1 });
  });
  it("passes the optional date filter through", async () => {
    let seen: string | undefined = "unset";
    const { d } = deps([], { listPending: async (_a, date) => ((seen = date), []) });
    await reconcileCommitted(d, "a", { date: "2026-12-03" });
    expect(seen).toBe("2026-12-03");
  });
});
