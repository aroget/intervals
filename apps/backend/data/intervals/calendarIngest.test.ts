import { describe, it, expect } from "vitest";
import type { IntervalsCalendarEvent } from "./client.js";
import { autoItem, eventDates, eventFingerprint, isProposalCandidate, planCalendarSync, proposalToItem, type EventLink } from "./calendarIngest.js";

const ev = (o: Partial<IntervalsCalendarEvent> & { id: number | string; category: string }): IntervalsCalendarEvent => ({
  start_date_local: "2026-12-10T00:00:00", end_date_local: "2026-12-11T00:00:00", name: "Event", ...o,
});
const win = { from: "2026-11-17", to: "2027-12-01" };
const TODAY = "2026-12-01";
const link = (e: IntervalsCalendarEvent, o: Partial<EventLink> = {}): EventLink => ({
  providerEventId: String(e.id), category: e.category, state: "ingested", notebookId: "11111111-1111-4111-8111-111111111111",
  fingerprint: eventFingerprint(e), meta: { name: e.name, ...eventDates(e) }, ...o,
});

describe("eventDates", () => {
  it("treats end_date_local as exclusive", () => {
    expect(eventDates(ev({ id: 1, category: "NOTE", start_date_local: "2026-10-20T00:00:00", end_date_local: "2026-10-27T00:00:00" }))).toEqual({ startsOn: "2026-10-20", endsOn: "2026-10-26" });
  });
  it("keeps the last day of a timed multi-day event; midnight ends stay exclusive", () => {
    expect(eventDates(ev({ id: 1, category: "NOTE", start_date_local: "2026-12-12T09:00:00", end_date_local: "2026-12-14T10:00:00" }))).toEqual({ startsOn: "2026-12-12", endsOn: "2026-12-14" });
    expect(eventDates(ev({ id: 1, category: "NOTE", start_date_local: "2026-12-12T09:00:00", end_date_local: "2026-12-14T00:00:00" }))).toEqual({ startsOn: "2026-12-12", endsOn: "2026-12-13" });
  });
  it("uses a single day when there is no end or the end is not after the start", () => {
    expect(eventDates(ev({ id: 1, category: "NOTE", end_date_local: null }))).toEqual({ startsOn: "2026-12-10", endsOn: "2026-12-10" });
    expect(eventDates(ev({ id: 1, category: "NOTE", end_date_local: "2026-12-10T00:00:00" }))).toEqual({ startsOn: "2026-12-10", endsOn: "2026-12-10" });
  });
});

describe("autoItem", () => {
  it("maps SICK to an illness-tagged health item with an unavailable effect", () => {
    expect(autoItem(ev({ id: 1, category: "SICK", name: "Flu", end_date_local: "2026-12-13T00:00:00" }))).toMatchObject({
      kind: "health", subtype: "illness", tags: ["illness"], severity: 5, summary: "Flu", startsOn: "2026-12-10", endsOn: "2026-12-12",
      effects: [{ type: "unavailable" }], source: "intervals_calendar",
    });
  });
  it("maps INJURED to pain with a no-intensity effect, HOLIDAY to an informational travel event, RACE_A to a prioritised race", () => {
    expect(autoItem(ev({ id: 2, category: "INJURED", name: "" }))).toMatchObject({ kind: "health", subtype: "pain", summary: "Injured", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] });
    expect(autoItem(ev({ id: 3, category: "HOLIDAY", name: "Beach" }))).toMatchObject({ kind: "event", subtype: "travel", effects: [] });
    expect(autoItem(ev({ id: 4, category: "RACE_A", name: "Marathon" }))).toMatchObject({ kind: "event", tags: ["race", "priority-a"], priority: 8, summary: "Race (A): Marathon" });
  });
  it("returns null for other categories", () => {
    expect(autoItem(ev({ id: 5, category: "WORKOUT" }))).toBeNull();
    expect(autoItem(ev({ id: 6, category: "NOTE" }))).toBeNull();
  });
});

