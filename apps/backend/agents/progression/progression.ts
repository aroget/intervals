// apps/backend/agents/progression/progression.ts
// Pure: the key-session progression ladder per energy system (soft targets for the coach; never overrides limits or readiness).
import type { DayState } from "../../data/processors/adherence.js";

export interface KeySession {
  date: string;
  energySystem: string;
  sport: string;
  state: DayState;
  workMinPrescribed: number | null;
  workMinActual: number | null;
  rpe: number | null;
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
export const ENERGY_CENTER_PCT: Record<string, number> = { tempo: 85, threshold: 97, vo2max: 112, anaerobic: 130 };
const BAND = 3;
const HARD_RPE = 9;
const DONE_STATES: DayState[] = ["done_manual", "done_paired", "done_named", "done_estimated"];

export const workMinutes = (phases: { durationMin: number; intensityPct: number }[]): number =>
  phases.filter((p) => p.intensityPct >= 90).reduce((a, p) => a + p.durationMin, 0);

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function computeLadder(sessions: KeySession[], opts: { interrupted: boolean; ftpDiverged: boolean }): LadderEntry[] {
  const bySystem = new Map<string, KeySession[]>();
  for (const k of sessions) if (k.state !== "excused" && k.state !== "pending") bySystem.set(k.energySystem, [...(bySystem.get(k.energySystem) ?? []), k]);
  const out: LadderEntry[] = [];
  for (const [system, list] of bySystem) {
    const prescribed = list.map((k) => k.workMinPrescribed).filter((m): m is number => m !== null && m > 0);
    const base = prescribed.length ? median(prescribed) : null;
    const center = ENERGY_CENTER_PCT[system];
    const band: [number, number] | null = center ? [center - BAND, center + BAND] : null;
    const failed = list.some((k) => k.state === "missed" || (k.rpe !== null && k.rpe >= HARD_RPE));
    const asPrescribed = list.filter((k) => DONE_STATES.includes(k.state) && (k.workMinPrescribed === null || (k.workMinActual ?? 0) >= 0.9 * k.workMinPrescribed) && (k.rpe === null || k.rpe <= 8)).length;
    const ratio = asPrescribed / list.length;
    let state: LadderState;
    let reason: string;
    if (failed || opts.interrupted) {
      state = "regress";
      reason = failed ? "a key session was missed or felt too hard" : "an illness or injury interrupted training";
    } else if (ratio >= ADVANCE_RATIO) {
      state = "advance";
      reason = `${asPrescribed} of ${list.length} key sessions went as prescribed`;
    } else {
      state = "hold";
      reason = `only ${asPrescribed} of ${list.length} key sessions went as prescribed`;
    }
    const factor = state === "advance" ? ADVANCE_FACTOR : state === "regress" ? REGRESS_FACTOR : 1;
    out.push({
      energySystem: system, state, targetWorkMin: base === null ? null : Math.round(base * factor), intensityBandPct: band,
      intensityHold: opts.ftpDiverged, reason: opts.ftpDiverged ? `${reason}; intensity is held until the FTP number is confirmed` : reason,
    });
  }
  return out;
}
