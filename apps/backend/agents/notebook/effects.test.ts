// apps/backend/agents/notebook/effects.test.ts
import { describe, it, expect } from "vitest";
import { applicableItems, rampLoadSince, resolveDayEffects, excusedDates, type EffectThresholds } from "./effects.js";
import type { NotebookItem } from "./types.js";

const th: EffectThresholds = { painStopSeverity: 4, painClearSeverity: 2, painClearDays: 2, illnessReturnDays: 3, illnessReturnCapFraction: 0.6 };
const item = (o: Partial<NotebookItem>): NotebookItem => ({
  id: "i1", athleteId: "a", kind: "constraint", summary: "s", startsOn: null, endsOn: null, status: "active", resolvedAt: null,
  priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null, source: "chat",
  sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-11-01T08:00:00Z", updatedAt: "2026-11-01T08:00:00Z", ...o,
});

describe("applicableItems", () => {
  it("filters by status and date window (null bounds are open)", () => {
    const items = [
      item({ id: "a", startsOn: "2026-12-01", endsOn: "2026-12-03" }),
      item({ id: "b", startsOn: "2026-12-04" }),
      item({ id: "c", endsOn: "2026-11-30" }),
      item({ id: "d" }),
      item({ id: "e", status: "resolved" }),
    ];
    expect(applicableItems(items, "2026-12-02").map((i) => i.id)).toEqual(["a", "d"]);
  });
});

describe("resolveDayEffects: explicit effects", () => {
  it("combines strictest-wins", () => {
    const items = [
      item({ id: "a", summary: "travel", effects: [{ type: "max_duration", minutes: 60 }, { type: "avoid_sport", sports: ["swim"] }] }),
      item({ id: "b", summary: "tired", effects: [{ type: "max_duration", minutes: 45 }, { type: "no_intensity", levels: ["hard"] }] }),
      item({ id: "c", summary: "plan", effects: [{ type: "planned_session", sport: "bike", durationMin: 45, intensity: "easy" }] }),
      item({ id: "d", summary: "off", effects: [{ type: "unavailable" }], startsOn: "2026-12-09" }),
    ];
    const r = resolveDayEffects(items, "2026-12-02", th);
    expect(r.unavailable).toBe(false);
    expect(r.maxDurationMin).toBe(45);
    expect(r.noIntensity).toEqual(["hard"]);
    expect(r.avoidSports).toEqual(["swim"]);
    expect(r.plannedSessions).toEqual([{ sport: "bike", durationMin: 45, intensity: "easy", itemId: "c" }]);
    expect(r.reasons.map((x) => x.itemId).sort()).toEqual(["a", "b", "c"]);
    expect(resolveDayEffects(items, "2026-12-09", th).unavailable).toBe(true);
  });
  it("returns an empty result with no items", () => {
    expect(resolveDayEffects([], "2026-12-02", th)).toEqual({
      unavailable: false, maxDurationMin: null, durationFractionCap: null, noIntensity: [], sportRestrictions: {}, avoidSports: [], plannedSessions: [], reasons: [],
    });
  });
});

describe("resolveDayEffects: pain", () => {
  const pain = (o: Partial<NotebookItem>) => item({ kind: "health", subtype: "pain", summary: "knee", sport: "run", ...o });
  it("bans intensity for the affected sport at/above the stop severity, or when worsening", () => {
    const recent = { updatedAt: "2026-12-01T09:00:00Z" };
    expect(resolveDayEffects([pain({ severity: 4, ...recent })], "2026-12-02", th).sportRestrictions).toEqual({ run: ["moderate", "hard"] });
    expect(resolveDayEffects([pain({ severity: 2, trend: "worse", ...recent })], "2026-12-02", th).sportRestrictions).toEqual({ run: ["moderate", "hard"] });
  });
  it("applies globally when the pain item has no sport", () => {
    expect(resolveDayEffects([pain({ severity: 5, sport: null })], "2026-12-02", th).noIntensity).toEqual(["moderate", "hard"]);
  });
  it("soreness (below stop severity, not worsening) restricts nothing", () => {
    const r = resolveDayEffects([pain({ severity: 3, trend: "same" })], "2026-12-02", th);
    expect(r.sportRestrictions).toEqual({});
    expect(r.noIntensity).toEqual([]);
  });
  it("lifts only after being at the clear level and unchanged for painClearDays", () => {
    // A worsening trend is never lifted (see the hardening test), so the clear rule is only reachable when the stop
    // severity is at/below the clear severity (a tightened override): use such thresholds here.
    const tight = { ...th, painStopSeverity: 2 };
    const clear = { severity: 2, trend: null };
    // at the clear level but touched yesterday -> still restricting
    expect(resolveDayEffects([pain({ ...clear, updatedAt: "2026-12-01T09:00:00Z" })], "2026-12-02", tight).sportRestrictions).toEqual({ run: ["moderate", "hard"] });
    // at the clear level and unchanged for painClearDays -> lifted
    expect(resolveDayEffects([pain({ ...clear, updatedAt: "2026-11-30T09:00:00Z" })], "2026-12-02", tight).sportRestrictions).toEqual({});
    // above the clear level: never lifts, however old
    expect(resolveDayEffects([pain({ severity: 4, updatedAt: "2026-11-01T09:00:00Z" })], "2026-12-02", th).sportRestrictions).toEqual({ run: ["moderate", "hard"] });
  });
});

