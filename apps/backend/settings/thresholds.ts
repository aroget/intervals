// apps/backend/settings/thresholds.ts
// Pure. Every tunable number in the coaching system is a registry entry resolved per athlete:
// override → calibration → level default → global default. Code never reads a literal.
// Safety keys can only be tightened (never loosened) relative to the athlete's level default.
// NOTE: every safety default below is a PLACEHOLDER awaiting professional review (spec 3.16).

export type Level = "beginner" | "intermediate" | "advanced";

export interface AthleteSettings {
  level: Level;
  overrides: Record<string, number>;
  calibration: Record<string, { value: number; n: number }>;
}

export const DEFAULT_SETTINGS: AthleteSettings = { level: "intermediate", overrides: {}, calibration: {} };

interface ThresholdDef {
  default: number;
  levels?: Partial<Record<Level, number>>;
  /** Present on safety keys: which direction is the more conservative one. */
  safety?: "lower_is_safer" | "higher_is_safer";
  /** Sane [min, max] for safety keys; a resolved value is clamped into it (after the tighten-only rule). */
  bounds?: readonly [number, number];
}

export const THRESHOLDS = {
  // Pain: stop intensity at/above this 0–10 severity (or when worsening) for the affected sport.
  "notebook.pain_stop_severity": { default: 4, bounds: [1, 10], safety: "lower_is_safer" },
  // Pain: restriction lifts only once severity is at/below this…
  "notebook.pain_clear_severity": { default: 2, bounds: [0, 5], safety: "lower_is_safer" },
  // …and has stayed there this many days.
  "notebook.pain_clear_days": { default: 2, bounds: [1, 14], safety: "higher_is_safer" },
  // Illness: days after the illness ends/resolves with no intensity and a capped duration.
  "notebook.illness_return_days": { default: 3, levels: { beginner: 4 }, bounds: [1, 14], safety: "higher_is_safer" },
  // Illness return: duration cap as a fraction of what would otherwise be prescribed.
  "notebook.illness_return_cap_fraction": { default: 0.6, bounds: [0.2, 1], safety: "lower_is_safer" },
  // Health items at/above this severity need athlete-quoted evidence to be resolved by the LLM.
  "notebook.health_evidence_min_severity": { default: 4, bounds: [1, 10], safety: "lower_is_safer" },
  // Physiological red flags (spec 3.11): resting HR / HRV against the athlete's own baseline. Lower is safer (earlier flag).
  "redflag.rhr_soft_delta_bpm": { default: 5, bounds: [2, 20], safety: "lower_is_safer" },
  "redflag.rhr_soft_days": { default: 2, bounds: [1, 14], safety: "lower_is_safer" },
  "redflag.rhr_hard_delta_bpm": { default: 10, bounds: [2, 20], safety: "lower_is_safer" },
  "redflag.rhr_hard_days": { default: 3, bounds: [1, 14], safety: "lower_is_safer" },
  "redflag.hrv_soft_sd": { default: 1.5, bounds: [0.5, 3], safety: "lower_is_safer" },
  "redflag.hrv_soft_days": { default: 5, bounds: [1, 14], safety: "lower_is_safer" },
  "redflag.soft_to_hard_days": { default: 7, bounds: [1, 14], safety: "lower_is_safer" },
  // How long an athlete's clear of a PHYSIOLOGICAL hard flag holds while markers do not get worse (0 = never; settings can only shorten).
  "redflag.ack_days": { default: 3, bounds: [0, 7], safety: "lower_is_safer" },
  "redflag.ack_rhr_margin_bpm": { default: 2, bounds: [0, 5], safety: "lower_is_safer" },
  "redflag.ack_hrv_margin_pct": { default: 10, bounds: [0, 20], safety: "lower_is_safer" },
  // More than this many excused days in a 4-week block prompts a check-in.
  "notebook.excused_days_checkin": { default: 7, levels: { beginner: 5 } },
  // Weekly review (Phase 4). Defaults pending coach review; none of these can loosen a safety limit.
  "review.hrv_baseline_days": { default: 60 },
  "review.hrv_min_baseline": { default: 14 },
  "review.hrv_min_week_days": { default: 4 },
  "review.hrv_swc_sd": { default: 0.5 },
  "review.hrv_days_below": { default: 3 },
  "review.sleep_sd": { default: 1 },
  "review.sleep_min_nights": { default: 4 },
  "review.load_week_ratio": { default: 1.25 },
  "review.load_min_prior_weeks": { default: 2 },
  "review.rpe_high": { default: 7 },
  "review.adherence_missed_committed": { default: 2 },
  "review.adherence_min_committed": { default: 3 },
  "review.adherence_done_given_commit": { default: 0.6 },
  "review.rpe_easy_sessions": { default: 3 },
  "review.shortfall_ratio": { default: 0.8 },
  "review.shortfall_count": { default: 2 },
  "review.shortfall_min_rep_sec": { default: 120 },
  "review.min_usable_flags": { default: 3 },
  "review.lookback_weeks": { default: 4, bounds: [3, 12] },
  "review.finalize_after_days": { default: 14, bounds: [7, 60] },
} as const satisfies Record<string, ThresholdDef>;

export type ThresholdKey = keyof typeof THRESHOLDS;

const clamp = (v: number, b?: readonly [number, number]) => (b ? Math.min(b[1], Math.max(b[0], v)) : v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function resolveThreshold(
  key: ThresholdKey,
  settings: Partial<AthleteSettings> = DEFAULT_SETTINGS,
): { value: number; source: "override" | "calibration" | "level" | "default" } {
  const def = THRESHOLDS[key] as ThresholdDef;
  const level = settings.level ?? "intermediate";
  const levelValue = def.levels?.[level];
  const base = levelValue ?? def.default;
  const baseSource: "level" | "default" = levelValue !== undefined ? "level" : "default";

  const candidates: { value: unknown; source: "override" | "calibration" }[] = [
    { value: settings.overrides?.[key], source: "override" },
    { value: settings.calibration?.[key]?.value, source: "calibration" },
  ];
  for (const c of candidates) {
    if (!isNum(c.value)) continue;
    if (def.safety === "lower_is_safer" && c.value > base) continue; // would loosen → ignore
    if (def.safety === "higher_is_safer" && c.value < base) continue; // would loosen → ignore
    return { value: clamp(c.value, def.bounds), source: c.source };
  }
  return { value: clamp(base, def.bounds), source: baseSource };
}

export function thresholdValue(key: ThresholdKey, settings?: Partial<AthleteSettings>): number {
  return resolveThreshold(key, settings).value;
}