describe("isProposalCandidate", () => {
  const note = (o: Partial<IntervalsCalendarEvent> = {}) => ev({ id: 9, category: "NOTE", name: "OOO", description: "", ...o });
  it("accepts a short athlete-style note that is current or upcoming", () => {
    expect(isProposalCandidate(note(), [], TODAY)).toBe(true);
  });
  it("rejects past notes, long analysis-style descriptions, ignored names and non-notes", () => {
    expect(isProposalCandidate(note({ start_date_local: "2026-11-01T00:00:00", end_date_local: "2026-11-02T00:00:00" }), [], TODAY)).toBe(false);
    expect(isProposalCandidate(note({ description: "x".repeat(201) }), [], TODAY)).toBe(false);
    expect(isProposalCandidate(note({ name: "🏅 Coach Notes" }), ["coach notes"], TODAY)).toBe(false);
    expect(isProposalCandidate(note({ category: "TARGET" }), [], TODAY)).toBe(false);
  });
});

describe("proposalToItem", () => {
  it("builds a calendar item with the athlete's choice", () => {
    const meta = { name: "OOO", startsOn: "2026-12-10", endsOn: "2026-12-12" };
    expect(proposalToItem(meta, { kind: "constraint", subtype: "work_family", unavailable: true })).toMatchObject({
      kind: "constraint", subtype: "work_family", summary: "OOO", startsOn: "2026-12-10", endsOn: "2026-12-12", effects: [{ type: "unavailable" }], source: "intervals_calendar",
    });
    expect(proposalToItem(meta, { kind: "event", summary: "Conference" })).toMatchObject({ kind: "event", summary: "Conference", effects: [] });
  });
});

describe("planCalendarSync", () => {
  it("ingests a new auto event once, then does nothing when unchanged", () => {
    const sick = ev({ id: 10, category: "SICK", name: "Flu" });
    const first = planCalendarSync([sick], [], TODAY, [], win);
    expect(first.ingest).toHaveLength(1);
    expect(planCalendarSync([sick], [link(sick)], TODAY, [], win).ingest).toEqual([]);
    expect(planCalendarSync([sick], [link(sick)], TODAY, [], win).updates).toEqual([]);
  });
  it("updates the item when an ingested event is edited", () => {
    const old = ev({ id: 10, category: "SICK", name: "Flu" });
    const edited = ev({ id: 10, category: "SICK", name: "Flu", end_date_local: "2026-12-14T00:00:00" });
    const plan = planCalendarSync([edited], [link(old)], TODAY, [], win);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0].patch).toEqual({ summary: "Flu", startsOn: "2026-12-10", endsOn: "2026-12-13" });
  });
  it("resolves the item when an ingested event disappears from the window, but not when it is outside the window", () => {
    const gone = ev({ id: 10, category: "SICK" });
    const other = ev({ id: 11, category: "HOLIDAY", start_date_local: "2026-12-20T00:00:00", end_date_local: "2026-12-21T00:00:00" });
    expect(planCalendarSync([other], [link(gone)], TODAY, [], win).resolves).toHaveLength(1);
    const farGone = ev({ id: 12, category: "RACE_A", start_date_local: "2028-05-01T00:00:00", end_date_local: "2028-05-02T00:00:00" });
    expect(planCalendarSync([other], [link(farGone)], TODAY, [], win).resolves).toEqual([]);
  });
  it("never resolves anything on an empty response (could be an API hiccup)", () => {
    expect(planCalendarSync([], [link(ev({ id: 10, category: "SICK" }))], TODAY, [], win).resolves).toEqual([]);
  });
  it("proposes an eligible NOTE once; a declined or accepted note is left alone; a proposal whose event vanished is dropped", () => {
    const ooo = ev({ id: 20, category: "NOTE", name: "OOO", description: "" });
    expect(planCalendarSync([ooo], [], TODAY, [], win).proposals).toHaveLength(1);
    expect(planCalendarSync([ooo], [link(ooo, { state: "declined", notebookId: null })], TODAY, [], win).proposals).toEqual([]);
    expect(planCalendarSync([ooo], [link(ooo, { state: "proposed", notebookId: null })], TODAY, [], win).proposals).toEqual([]);
    const other = ev({ id: 21, category: "HOLIDAY", start_date_local: "2026-12-20T00:00:00", end_date_local: "2026-12-21T00:00:00" });
    expect(planCalendarSync([other], [link(ooo, { state: "proposed", notebookId: null })], TODAY, [], win).dropProposals).toHaveLength(1);
  });
  it("updates an accepted note when the event is edited", () => {
    const old = ev({ id: 20, category: "NOTE", name: "OOO", description: "" });
    const edited = ev({ id: 20, category: "NOTE", name: "OOO", description: "", end_date_local: "2026-12-14T00:00:00" });
    expect(planCalendarSync([edited], [link(old)], TODAY, [], win).updates).toHaveLength(1);
  });
});
