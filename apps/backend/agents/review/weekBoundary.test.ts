import { describe, it, expect, vi } from "vitest";
import { runBoundary, shouldRunBoundary, type BoundaryDeps, type WeekReviewRow } from "./weekBoundary.js";
import type { ExistingReview } from "./weeksToReview.js";
import type { LoadedWeek } from "./reviewDeps.js";
import type { ReviewThresholds, WeekReviewInput } from "./weekReview.js";

const CS = "2026-11-02";
const NOW = new Date("2026-12-02T10:00:00Z");
const th: ReviewThresholds = {
  loadWeekRatio: 1.25, loadMinPriorWeeks: 2, rpeHigh: 7, rpeEasySessions: 3, shortfallCount: 2,
  minUsableFlags: 3, adherenceMissedCommitted: 2, adherenceMinCommitted: 3, adherenceDoneGivenCommit: 0.6,
};
const st = { flag: null, weekN: 7, baselineN: 30 };
const input = (stressors: WeekReviewInput["stressors"] = []): WeekReviewInput => ({
  funnel: { prescribed: 7, excused: 0, pending: 0, unverified: 0, committed: 3, commitRate: 3 / 7, doneCommitted: 3, missedCommitted: 0, doneGivenCommit: 1, doneUncommitted: 3, keyPrescribed: 2, keyDone: 2 },
  hrv: st, sleep: st, load: { weekTss: null, priorTss: [], suggestedTss: null },
  rpe: { easyHighCount: 0, easyRatedSessions: 0 }, shortfalls: { evaluated: 0, count: 0 }, stressors,
});
const loaded = (stressors: WeekReviewInput["stressors"] = []): LoadedWeek => ({ input: input(stressors), thresholds: th, snapshot: { a: 1 } });

function fake(o: Partial<BoundaryDeps> & { existing?: ExistingReview[] } = {}) {
  const upserts: WeekReviewRow[] = [];
  const supersedes: string[][] = [];
  const deps: BoundaryDeps = {
    loadProfile: async () => ({ cycleStartDate: CS, timezone: "UTC" }),
    loadThresholds: async () => ({ lookbackWeeks: 4, finalizeAfterDays: 14 }),
    loadExisting: async () => o.existing ?? [],
    loadWeek: async () => loaded(),
    upsert: async (r) => { upserts.push(r); },
    supersede: async (w) => { supersedes.push(w); },
    ...o,
  };
  return { deps, upserts, supersedes };
}
const WEEKS = ["2026-11-23", "2026-11-16", "2026-11-09", "2026-11-02"];

