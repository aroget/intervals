// apps/backend/agents/progression/progression.ts
// Pure: the key-session progression ladder per energy system (soft targets for the coach; never overrides limits or readiness).
// Target = best achieved work minutes in the window (median prescribed when nothing was measured) x step; a regress is one step
// below what was achieved and cannot compound.
import { addDays } from "../../utils/dates.js";
import type { DayState, Reason } from "../../data/processors/adherence.js";

export interface KeySession {
  date: string;
  energySystem: string;
  sport: string;
  state: DayState;
  workMinPrescribed: number | null;
  workMinActual: number | null;
  rpe: number | null;
  reason?: Reason | null;
}
export type LadderState = "advance" | "hold" | "regress" | "no_data";
export interface LadderEntry {
  energySystem: string;
  state: LadderState;
  targetWorkMin: number | null;
  intensityBandPct: [number, number] | null;
  intensityHold: boolean;
  reason: string;
}

export const ADVANCE_FACTOR = 1.12;
export const REGRESS_FACTOR = 0.85;
export const ADVANCE_RATIO = 0.7;
export const REGRESS_MISSES = 2;
export const ENERGY_CENTER_PCT: Record<string, number> = { tempo: 85, threshold: 97, vo2max: 112, anaerobic: 130 };
const BAND = 3;
const RATE_LIMIT_DAYS = 14;
const HARD_RPE = 9;
const DONE_STATES: DayState[] = ["done_manual", "done_paired", "done_named", "done_estimated"];

export const workMinutes = (phases: { durationMin: number; intensityPct: number }[]): number =>
  phases.filter((p) => p.intensityPct >= 90).reduce((a, p) => a + p.durationMin, 0);

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function computeLadder(sessions: KeySession[], opts: { interrupted: boolean; ftpDiverged: boolean; asOf?: string }): LadderEntry[] {
  const bySystem = new Map<string, KeySession[]>();
  for (const k of sessions) if (k.state !== "excused" && k.state !== "pending" && k.state !== "unverified") bySystem.set(k.energySystem, [...(bySystem.get(k.energySystem) ?? []), k]);
  const out: LadderEntry[] = [];
  for (const [system, list] of bySystem) {
    const prescribed = list.map((k) => k.workMinPrescribed).filter((m): m is number => m !== null && m > 0);
    const done = list.filter((k) => DONE_STATES.includes(k.state));
    // A done session with hard structure but no measurement (no power/FTP) is no evidence either way.
    const measured = done.filter((k) => k.workMinPrescribed === null || k.workMinActual !== null);
    const missed = list.filter((k) => k.state === "missed");
    // Each session counts at most its prescribed work: an overshoot (race, extra surges) must not anchor the target.
    const achieved = measured
      .filter((k) => k.workMinPrescribed !== null && k.workMinPrescribed > 0)
      .map((k) => (k.workMinActual !== null && k.workMinPrescribed !== null ? Math.min(k.workMinActual, k.workMinPrescribed) : k.workMinActual))
      .filter((m): m is number => m !== null && m > 0);
    // Anchor on what the athlete actually achieved, not on earlier targets: a lower prescription cannot feed back into the next one.
    const base = achieved.length ? Math.max(...achieved) : prescribed.length ? median(prescribed) : null;
    // Rate limit: never more than one step above what was prescribed 14+ days ago (the smallest prescription in the window when nothing is that old; stricter than the median, which crept upward as new targets accumulated),
    // so following each new target cannot compound upward.
    const refDate = opts.asOf ?? list.reduce((m, k) => (k.date > m ? k.date : m), "");
    const cutoff = refDate ? addDays(refDate, -RATE_LIMIT_DAYS) : "";
    const oldPrescribed = list.filter((k) => k.date <= cutoff).map((k) => k.workMinPrescribed).filter((m): m is number => m !== null && m > 0);
    const rateRef = oldPrescribed.length ? Math.max(...oldPrescribed) : prescribed.length ? Math.min(...prescribed) : null;
    const center = ENERGY_CENTER_PCT[system];
    const band: [number, number] | null = center ? [center - BAND, center + BAND] : null;
    const tooHard = done.some((k) => k.rpe !== null && k.rpe >= HARD_RPE);
    const regressWhy = tooHard
      ? "a key session felt too hard (RPE 9+)"
      : missed.some((k) => k.reason === "tired")
        ? "a key session was missed because of fatigue"
        : missed.length >= REGRESS_MISSES
          ? `${missed.length} key sessions were missed`
          : opts.interrupted
            ? "an illness or injury interrupted training"
            : null;
    // A done session with no prescribed work minutes has nothing to compare against: it cannot count as "went as prescribed".
    const judgedDone = measured.filter((k) => k.workMinPrescribed !== null);
    const asPrescribed = judgedDone.filter((k) => (k.workMinActual ?? 0) >= 0.9 * (k.workMinPrescribed as number) && (k.rpe === null || k.rpe <= 8)).length;
    const judged = judgedDone.length + missed.length;
    let state: LadderState;
    let reason: string;
    if (regressWhy) {
      state = "regress";
      reason = regressWhy;
    } else if (judged === 0) {
      state = "hold";
      reason = "no measurable key session yet (no power data or very short reps)";
    } else if (missed.length > 0) {
      state = "hold";
      reason = `${missed.length} key session(s) missed without a fatigue reason; holding`;
    } else if (asPrescribed / judged >= ADVANCE_RATIO) {
      state = "advance";
      reason = `${asPrescribed} of ${judged} key sessions went as prescribed`;
    } else {
      state = "hold";
      reason = `only ${asPrescribed} of ${judged} key sessions went as prescribed`;
    }
    const factor = state === "advance" ? ADVANCE_FACTOR : state === "regress" ? REGRESS_FACTOR : 1;
    out.push({
      energySystem: system, state, targetWorkMin: base === null ? null : Math.round(rateRef === null ? base * factor : Math.min(base * factor, rateRef * ADVANCE_FACTOR)), intensityBandPct: band,
      intensityHold: opts.ftpDiverged, reason: opts.ftpDiverged ? `${reason}; intensity is held until the FTP number is confirmed` : reason,
    });
  }
  return out;
}
