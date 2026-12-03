// apps/backend/agents/notebook/effects.ts
// Pure: turn active notebook items into the day's constraints. Effects can only tighten.
import { addDays } from "../../utils/dates.js";
import { INTERRUPTION_SUBTYPES, type NotebookItem } from "./types.js";

type Level = "moderate" | "hard";
const BOTH: Level[] = ["moderate", "hard"];

export interface EffectThresholds {
  painStopSeverity: number;
  painClearSeverity: number;
  painClearDays: number;
  illnessReturnDays: number;
  illnessReturnCapFraction: number;
}

export interface DayEffects {
  unavailable: boolean;
  maxDurationMin: number | null;
  durationFractionCap: number | null;
  noIntensity: Level[];
  sportRestrictions: Record<string, Level[]>;
  avoidSports: string[];
  plannedSessions: { sport: string; durationMin: number; intensity: "easy" | "moderate" | "hard"; itemId: string }[];
  reasons: { itemId: string; summary: string }[];
}

const datePart = (ts: string) => ts.slice(0, 10);

export function applicableItems(items: NotebookItem[], date: string): NotebookItem[] {
  return items.filter((i) => i.status === "active" && (!i.startsOn || i.startsOn <= date) && (!i.endsOn || i.endsOn >= date));
}

const union = <T>(a: T[], b: T[]): T[] => [...new Set([...a, ...b])];

function isIllness(i: NotebookItem): boolean {
  return i.subtype === "illness" || i.tags.includes("illness");
}

/** Day the item stopped applying, or null if it has not ended. */
function endedOn(i: NotebookItem): string | null {
  if (i.status === "resolved" && i.resolvedAt) return i.endsOn && i.endsOn < datePart(i.resolvedAt) ? i.endsOn : datePart(i.resolvedAt);
  return i.endsOn;
}

/** First date whose resolved/expired items can still shape `date` (the illness return ramp); +1 day absorbs UTC timestamps vs local dates. */
export function rampLoadSince(date: string, th: Pick<EffectThresholds, "illnessReturnDays">): string {
  return addDays(date, -(Math.max(0, Math.ceil(th.illnessReturnDays)) + 1));
}

export function resolveDayEffects(items: NotebookItem[], date: string, th: EffectThresholds): DayEffects {
  const out: DayEffects = {
    unavailable: false, maxDurationMin: null, durationFractionCap: null, noIntensity: [], sportRestrictions: {},
    avoidSports: [], plannedSessions: [], reasons: [],
  };
  const contributed = new Set<string>();
  const note = (i: NotebookItem) => {
    if (!contributed.has(i.id)) {
      contributed.add(i.id);
      out.reasons.push({ itemId: i.id, summary: i.summary });
    }
  };

  for (const i of applicableItems(items, date)) {
    for (const e of i.effects) {
      if (e.type === "unavailable") out.unavailable = true;
      else if (e.type === "max_duration") out.maxDurationMin = out.maxDurationMin === null ? e.minutes : Math.min(out.maxDurationMin, e.minutes);
      else if (e.type === "no_intensity") out.noIntensity = union(out.noIntensity, e.levels);
      else if (e.type === "avoid_sport") out.avoidSports = union(out.avoidSports, e.sports);
      else if (e.type === "planned_session") out.plannedSessions.push({ sport: e.sport, durationMin: e.durationMin, intensity: e.intensity, itemId: i.id });
      note(i);
    }

    if (i.subtype === "pain") {
      const stop = (i.severity ?? 0) >= th.painStopSeverity || i.trend === "worse";
      // Proxy for "at the clear level for N consecutive days": severity is at/below the clear level and the item has
      // not been touched for painClearDays. Any update (e.g. a new, worse reading) restarts the clock.
      const cleared = i.severity !== null && i.severity <= th.painClearSeverity && i.trend !== "worse" && datePart(i.updatedAt) <= addDays(date, -th.painClearDays);
      if (stop && !cleared) {
        if (i.sport) out.sportRestrictions[i.sport] = union(out.sportRestrictions[i.sport] ?? [], BOTH);
        else out.noIntensity = union(out.noIntensity, BOTH);
        note(i);
      }
    }
  }

  // Illness return ramp: items that ended/resolved within the last illnessReturnDays days.
  for (const i of items) {
    if (!isIllness(i) || (i.status === "active" && (!i.endsOn || i.endsOn >= date))) continue;
    const end = endedOn(i);
    if (!end || end >= date || date > addDays(end, th.illnessReturnDays)) continue;
    out.noIntensity = union(out.noIntensity, BOTH);
    out.durationFractionCap = out.durationFractionCap === null ? th.illnessReturnCapFraction : Math.min(out.durationFractionCap, th.illnessReturnCapFraction);
    note(i);
  }
  return out;
}

/** Dates in [from, to] covered by an interruption item (cycle tracking excluded). */
export function excusedDates(items: NotebookItem[], from: string, to: string): Set<string> {
  const out = new Set<string>();
  for (const i of items) {
    if (!i.subtype || i.subtype === "cycle" || !INTERRUPTION_SUBTYPES.includes(i.subtype) || (i.status === "expired" && !i.endsOn)) continue;
    const start = i.startsOn ?? datePart(i.createdAt);
    let end: string;
    if (i.status === "resolved") end = i.resolvedAt ? datePart(i.resolvedAt) : (i.endsOn ?? start);
    else end = i.endsOn ?? to;
    if (i.status === "resolved" && i.endsOn && i.endsOn < end) end = i.endsOn;
    for (let d = start < from ? from : start; d <= end && d <= to; d = addDays(d, 1)) out.add(d);
  }
  return out;
}
