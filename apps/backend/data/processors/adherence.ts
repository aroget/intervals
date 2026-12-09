// apps/backend/data/processors/adherence.ts
// Pure: did the athlete do the prescribed session? Independent of whether it was pushed to Intervals.icu.
import { eventNameFor } from "../intervals/commit.js";
import { addDays } from "../../utils/dates.js";
import { canonicalSport } from "../../utils/sport.js";
import { matchSession, type ActForMatch, type RxForMatch } from "./sessionMatch.js";

export type DayState = "done_manual" | "done_paired" | "done_named" | "done_estimated" | "excused" | "missed" | "pending" | "unverified";
export type Reason = "tired" | "busy" | "sick" | "planned_rest" | "did_differently" | "other";
export const EXCUSING_REASONS: Reason[] = ["busy", "planned_rest", "sick"];

export interface AdherenceRx {
  date: string;
  sport: string;
  intensity: string;
  durationMin: number;
  sessionType: string | null;
  phases: RxForMatch["phases"];
  providerEventId: string | null;
  committed: boolean;
}
export interface AdherenceAct extends ActForMatch {
  id: string;
  name: string;
  pairedEventId: string | null;
}
export interface DayResult {
  date: string;
  state: DayState;
  reason: Reason | null;
  activityId: string | null;
  actualMin: number | null;
  confidence: "high" | "probable" | null;
  sessionType: string | null;
  sport: string;
  intensity: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[—–-]/g, "-").replace(/\s+/g, " ").trim();
const DONE: DayState[] = ["done_manual", "done_paired", "done_named", "done_estimated"];
const minutes = (a: AdherenceAct) => Math.round(a.durationSecs / 60);

export function classifyDay(
  rx: AdherenceRx,
  actsOnDate: AdherenceAct[],
  ctx: { today: string; ftp: number | null; excusedByNotebook: boolean; reason: { reason: Reason; activityId: string | null } | null; sessionsThatDay?: number },
): DayResult {
  const base = { date: rx.date, sessionType: rx.sessionType, sport: rx.sport, intensity: rx.intensity };
  const done = (state: DayState, a: AdherenceAct, confidence: "high" | "probable"): DayResult => ({
    ...base, state, reason: ctx.reason?.reason ?? null, activityId: a.id, actualMin: minutes(a), confidence,
  });

  if (ctx.reason?.reason === "did_differently" && ctx.reason.activityId) {
    const picked = actsOnDate.find((a) => a.id === ctx.reason!.activityId);
    if (!picked) return { ...base, state: "done_manual", reason: "did_differently", activityId: ctx.reason.activityId, actualMin: null, confidence: "high" };
    // One tap per day: on a two-session day the picked activity only completes the session of its own sport.
    if ((ctx.sessionsThatDay ?? 1) <= 1 || canonicalSport(picked.sport) === canonicalSport(rx.sport)) return done("done_manual", picked, "high");
    actsOnDate = actsOnDate.filter((a) => a.id !== picked.id);
  }
  if (rx.committed && rx.providerEventId) {
    const paired = actsOnDate.find((a) => a.pairedEventId === rx.providerEventId);
    if (paired) return done("done_paired", paired, "high");
  }
  const want = norm(eventNameFor({ sport: rx.sport, intensity: rx.intensity, durationMin: rx.durationMin }));
  const named = actsOnDate.find((a) => norm(a.name).includes(want));
  if (named) return done("done_named", named, "high");

  let best: { a: AdherenceAct; verdict: "match" | "probable"; score: number; intensityUnknown: boolean } | null = null;
  for (const a of actsOnDate) {
    const m = matchSession({ sport: rx.sport, intensity: rx.intensity, durationMin: rx.durationMin, sessionType: rx.sessionType, phases: rx.phases }, a, ctx.ftp);
    if (m.verdict !== "unlikely" && (!best || m.score > best.score)) best = { a, verdict: m.verdict, score: m.score, intensityUnknown: m.intensityUnknown };
  }
  const demanding = rx.intensity === "hard" || rx.intensity === "moderate" || rx.sessionType === "key";
  if (best && !(best.intensityUnknown && demanding)) return done("done_estimated", best.a, best.verdict === "match" ? "high" : "probable");
  // A demanding session matched on duration alone is not "done": ask the athlete (unless they already answered).
  const unverified = best && best.intensityUnknown && demanding ? best.a : null;

  if (ctx.excusedByNotebook || (ctx.reason && EXCUSING_REASONS.includes(ctx.reason.reason))) {
    return { ...base, state: "excused", reason: ctx.reason?.reason ?? null, activityId: null, actualMin: null, confidence: null };
  }
  if (rx.date >= ctx.today) return { ...base, state: "pending", reason: null, activityId: null, actualMin: null, confidence: null };
  if (unverified && !ctx.reason) return { ...base, state: "unverified", reason: null, activityId: unverified.id, actualMin: minutes(unverified), confidence: null };
  return { ...base, state: "missed", reason: ctx.reason?.reason ?? null, activityId: null, actualMin: null, confidence: null };
}

export function adherenceRates(results: DayResult[]) {
  const done = results.filter((r) => DONE.includes(r.state)).length;
  const excused = results.filter((r) => r.state === "excused").length;
  const missed = results.filter((r) => r.state === "missed").length;
  const pending = results.filter((r) => r.state === "pending").length;
  const unverified = results.filter((r) => r.state === "unverified").length;
  const due = done + missed;
  return { prescribed: results.length, done, adherence: due ? done / due : null, excused, missed, estimated: results.filter((r) => r.state === "done_estimated").length, pending, unverified };
}

export function unresolvedDays(results: DayResult[], today: string, days: number): DayResult[] {
  const from = addDays(today, -days);
  return results.filter((r) => (r.state === "missed" || r.state === "unverified") && r.reason === null && r.date >= from && r.date < today).sort((a, b) => b.date.localeCompare(a.date));
}

const weekdayOf = (d: string) => ((new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7) + 1; // 1=Mon..7=Sun
const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1) + 0.5))];
const median = (s: number[]) => (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2);

export function commitProfile(results: DayResult[]) {
  const byDay = new Map<number, DayResult[]>();
  for (const r of results) if (r.state !== "pending" && r.state !== "excused" && r.state !== "unverified") byDay.set(weekdayOf(r.date), [...(byDay.get(weekdayOf(r.date)) ?? []), r]);
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([weekday, list]) => {
    const doneList = list.filter((r) => DONE.includes(r.state));
    const mins = doneList.map((r) => r.actualMin).filter((m): m is number => m !== null).sort((a, b) => a - b);
    return {
      weekday, prescribed: list.length, done: doneList.length, rate: list.length ? doneList.length / list.length : null,
      medianMin: mins.length ? median(mins) : null, p80Min: mins.length ? pct(mins, 0.8) : null,
    };
  });
}

/** Days to offer for the tap. Nothing when inputs are incomplete: a failed reasons read would re-offer days already answered. */
export function tapDays(bundle: { results: DayResult[]; incomplete: string[] }, today: string, days: number, max: number): DayResult[] {
  if (bundle.incomplete.length) return [];
  return unresolvedDays(bundle.results, today, days).slice(0, max);
}