describe("resolveDayEffects: illness return ramp", () => {
  const ill = (o: Partial<NotebookItem>) => item({ kind: "health", subtype: "illness", summary: "flu", ...o });
  it("applies for illnessReturnDays after the illness ends", () => {
    const flu = ill({ startsOn: "2026-11-25", endsOn: "2026-11-28", status: "expired" });
    for (const d of ["2026-11-29", "2026-12-01"]) {
      const r = resolveDayEffects([flu], d, th);
      expect(r.noIntensity).toEqual(["moderate", "hard"]);
      expect(r.durationFractionCap).toBe(0.6);
      expect(r.reasons.map((x) => x.itemId)).toEqual(["i1"]);
    }
    expect(resolveDayEffects([flu], "2026-12-02", th).durationFractionCap).toBeNull();
  });
  it("uses the resolved date when there is no end date, and also reads the illness tag", () => {
    const flu = item({ kind: "health", tags: ["illness"], status: "resolved", resolvedAt: "2026-11-30T10:00:00Z" });
    expect(resolveDayEffects([flu], "2026-12-02", th).durationFractionCap).toBe(0.6);
    expect(resolveDayEffects([flu], "2026-12-04", th).durationFractionCap).toBeNull();
  });
  it("does not apply the ramp while the illness is still applicable (its own effects govern)", () => {
    const flu = ill({ startsOn: "2026-11-25", endsOn: "2026-12-05" });
    expect(resolveDayEffects([flu], "2026-12-02", th).durationFractionCap).toBeNull();
  });
});

describe("excusedDates", () => {
  it("returns dates covered by interruption items, excluding cycle", () => {
    const items = [
      item({ id: "t", subtype: "travel", startsOn: "2026-12-03", endsOn: "2026-12-05" }),
      item({ id: "c", subtype: "cycle", startsOn: "2026-12-01", endsOn: "2026-12-07" }),
      item({ id: "p", kind: "constraint", subtype: null, startsOn: "2026-12-06", endsOn: "2026-12-06" }),
      item({ id: "ill", kind: "health", subtype: "illness", status: "resolved", startsOn: "2026-12-08", endsOn: null, resolvedAt: "2026-12-09T08:00:00Z" }),
    ];
    expect([...excusedDates(items, "2026-12-01", "2026-12-12")].sort()).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-08", "2026-12-09"]);
  });
  it("runs an open-ended active item through the end of the range", () => {
    const items = [item({ kind: "health", subtype: "pain", startsOn: "2026-12-10", endsOn: null })];
    expect([...excusedDates(items, "2026-12-09", "2026-12-12")].sort()).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);
  });
});

describe("resolveDayEffects: pain hardening", () => {
  it("does not lift a worsening pain item even if its severity is low and it has been untouched", () => {
    const worse = item({ kind: "health", subtype: "pain", severity: 1, trend: "worse", sport: "run", startsOn: "2026-11-20", endsOn: null, updatedAt: "2026-11-25T10:00:00Z" });
    expect(resolveDayEffects([worse], "2026-12-02", th).sportRestrictions).toEqual({ run: ["moderate", "hard"] });
  });
});

describe("rampLoadSince + the planning load window", () => {
  it("reaches back illnessReturnDays + 1 so a just-resolved illness is loaded", () => {
    expect(rampLoadSince("2026-12-10", th)).toBe("2026-12-06");
  });
  it("an illness resolved yesterday still ramps when loaded through the window (DB filter simulated)", () => {
    const flu = item({ id: "f", kind: "health", subtype: "illness", tags: ["illness"], status: "resolved", startsOn: "2026-12-05", resolvedAt: "2026-12-09T18:00:00Z", updatedAt: "2026-12-09T18:00:00Z" });
    const since = rampLoadSince("2026-12-10", th);
    // what loadNotebook(..., { includeInactiveSince }) returns: active OR updated_at >= since
    const loaded = [flu].filter((i) => i.status === "active" || i.updatedAt.slice(0, 10) >= since);
    const fx = resolveDayEffects(loaded, "2026-12-10", th);
    expect(fx.noIntensity).toEqual(["moderate", "hard"]);
    expect(fx.durationFractionCap).toBe(0.6);
  });
});
