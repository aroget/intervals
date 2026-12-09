// apps/backend/data/intervals/calendarIngest.ts
// Pure: map Intervals.icu calendar events to notebook items and plan a sync. No DB, no network.
import { addDays } from "../../utils/dates.js";
import type { Effect, NewNotebookItem, NotebookItemPatch } from "../../agents/notebook/types.js";
import type { IntervalsCalendarEvent } from "./client.js";

export const AUTO_CATEGORIES = ["RACE_A", "RACE_B", "RACE_C", "SICK", "INJURED", "HOLIDAY"] as const;
/** Generic safe default for an injury/illness marker with no severity (pending clinician review). */
const DEFAULT_SEVERITY = 5;
const MAX_PROPOSAL_DESCRIPTION = 200;

export interface EventMeta {
  name: string;
  startsOn: string;
  endsOn: string;
}
export type LinkState = "ingested" | "proposed" | "declined";
export interface EventLink {
  providerEventId: string;
  category: string;
  state: LinkState;
  notebookId: string | null;
  fingerprint: string;
  meta: EventMeta;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
const trim = (s: string) => s.trim().slice(0, 280);

export function eventDates(e: IntervalsCalendarEvent): { startsOn: string; endsOn: string } {
  const startsOn = e.start_date_local.slice(0, 10);
  const end = e.end_date_local ?? null;
  // end_date_local is exclusive only at midnight (all-day / multi-day events); a timed end belongs to its own day.
  const midnight = !end || end.length <= 10 || end.slice(11, 16) === "00:00";
  let endsOn = end ? (midnight ? addDays(end.slice(0, 10), -1) : end.slice(0, 10)) : startsOn;
  if (endsOn < startsOn) endsOn = startsOn;
  return { startsOn, endsOn };
}

export function eventFingerprint(e: IntervalsCalendarEvent): string {
  const d = eventDates(e);
  return [e.category, e.name ?? "", d.startsOn, d.endsOn].join("|");
}

export const isAutoCategory = (c: string): boolean => (AUTO_CATEGORIES as readonly string[]).includes(c);

function item(over: Partial<NewNotebookItem> & Pick<NewNotebookItem, "kind" | "summary">): NewNotebookItem {
  return { priority: 0, effects: [], tags: [], source: "intervals_calendar", ...over };
}

export function autoItem(e: IntervalsCalendarEvent): NewNotebookItem | null {
  const { startsOn, endsOn } = eventDates(e);
  const name = (e.name ?? "").trim();
  switch (e.category) {
    case "SICK":
      return item({ kind: "health", subtype: "illness", severity: DEFAULT_SEVERITY, tags: ["illness"], effects: [{ type: "unavailable" }], summary: trim(name || "Sick"), startsOn, endsOn });
    case "INJURED":
      return item({ kind: "health", subtype: "pain", severity: DEFAULT_SEVERITY, effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }], summary: trim(name || "Injured"), startsOn, endsOn });
    case "HOLIDAY":
      return item({ kind: "event", subtype: "travel", summary: trim(name || "Holiday"), startsOn, endsOn });
    case "RACE_A":
    case "RACE_B":
    case "RACE_C": {
      const p = e.category.slice(-1);
      return item({ kind: "event", tags: ["race", `priority-${p.toLowerCase()}`], priority: p === "A" ? 8 : p === "B" ? 5 : 3, summary: trim(`Race (${p}): ${name || "event"}`), startsOn, endsOn });
    }
    default:
      return null;
  }
}

export const summaryFor = (e: IntervalsCalendarEvent): string => autoItem(e)?.summary ?? trim(e.name || "Calendar note");

export function isProposalCandidate(e: IntervalsCalendarEvent, ignoreNames: string[], today: string): boolean {
  if (e.category !== "NOTE") return false;
  const name = norm(e.name ?? "");
  if (!name) return false;
  if (ignoreNames.some((n) => norm(n) === name)) return false;
  if ((e.description ?? "").length > MAX_PROPOSAL_DESCRIPTION) return false;
  return eventDates(e).endsOn >= today;
}

export function proposalToItem(
  meta: EventMeta,
  choice: { kind: "event" | "constraint"; subtype?: NewNotebookItem["subtype"]; unavailable?: boolean; summary?: string },
): NewNotebookItem {
  const effects: Effect[] = choice.unavailable ? [{ type: "unavailable" }] : [];
  return item({ kind: choice.kind, subtype: choice.subtype ?? null, effects, summary: trim(choice.summary ?? meta.name), startsOn: meta.startsOn, endsOn: meta.endsOn });
}

export interface SyncPlan {
  ingest: { event: IntervalsCalendarEvent; item: NewNotebookItem }[];
  updates: { link: EventLink; event: IntervalsCalendarEvent; patch: NotebookItemPatch }[];
  resolves: { link: EventLink }[];
  proposals: { event: IntervalsCalendarEvent; meta: EventMeta }[];
  dropProposals: { link: EventLink }[];
}

export function planCalendarSync(
  events: IntervalsCalendarEvent[],
  links: EventLink[],
  today: string,
  ignoreNames: string[],
  window: { from: string; to: string },
): SyncPlan {
  const plan: SyncPlan = { ingest: [], updates: [], resolves: [], proposals: [], dropProposals: [] };
  const byId = new Map(links.map((l) => [l.providerEventId, l]));
  const seen = new Set<string>();

  for (const e of events) {
    const id = String(e.id);
    seen.add(id);
    const l = byId.get(id);
    const d = eventDates(e);
    const meta: EventMeta = { name: e.name ?? "", ...d };
    const edited = l !== undefined && l.fingerprint !== eventFingerprint(e);

    if (isAutoCategory(e.category)) {
      if (!l || l.state !== "ingested") {
        const it = autoItem(e);
        if (it) plan.ingest.push({ event: e, item: it });
      } else if (edited) {
        plan.updates.push({ link: l, event: e, patch: { summary: summaryFor(e), startsOn: d.startsOn, endsOn: d.endsOn } });
      }
    } else if (e.category === "NOTE") {
      if (!l) {
        if (isProposalCandidate(e, ignoreNames, today)) plan.proposals.push({ event: e, meta });
      } else if (l.state === "proposed") {
        if (!isProposalCandidate(e, ignoreNames, today)) plan.dropProposals.push({ link: l });
        else if (edited) plan.proposals.push({ event: e, meta });
      } else if (l.state === "ingested" && edited) {
        plan.updates.push({ link: l, event: e, patch: { summary: summaryFor(e), startsOn: d.startsOn, endsOn: d.endsOn } });
      }
    }
  }

  // Deletions: only trust them when the response was non-empty and the event lay fully inside the fetched window.
  if (events.length > 0) {
    for (const l of links) {
      if (seen.has(l.providerEventId)) continue;
      if (!(l.meta.startsOn >= window.from && l.meta.endsOn <= window.to)) continue;
      if (l.state === "ingested") plan.resolves.push({ link: l });
      else if (l.state === "proposed") plan.dropProposals.push({ link: l });
    }
  }
  return plan;
}
