// apps/backend/agents/review/reviewLogic.ts
// Pure helpers for the week-review loaders (no db import): week sums, prior-week selection, work reps, shortfall decision, RPE counting.
import { addDays } from "../../utils/dates.js";

export interface TssRow { date: string; tss: number | null }

/** Sum of TSS in [from, to]; null when no row in the range has a TSS value. */
export function sumTss(rows: TssRow[], from: string, to: string): number | null {
  let sum = 0;
  let any = false;
  for (const r of rows) {
    if (r.date < from || r.date > to || r.tss === null || !Number.isFinite(r.tss)) continue;
    sum += r.tss;
    any = true;
  }
  return any ? sum : null;
}

/**
 * Weekly TSS of up to `max` most recent previous weeks, newest first. A week is dropped when it is a recovery week
 * (weekNumber 4), has null/zero TSS, or contains an illness stressor. Looks back `lookback` weeks at most.
 */
export function priorWeekTss(
  weekStart: string,
  rows: TssRow[],
  weekNumberOf: (weekStart: string) => number,
  hadIllness: (from: string, to: string) => boolean,
  max = 3,
  lookback = 6,
): number[] {
  const out: number[] = [];
  for (let i = 1; i <= lookback && out.length < max; i++) {
    const ws = addDays(weekStart, -7 * i);
    const we = addDays(ws, 6);
    if (weekNumberOf(ws) === 4) continue;
    const tss = sumTss(rows, ws, we);
    if (tss === null || tss <= 0) continue;
    if (hadIllness(ws, we)) continue;
    out.push(tss);
  }
  return out;
}

export interface Phase { intensityPct: number; durationMin: number }

export function workReps(phases: Phase[]): Phase[] {
  return phases.filter((p) => p.intensityPct >= 90);
}

export function prescribedWorkMin(phases: Phase[]): number {
  return workReps(phases).reduce((a, p) => a + p.durationMin, 0);
}

/** Evaluated only when there is hard structure and no work rep is shorter than the minimum (short reps are not loaded as efforts). */
export function shortfallEvaluable(phases: Phase[], minRepSec: number): boolean {
  const reps = workReps(phases);
  return reps.length > 0 && reps.every((p) => p.durationMin * 60 >= minRepSec);
}

/** True when achieved work minutes fall below ratio x prescribed. Null when it cannot be judged. */
export function shortfallVerdict(achievedMin: number | null, prescribedMin: number, ratio: number): boolean | null {
  if (achievedMin === null || prescribedMin <= 0) return null;
  return achievedMin / prescribedMin < ratio;
}

export interface RpeSession { intensity: string; rpe: number | null; sessionRpe: number | null }

/** Easy sessions with an RPE (rpe, falling back to session_rpe) and how many of them are at or above `high`. */
export function countEasyRpe(sessions: RpeSession[], high: number): { easyRatedSessions: number; easyHighCount: number } {
  let rated = 0;
  let highCount = 0;
  for (const s of sessions) {
    if (s.intensity !== "easy") continue;
    const v = s.rpe ?? s.sessionRpe;
    if (v === null || v === undefined) continue;
    rated++;
    if (v >= high) highCount++;
  }
  return { easyRatedSessions: rated, easyHighCount: highCount };
}

/** Unique, sorted part names from several failure lists. Empty means everything loaded. */
export function mergeIncomplete(...lists: string[][]): string[] {
  return [...new Set(lists.flat())].sort();
}

export interface DayRecord { date: string; state: string; sport: string; activityId: string | null; committed: boolean; key: boolean }

/** Done AND committed key bike sessions with an activity, not on an FTP-test day. Uses each record's own `committed`. */
export function shortfallCandidates(rows: DayRecord[], ftpTestDays: Set<string>, isBike: (sport: string) => boolean): DayRecord[] {
  return rows.filter((r) => r.state.startsWith("done_") && r.committed && r.key && isBike(r.sport) && !!r.activityId && !ftpTestDays.has(r.date));
}

/** One backtest line; incomplete weeks print `incomplete (<parts>)` instead of a tier. */
export function weekLine(weekStart: string, weekNumber: number, body: { tier: string; cause: string; flags: string; commit: string; doneGivenCommit: string } | { incomplete: string[] }): string {
  const head = `${weekStart}  ${weekNumber}  `;
  if ("incomplete" in body) return `${head}incomplete (${body.incomplete.join(", ")})`;
  return `${head}${body.tier.padEnd(12)} ${body.cause.padEnd(11)} ${body.flags}  ${body.commit}  ${body.doneGivenCommit}`;
}
