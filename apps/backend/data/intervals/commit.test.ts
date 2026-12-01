import { describe, it, expect, vi } from "vitest";
import { commitPrescription, externalIdFor, eventNameFor, type CommitDeps, type CommitRow } from "./commit.js";
import { IntervalsApiError } from "./client.js";

const row: CommitRow = {
  athleteId: "a1",
  workoutDate: "2026-12-01",
  sport: "run",
  intensity: "easy",
  durationMin: 45,
  structure: "- 45m 60-70% LTHR",
  providerEventId: null,
  committedAt: null,
};
const NOW = new Date("2026-12-01T06:30:00Z");

function makeDeps(over: Partial<CommitDeps> = {}): CommitDeps & { saved: unknown[] } {
  const saved: unknown[] = [];
  return {
    saved,
    findEvent: vi.fn(async () => null),
    createEvent: vi.fn(async () => ({ id: 101 })),
    updateEvent: vi.fn(async () => ({})),
    saveCommit: vi.fn(async (_a, _d, c) => {
      saved.push(c);
    }),
    ...over,
  };
}

describe("helpers", () => {
  it("builds a stable external id and event name", () => {
    expect(externalIdFor("a1", "2026-12-01")).toBe("coach:a1:2026-12-01");
    expect(eventNameFor(row)).toBe("Run — easy 45min");
  });
});

describe("commitPrescription", () => {
  it("creates a new event when none exists and records the commit", async () => {
    const deps = makeDeps();
    const r = await commitPrescription(deps, row, NOW);
    expect(r).toEqual({ eventId: "101", created: true });
    expect(deps.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: "coach:a1:2026-12-01", date: "2026-12-01" }),
    );
    expect(deps.saved).toEqual([{ providerEventId: "101", committedAt: NOW.toISOString() }]);
  });

  it("updates in place when the row already has a provider event id (no duplicate)", async () => {
    const deps = makeDeps();
    const r = await commitPrescription(deps, { ...row, providerEventId: "55", committedAt: "2026-11-30T10:00:00.000Z" }, NOW);
    expect(r).toEqual({ eventId: "55", created: false });
    expect(deps.updateEvent).toHaveBeenCalledWith("55", expect.any(Object));
    expect(deps.createEvent).not.toHaveBeenCalled();
    expect(deps.saved).toEqual([{ providerEventId: "55", committedAt: "2026-11-30T10:00:00.000Z" }]);
  });

  it("adopts an existing event with the same external id instead of creating a duplicate", async () => {
    const deps = makeDeps({ findEvent: vi.fn(async () => ({ id: 88 })) });
    const r = await commitPrescription(deps, row, NOW);
    expect(r).toEqual({ eventId: "88", created: false });
    expect(deps.createEvent).not.toHaveBeenCalled();
    expect(deps.updateEvent).toHaveBeenCalledWith("88", expect.any(Object));
  });

  it("re-creates when the stored event was deleted in Intervals (404 on update)", async () => {
    const deps = makeDeps({
      updateEvent: vi.fn(async () => {
        throw new IntervalsApiError(404, "gone");
      }),
    });
    const r = await commitPrescription(deps, { ...row, providerEventId: "55" }, NOW);
    expect(r).toEqual({ eventId: "101", created: true });
  });

  it("rethrows non-404 errors and records nothing", async () => {
    const deps = makeDeps({
      updateEvent: vi.fn(async () => {
        throw new IntervalsApiError(500, "boom");
      }),
    });
    await expect(commitPrescription(deps, { ...row, providerEventId: "55" }, NOW)).rejects.toMatchObject({ status: 500 });
    expect(deps.saveCommit).not.toHaveBeenCalled();
  });
});
