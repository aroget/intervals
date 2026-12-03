// apps/backend/data/processors/sessionMatch.ts
// Pure: estimate whether an executed activity was the prescribed session. Used only where Intervals.icu pairing and the
// event-name match could not identify it (e.g. a workout loaded on a trainer app but recorded without the workout file).
export interface RxForMatch {
  sport: string;
  intensity: string;
  durationMin: number;
  sessionType: string | null;
  /** agent_output.phases: minutes and % of FTP. */
  phases: { label: string; durationMin: number; intensityPct: number }[];
}
export interface ActForMatch {
  sport: string;
  durationSecs: number;
  tss: number | null;
  /** Fraction (0.81 = 81%), not percent. */
  intensityFactor: number | null;
  /** Intervals.icu WORK intervals: minutes and average watts. */
  efforts: { minutes: number; watts: number }[];
}
export interface MatchResult {
  score: number;
  verdict: "match" | "probable" | "unlikely";
  reasons: string[];
  /** No IF and no structure score: intensity could not be checked. */
  intensityUnknown: boolean;
}

export const MATCH_THRESHOLD = 0.75;
export const PROBABLE_THRESHOLD = 0.55;

const IF_BANDS: Record<string, [number, number]> = { easy: [0.4, 0.75], moderate: [0.7, 0.88], hard: [0.78, 1.15] };
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

function family(s: string): string {
  const t = s.toLowerCase();
  if (t.includes("run")) return "run";
  if (t.includes("bike") || t.includes("ride") || t.includes("cycl")) return "bike";
  if (t.includes("swim")) return "swim";
  return t;
}

const durationScore = (actualMin: number, rxMin: number) => (rxMin > 0 ? clamp01(1 - Math.max(0, Math.abs(actualMin / rxMin - 1) - 0.1) / 0.3) : 0);

function intensityScore(i: number | null, intensity: string): number {
  const band = IF_BANDS[intensity];
  if (!band || i === null) return 0.5; // unknown is neutral
  const out = i < band[0] ? band[0] - i : i > band[1] ? i - band[1] : 0;
  return clamp01(1 - out / 0.1);
}

/** Minutes spent at (or above) the prescribed hard-phase power; null when there is no hard structure or no FTP. */
export function workMinutesAchieved(phases: RxForMatch["phases"], efforts: ActForMatch["efforts"], ftp: number | null): number | null {
  if (ftp === null) return null;
  const work = phases.filter((p) => p.intensityPct >= 90);
  if (!work.length) return null;
  const thresholdW = 0.92 * (Math.min(...work.map((p) => p.intensityPct)) / 100) * ftp;
  return efforts.filter((e) => e.watts >= thresholdW).reduce((a, e) => a + e.minutes, 0);
}

/** Minutes spent at (or above) the prescribed hard-phase power vs the prescribed minutes; null when there is no hard structure to compare. */
function structureScore(rx: RxForMatch, act: ActForMatch, ftp: number | null): number | null {
  if (family(rx.sport) !== "bike") return null;
  const actualMin = workMinutesAchieved(rx.phases, act.efforts, ftp);
  if (actualMin === null) return null;
  const expectedMin = rx.phases.filter((p) => p.intensityPct >= 90).reduce((a, p) => a + p.durationMin, 0);
  const hi = Math.max(actualMin, expectedMin);
  return hi === 0 ? 0 : Math.min(actualMin, expectedMin) / hi;
}

export function matchSession(rx: RxForMatch, act: ActForMatch, ftp: number | null): MatchResult {
  if (family(rx.sport) !== family(act.sport)) return { score: 0, verdict: "unlikely", reasons: ["a different sport"], intensityUnknown: false };
  const parts: { w: number; s: number; why: string }[] = [
    { w: 0.4, s: durationScore(act.durationSecs / 60, rx.durationMin), why: "duration" },
    { w: 0.3, s: intensityScore(act.intensityFactor, rx.intensity), why: "intensity" },
  ];
  const structure = structureScore(rx, act, ftp);
  if (structure !== null) parts.push({ w: 0.3, s: structure, why: "interval structure" });
  const total = parts.reduce((a, p) => a + p.w, 0);
  const score = parts.reduce((a, p) => a + p.w * p.s, 0) / total;
  let verdict: MatchResult["verdict"] = score >= MATCH_THRESHOLD ? "match" : score >= PROBABLE_THRESHOLD ? "probable" : "unlikely";
  // Duration alone must not confirm a demanding session: without IF and without interval structure, cap at "probable".
  const intensityUnknown = act.intensityFactor === null && (structure === null || !act.efforts.some((e) => e.watts > 0)); // an unpowered ride scores structure 0, which is no measurement
  if (verdict === "match" && intensityUnknown && (rx.intensity === "hard" || rx.intensity === "moderate")) verdict = "probable";
  const reasons = parts.map((p) => `${p.why} ${Math.round(p.s * 100)}%`);
  if (intensityUnknown) reasons.push("intensity unknown");
  return { score: Math.round(score * 100) / 100, verdict, reasons, intensityUnknown };
}