describe("runBoundary", () => {
  it("first run upserts 4 weeks; finalized only past +14 days", async () => {
    const f = fake();
    const r = await runBoundary(f.deps, "a1", NOW);
    expect(f.upserts.map((u) => u.week_start)).toEqual(WEEKS);
    expect(r).toMatchObject({ computed: 4, finalized: 2, superseded: 0, incomplete: 0, skipped: null });
    // week ends 11-08 and 11-15 are past +14 days by 12-02; 11-22 and 11-29 are not
    expect(f.upserts.filter((u) => u.finalized_at !== null).map((u) => u.week_start)).toEqual(["2026-11-09", "2026-11-02"]);
    for (const u of f.upserts) {
      expect(u.superseded_at).toBeNull();
      expect(u.computed_at).toBe(NOW.toISOString());
      expect(u.cycle_start_date).toBe(CS);
      expect(u.metrics.thresholds).toEqual({ a: 1 });
    }
  });
  it("second identical run upserts the same keys again", async () => {
    const a = fake(); await runBoundary(a.deps, "a1", NOW);
    const existing: ExistingReview[] = a.upserts.map((u) => ({ weekStart: u.week_start, cycleStartDate: CS, finalizedAt: u.finalized_at, supersededAt: null }));
    const b = fake({ existing });
    await runBoundary(b.deps, "a1", NOW);
    const finalizedKeys = new Set(existing.filter((e) => e.finalizedAt).map((e) => e.weekStart));
    expect(b.upserts.map((u) => u.week_start)).toEqual(WEEKS.filter((w) => !finalizedKeys.has(w)));
    expect(b.upserts.every((u) => u.finalized_at === null || !finalizedKeys.has(u.week_start))).toBe(true);
  });
  it("never passes a finalized same-alignment row to upsert", async () => {
    const f = fake({ existing: [{ weekStart: "2026-11-02", cycleStartDate: CS, finalizedAt: "2026-11-30T00:00:00Z", supersededAt: null }] });
    await runBoundary(f.deps, "a1", NOW);
    expect(f.upserts.map((u) => u.week_start)).not.toContain("2026-11-02");
    expect(f.upserts).toHaveLength(3);
  });
  it("incomplete week writes nothing and is counted", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = fake({ loadWeek: async (w) => (w.weekStart === "2026-11-16" ? { incomplete: ["wellness"] } : loaded()) });
    const r = await runBoundary(f.deps, "a1", NOW);
    expect(r.incomplete).toBe(1);
    expect(r.computed).toBe(3);
    expect(f.upserts.map((u) => u.week_start)).not.toContain("2026-11-16");
    warn.mockRestore();
  });
  it("null week input counts as incomplete", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = fake({ loadWeek: async () => null });
    const r = await runBoundary(f.deps, "a1", NOW);
    expect(r).toMatchObject({ computed: 0, incomplete: 4 });
    expect(f.upserts).toHaveLength(0);
  });
  it("a failing upsert does not stop the others", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ok: string[] = [];
    const f = fake({ upsert: async (r) => { if (r.week_start === "2026-11-16") throw new Error("boom"); ok.push(r.week_start); } });
    const r = await runBoundary(f.deps, "a1", NOW);
    expect(ok).toEqual(["2026-11-23", "2026-11-09", "2026-11-02"]);
    expect(r.computed).toBe(3);
  });
  it("null cycle start skips", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = fake({ loadProfile: async () => ({ cycleStartDate: null, timezone: "UTC" }) });
    const r = await runBoundary(f.deps, "a1", NOW);
    expect(r.skipped).toBe("no_cycle_start");
    expect(f.upserts).toHaveLength(0);
  });
  it("table missing skips without writing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = fake({ loadExisting: async () => "table_missing" });
    const r = await runBoundary(f.deps, "a1", NOW);
    expect(r.skipped).toBe("table_missing");
    expect(f.upserts).toHaveLength(0);
  });
  it("outage gap with no rows fills the whole lookback", async () => {
    const f = fake({ existing: [] });
    const r = await runBoundary(f.deps, "a1", new Date("2026-12-20T10:00:00Z"));
    expect(r.computed).toBe(4);
    expect(f.upserts.map((u) => u.week_start)).toEqual(["2026-12-07", "2026-11-30", "2026-11-23", "2026-11-16"]);
  });
  it("cycle start change supersedes old rows and recomputes colliding week with superseded_at null", async () => {
    const OLD = "2026-10-26";
    const existing: ExistingReview[] = [
      { weekStart: "2026-11-23", cycleStartDate: OLD, finalizedAt: null, supersededAt: null }, // collides with a computed week
      { weekStart: "2026-01-05", cycleStartDate: OLD, finalizedAt: null, supersededAt: null }, // outside lookback
    ];
    const f = fake({ existing });
    const r = await runBoundary(f.deps, "a1", NOW);
    expect(f.supersedes).toEqual([["2026-01-05"]]);
    expect(r.superseded).toBe(1);
    const row = f.upserts.find((u) => u.week_start === "2026-11-23");
    expect(row?.superseded_at).toBeNull();
    expect(row?.cycle_start_date).toBe(CS);
  });
  it("persists stressors as id/kind/subtype only", async () => {
    const dirty = [{ id: "i1", kind: "health", subtype: "illness", text: "secret", extra: 1 }] as unknown as WeekReviewInput["stressors"];
    const f = fake({ loadWeek: async () => loaded(dirty) });
    await runBoundary(f.deps, "a1", NOW);
    for (const u of f.upserts) {
      expect(u.stressors).toEqual([{ id: "i1", kind: "health", subtype: "illness" }]);
      expect(Object.keys(u.stressors[0]).sort()).toEqual(["id", "kind", "subtype"]);
    }
  });
});

describe("shouldRunBoundary", () => {
  it("only on explicit opt-in", () => {
    expect(shouldRunBoundary({})).toBe(false);
    expect(shouldRunBoundary({ boundary: false })).toBe(false);
    expect(shouldRunBoundary({ boundary: true })).toBe(true);
  });
});
