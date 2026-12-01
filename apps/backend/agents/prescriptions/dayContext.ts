// apps/backend/agents/prescriptions/dayContext.ts
// Pure: compose the day's hard constraints from readiness + active notebook effects, and pick a planned session only if it fits.
import { resolveDayEffects, type DayEffects, type EffectThresholds } from "../notebook/effects.js";
import { describeEffect, refFor } from "../notebook/render.js";
import type { NotebookItem } from "../notebook/types.js";
import { constraintsFromReadiness, violations, type DayConstraints, type Level, type Readiness } from "./constraints.js";

export interface PlannedSession {
  sport: string;
  durationMin: number;
  intensity: "easy" | "moderate" | "hard";
  itemId: string;
}

export function constraintsForDay(readiness: Readiness, fx: DayEffects, todayMaxMin: number): DayConstraints {
  const base = constraintsFromReadiness(readiness);
  const caps: number[] = [];
  if (fx.maxDurationMin !== null) caps.push(fx.maxDurationMin);
  if (fx.durationFractionCap !== null) caps.push(Math.floor(todayMaxMin * fx.durationFractionCap));
  const sportRestrictions: Record<string, Level[]> = {};
  for (const [sport, levels] of Object.entries(fx.sportRestrictions)) sportRestrictions[sport] = [...new Set(levels)];
  return {
    restOnly: base.restOnly || fx.unavailable,
    maxDurationMin: caps.length ? Math.min(...caps) : null,
    noIntensity: [...new Set([...base.noIntensity, ...fx.noIntensity])] as Level[],
    sportRestrictions,
    avoidSports: [...new Set(fx.avoidSports)],
    reasons: [...base.reasons, ...fx.reasons.map((r) => `notebook: ${r.summary}`)],
  };
}

export function plannedSessionFor(fx: DayEffects, c: DayConstraints): { session: PlannedSession | null; skipped: { itemId: string; reasons: string[] }[] } {
  const skipped: { itemId: string; reasons: string[] }[] = [];
  for (const p of fx.plannedSessions) {
    const v = violations({ sport: p.sport, durationMin: p.durationMin, intensity: p.intensity }, c);
    if (v.length === 0) return { session: { ...p }, skipped };
    skipped.push({ itemId: p.itemId, reasons: v });
  }
  return { session: null, skipped };
}

/** Lines for the coach's "HARD LIMITS TODAY" block. Empty when nothing is limited. */
export function limitsText(c: DayConstraints): string[] {
  const out: string[] = [];
  if (c.restOnly) out.push("REST ONLY — no training today");
  if (c.maxDurationMin !== null) out.push(`Maximum duration: ${c.maxDurationMin} min`);
  if (c.noIntensity.length) out.push(`No ${c.noIntensity.join("/")} intensity`);
  if (c.avoidSports.length) out.push(`Avoid: ${c.avoidSports.join(", ")}`);
  for (const [sport, levels] of Object.entries(c.sportRestrictions)) out.push(`${sport}: no ${levels.join("/")} intensity`);
  return out;
}

export function appliedItems(items: NotebookItem[], fx: DayEffects): { ref: string; summary: string; effects: string[] }[] {
  return fx.reasons.map((r) => {
    const it = items.find((i) => i.id === r.itemId);
    return { ref: refFor(r.itemId), summary: r.summary.slice(0, 80), effects: (it?.effects ?? []).map(describeEffect) };
  });
}

export interface DayContext {
  constraints: DayConstraints;
  planned: PlannedSession | null;
  skippedPlanned: { itemId: string; reasons: string[] }[];
  limits: string[];
  applied: { ref: string; summary: string; effects: string[] }[];
  effects: DayEffects;
}

export function composeDayContext(items: NotebookItem[], th: EffectThresholds, date: string, readiness: Readiness, todayMaxMin: number): DayContext {
  const effects = resolveDayEffects(items, date, th);
  const constraints = constraintsForDay(readiness, effects, todayMaxMin);
  const { session, skipped } = plannedSessionFor(effects, constraints);
  return { constraints, planned: session, skippedPlanned: skipped, limits: limitsText(constraints), applied: appliedItems(items, effects), effects };
}
