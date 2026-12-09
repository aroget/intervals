// apps/backend/agents/notebook/conflicts.ts
// Pure: which already-prescribed workouts violate the notebook's current effects? Surfaced to the coach after a write
// so it can propose an adjustment (nothing is changed here).
import { resolveDayEffects, type EffectThresholds } from "./effects.js";
import { canonicalSport } from "../../utils/sport.js";
import type { NotebookItem } from "./types.js";

export interface PrescriptionLite {
  workoutDate: string;
  sport: string | null;
  durationMin: number | null;
  intensity: string | null;
}

export interface Conflict {
  date: string;
  sport: string | null;
  intensity: string | null;
  durationMin: number | null;
  reasons: string[];
}

export function findConflicts(items: NotebookItem[], prescriptions: PrescriptionLite[], th: EffectThresholds): Conflict[] {
  const out: Conflict[] = [];
  for (const rx of prescriptions) {
    const fx = resolveDayEffects(items, rx.workoutDate, th);
    const reasons: string[] = [];
    if (fx.unavailable) reasons.push("athlete is unavailable that day");
    if (fx.maxDurationMin !== null && rx.durationMin !== null && rx.durationMin > fx.maxDurationMin) {
      reasons.push(`${rx.durationMin} min exceeds the ${fx.maxDurationMin} min cap`);
    }
    if (rx.intensity && (fx.noIntensity as string[]).includes(rx.intensity)) reasons.push(`${rx.intensity} intensity is not allowed`);
    const cs = canonicalSport(rx.sport);
    if (cs && rx.intensity && Object.entries(fx.sportRestrictions).some(([k, l]) => canonicalSport(k) === cs && (l as string[]).includes(rx.intensity as string))) {
      reasons.push(`${rx.intensity} ${rx.sport} is not allowed`);
    }
    if (cs && fx.avoidSports.some((a) => canonicalSport(a) === cs)) reasons.push(`${rx.sport} should be avoided`);
    if (reasons.length) out.push({ date: rx.workoutDate, sport: rx.sport, intensity: rx.intensity, durationMin: rx.durationMin, reasons });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
