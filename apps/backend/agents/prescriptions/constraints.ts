// apps/backend/agents/prescriptions/constraints.ts
// Pure: the hard constraints a day's prescription must respect. Phase 3a fills them from readiness only;
// Phase 3b merges notebook effects into the same shape.
export type Level = "moderate" | "hard";
export type Readiness = "high" | "moderate" | "low" | "rest";

export interface DayConstraints {
  restOnly: boolean;
  maxDurationMin: number | null;
  noIntensity: Level[];
  sportRestrictions: Record<string, Level[]>;
  avoidSports: string[];
  reasons: string[];
}

export function constraintsFromReadiness(readiness: Readiness): DayConstraints {
  const base: DayConstraints = { restOnly: false, maxDurationMin: null, noIntensity: [], sportRestrictions: {}, avoidSports: [], reasons: [] };
  if (readiness === "rest") return { ...base, restOnly: true, reasons: ["readiness is rest"] };
  if (readiness === "low") return { ...base, noIntensity: ["hard"], reasons: ["readiness is low"] };
  return base;
}

import { canonicalSport } from "../../utils/sport.js";

type Lvl = "rest" | "easy" | "moderate" | "hard";
const LEVELS: Lvl[] = ["rest", "easy", "moderate", "hard"];
const RANK: Record<string, number> = { rest: 0, easy: 1, moderate: 2, hard: 3 };
// PLACEHOLDER bands pending coach review: % at which a step counts as moderate / hard, per Intervals.icu target unit.
const STEP_BANDS: Record<string, [number, number]> = { ftp: [76, 91], pace: [88, 95], lthr: [90, 95], hr: [82, 90] };
const PCT_RE = /(\d{2,3})(?:\s*-\s*(\d{2,3}))?\s*%\s*(ftp|pace|lthr|hr|mmp)?/gi;
const ZONE_RE = /\bz([1-7])\b/gi;
const TIME_TOKEN = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i;
const levelOf = (pct: number, [mod, hard]: [number, number]): Lvl => (pct >= hard ? "hard" : pct >= mod ? "moderate" : "easy");

/** Hardest step of an Intervals.icu workout code (percent targets and zones only; absolute watts/pace are not classifiable). */
export function structureLevel(structure: string | null | undefined): "easy" | "moderate" | "hard" | null {
  if (!structure) return null;
  let r = -1;
  for (const m of structure.matchAll(PCT_RE)) {
    const unit = (m[3] ?? "ftp").toLowerCase();
    r = Math.max(r, RANK[levelOf(Number(m[2] ?? m[1]), STEP_BANDS[unit === "mmp" ? "ftp" : unit])]);
  }
  for (const m of structure.matchAll(ZONE_RE)) r = Math.max(r, Number(m[1]) >= 4 ? 3 : Number(m[1]) === 3 ? 2 : 1);
  return r < 1 ? null : (LEVELS[r] as "easy" | "moderate" | "hard");
}

/** Total minutes of an Intervals.icu workout code ("4x" repeats the following steps until a blank line); null without time steps. */
export function structureMinutes(structure: string | null | undefined): number | null {
  if (!structure) return null;
  let total = 0;
  let mult = 1;
  let found = false;
  for (const raw of structure.split("\n")) {
    const line = raw.trim();
    if (!line) { mult = 1; continue; }
    const rep = /(?:^|\s)(\d+)\s*x$/i.exec(line);
    if (rep) { mult = Number(rep[1]); continue; }
    if (!line.startsWith("-")) { mult = 1; continue; }
    const toks = line.slice(1).trim().split(/\s+/);
    let lineMult = 1;
    const pre = /^(\d+)x$/i.exec(toks[0] ?? "");
    if (pre) { lineMult = Number(pre[1]); toks.shift(); }
    let secs = 0;
    let any = false;
    for (const tok of toks) {
      const t = TIME_TOKEN.exec(tok);
      if (!t || (!t[1] && !t[2] && !t[3])) { if (any) break; continue; }
      secs += Number(t[1] ?? 0) * 3600 + Number(t[2] ?? 0) * 60 + Number(t[3] ?? 0);
      any = true;
    }
    if (any) { total += mult * lineMult * (secs / 60); found = true; }
  }
  return found ? Math.round(total) : null;
}

export interface RxForCheck {
  sport: string | null;
  durationMin: number | null;
  intensity: string | null;
  /** The workout code that is pushed to Intervals: its hardest step and total time count too. */
  structure?: string | null;
  phases?: { durationMin: number; intensityPct: number }[] | null;
}

function effectiveLevel(rx: RxForCheck): string | null {
  if (rx.intensity === "rest") return "rest";
  const real = (rx.phases ?? []).filter((p) => Number.isFinite(p.durationMin) && Number.isFinite(p.intensityPct) && p.durationMin > 0 && p.intensityPct > 0);
  const phasePct = real.length ? Math.max(...real.map((p) => p.intensityPct)) : null;
  const cands = [rx.intensity, rx.intensity === "rest" ? null : structureLevel(rx.structure), phasePct === null ? null : levelOf(phasePct, STEP_BANDS.ftp)];
  let best: string | null = null;
  for (const l of cands) if (l && (best === null || (RANK[l] ?? 0) > (RANK[best] ?? 0))) best = l;
  return best;
}

function effectiveMinutes(rx: RxForCheck): number | null {
  const real = (rx.phases ?? []).filter((p) => Number.isFinite(p.durationMin) && p.durationMin > 0);
  const phaseSum = real.length ? real.reduce((a, p) => a + p.durationMin, 0) : null;
  const known = [rx.durationMin, phaseSum, structureMinutes(rx.structure)].filter((m): m is number => m !== null);
  return known.length ? Math.max(...known) : null;
}

export function violations(rx: RxForCheck, c: DayConstraints): string[] {
  const out: string[] = [];
  const label = rx.intensity;
  const level = effectiveLevel(rx);
  const minutes = effectiveMinutes(rx);
  const sport = canonicalSport(rx.sport);
  const isRest = label === "rest";
  const levels = [...new Set([label, level].filter((l): l is string => !!l))];
  const say = (l: string) => (l === label ? `${l}` : `the workout structure is ${l};`);
  if (c.restOnly && level !== null && level !== "rest") out.push("a rest day is required");
  if (c.maxDurationMin !== null && minutes !== null && minutes > c.maxDurationMin) out.push(`${minutes} min exceeds the ${c.maxDurationMin} min cap`);
  for (const l of levels) if ((c.noIntensity as string[]).includes(l)) out.push(l === label ? `${l} intensity is not allowed` : `${say(l)} ${l} intensity is not allowed`);
  const restricted = new Set(Object.entries(c.sportRestrictions).filter(([s]) => canonicalSport(s) === sport).flatMap(([, l]) => l as string[]));
  for (const l of levels) if (sport && !isRest && restricted.has(l)) out.push(l === label ? `${l} ${rx.sport} is not allowed` : `${say(l)} ${l} ${rx.sport} is not allowed`);
  if (sport && !isRest && level !== "rest" && c.avoidSports.some((s) => canonicalSport(s) === sport)) out.push(`${rx.sport} should be avoided`);
  return out;
}
