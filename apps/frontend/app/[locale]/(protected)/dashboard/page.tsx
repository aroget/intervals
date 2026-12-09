"use client";

import { useState, useEffect } from "react";
import useSWR from "swr";
import { useTranslations } from "next-intl";
import { WorkoutChart, WorkoutBadge } from "@/components/WorkoutChart";
import TrainingQualityCard from "@/components/TrainingQualityCard";
import GoalHealthBanner from "@/components/GoalHealthBanner";
import GoalMilestonesCard from "@/components/GoalMilestonesCard";
import { API_URL, ATHLETE_ID, fetcher } from "@/lib/api";
import {
  SPORT_ICONS,
  READINESS_COLORS,
  INTENSITY_BORDERS,
} from "@/lib/constants";

// ── Types ─────────────────────────────────────────────────────────────────────

interface WellnessRow {
  log_date: string;
  hrv: number | null;
  hrv_score: number | null;
  rhr: number | null;
  sleep_score: number | null;
  sleep_hours: number | null;
  sleep_quality: string | null;
}

interface WorkoutPhase {
  name: string;
  durationMin: number;
  description: string;
  targetZone?: string;
}

interface Analysis {
  analysis_date: string;
  readiness_score: number;
  hrv_trend: string;
  agent_output: {
    readiness: string;
    summary: string;
    yesterdayImpact?: string;
    trainingImplication?: string;
    flags: string[];
    recommendation: string;
  };
}

interface Workout {
  workout_date: string;
  sport: string;
  duration_min: number;
  intensity: string;
  rationale: string;
  agent_output: {
    sport: string;
    durationMin: number;
    intensity: string;
    structure: { phases: WorkoutPhase[] };
    workoutStructure?: string;
    rationale?: string;
    adjustmentsFromPlan?: string[];
    periodizationPhase: string;
    energySystem?: string;
    phases?: { label: string; durationMin: number; intensityPct: number }[];
  };
}

interface Activity {
  id: string;
  activity_date: string;
  sport: string;
  name: string | null;
  duration_secs: number | null;
  distance_m: number | null;
  tss: number | null;
  intensity_factor: number | null;
  atl: number | null;
  ctl: number | null;
  joules: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  avg_power: number | null;
  normalized_power: number | null;
  decoupling: number | null;
  elevation_m: number | null;
  rpe: number | null;
}

interface SportProgress {
  sport: string;
  summary: string;
}

// ── WorkoutStructureView ──────────────────────────────────────────────────────

interface ParsedStep {
  duration: string;
  intensity: string;
}
interface ParsedSection {
  type: "step" | "intervals";
  count?: number;
  steps: ParsedStep[];
}

function parseStep(line: string): ParsedStep | null {
  const clean = line.replace(/^[-•]\s*/, ""); // strip optional leading - or bullet

  // Intervals.icu compact format: "15m description" or "15m\ndescription"
  let m = clean.match(/^(\d+)m\s+(.+)$/i);
  if (m) return { duration: `${m[1]} min`, intensity: m[2].trim() };

  // Natural language: "20 min description" or "3x10 min description"
  m = clean.match(/^(\d+(?:x\d+)?)\s+min\s+(.+)$/i);
  if (m) return { duration: `${m[1]} min`, intensity: m[2].trim() };

  return null;
}

function parseWorkoutStructure(text: string): ParsedSection[] {
  const sections: ParsedSection[] = [];
  for (const block of text.trim().split(/\n\s*\n/)) {
    const lines = block.trim().split("\n").filter(Boolean);
    if (!lines.length) continue;
    const m = lines[0].match(/^(\d+)x$/i);
    if (m) {
      const steps = lines
        .slice(1)
        .map(parseStep)
        .filter((s): s is ParsedStep => !!s);
      if (steps.length)
        sections.push({ type: "intervals", count: parseInt(m[1]), steps });
    } else {
      for (const line of lines) {
        const step = parseStep(line);
        if (step) sections.push({ type: "step", steps: [step] });
      }
    }
  }
  return sections;
}

function WorkoutStructureView({ text }: { text: string }) {
  const t = useTranslations("dashboard.workout");
  const sections = parseWorkoutStructure(text);
  let stepCount = 0;
  const totalSteps = sections.reduce(
    (n, s) => n + (s.type === "step" ? 1 : 0),
    0,
  );

  const label = (i: number, total: number) => {
    if (i === 0) return t("warmUp");
    if (i === total - 1) return t("coolDown");
    return t("mainSet");
  };

  const labelStyle: Record<string, string> = {
    [t("warmUp")]: "text-teal",
    [t("mainSet")]: "text-orange",
    [t("coolDown")]: "text-teal",
  };

  return (
    <div className="space-y-4 pt-3 border-t border-border">
      <p className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
        {t("structure")}
      </p>
      <div className="space-y-3">
        {sections.map((section, si) => {
          if (section.type === "intervals") {
            return section.steps.map((step, i) => (
              <div key={`${si}-${i}`}>
                {i === 0 && (
                  <p
                    className={`text-sm font-semibold mb-0.5 ${labelStyle[t("mainSet")]}`}
                  >
                    {t("mainSet")}
                  </p>
                )}
                <p className="text-sm text-text">
                  {step.duration} {step.intensity}
                </p>
              </div>
            ));
          }
          const lbl = label(stepCount, totalSteps);
          stepCount++;
          const step = section.steps[0];
          return (
            <div key={si}>
              <p
                className={`text-sm font-semibold mb-0.5 ${labelStyle[lbl] ?? "text-muted"}`}
              >
                {lbl}
              </p>
              <p className="text-sm text-text">
                {step.duration} {step.intensity}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── PushButton ────────────────────────────────────────────────────────────────

function PushButton({ workout }: { workout: Workout }) {
  const t = useTranslations("dashboard.workout");
  const [state, setState] = useState<"idle" | "pushing" | "done" | "error">(
    "idle",
  );

  async function push() {
    setState("pushing");
    try {
      const res = await fetch(`${API_URL}/workout/${ATHLETE_ID}/push`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: workout.workout_date }),
      });
      if (!res.ok) throw new Error(await res.text());
      setState("done");
      setTimeout(() => setState("idle"), 3000);
    } catch {
      setState("error");
      setTimeout(() => setState("idle"), 3000);
    }
  }

  const label = {
    idle: t("push"),
    pushing: t("pushing"),
    done: t("pushed"),
    error: t("pushFailed"),
  }[state];

  return (
    <button
      onClick={push}
      disabled={state === "pushing" || state === "done"}
      className={`text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 ${
        state === "done"
          ? "text-teal bg-teal/10"
          : state === "error"
            ? "text-orange bg-orange/10"
            : "text-muted hover:text-text hover:bg-[var(--bg-assistant)] border border-border"
      }`}
    >
      {label}
    </button>
  );
}

// ── MissedSessions ────────────────────────────────────────────────────────────

interface MissedDay {
  date: string;
  sport: string;
  intensity: string;
  durationMin: number | null;
  unverified?: boolean;
  candidates: { id: string; name: string; durationMin: number; sport: string }[];
}

const MISSED_REASONS = [
  "tired",
  "busy",
  "sick",
  "planned_rest",
  "did_differently",
  "other",
] as const;

function MissedSessions() {
  const t = useTranslations("dashboard.missed");
  const { data, mutate } = useSWR<{ days: MissedDay[] }>(
    `${API_URL}/adherence/${ATHLETE_ID}/unresolved?days=14`,
    fetcher,
    { revalidateOnFocus: false },
  );
  const [picking, setPicking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [warned, setWarned] = useState(false);

  async function send(date: string, reason: string, activityId?: string) {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch(`${API_URL}/adherence/${ATHLETE_ID}/reason`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, reason, activityId }),
      });
      if (!res.ok) throw new Error("request failed");
      const body = (await res.json().catch(() => null)) as { warning?: string } | null;
      setWarned(!!body?.warning);
      setPicking(null);
      await mutate();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const days = Array.isArray(data?.days) ? data.days : [];
  if (days.length === 0 && !warned) return null;

  return (
    <div className="rounded-2xl border border-border bg-bg-card p-4 sm:p-6 space-y-4 shadow-sm">
      <div className="space-y-1">
        <h2 className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
          {t("title")}
        </h2>
        <p className="text-sm text-muted">{t("subtitle")}</p>
      </div>
      {failed && <p className="text-sm text-orange">{t("error")}</p>}
      {warned && <p className="text-sm text-orange">{t("warning")}</p>}
      {days.map((d) => {
        const label = new Date(`${d.date}T00:00:00Z`).toLocaleDateString(
          undefined,
          { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" },
        );
        const detail = [
          d.sport,
          d.intensity,
          d.durationMin !== null ? `${d.durationMin} min` : null,
        ]
          .filter(Boolean)
          .join(", ");
        return (
          <div key={`${d.date}|${d.sport}`} className="space-y-2">
            <div className="text-sm font-medium text-text">
              {label} — {detail}
            </div>
            {d.unverified && (
              <p className="text-xs text-muted">{t("unverified")}</p>
            )}
            {picking === `${d.date}|${d.sport}` ? (
              <div className="space-y-2">
                <p className="text-xs text-muted">{t("pick")}</p>
                <div className="flex flex-wrap gap-2">
                  {d.candidates.map((a) => (
                    <button
                      key={a.id}
                      disabled={busy}
                      onClick={() => send(d.date, "did_differently", a.id)}
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-border text-muted hover:text-text hover:bg-[var(--bg-assistant)] transition-colors disabled:opacity-50"
                    >
                      {a.name || a.sport}, {a.durationMin} min
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {MISSED_REASONS.filter(
                  (r) => r !== "did_differently" || d.candidates.length > 0,
                ).map((r) => (
                  <button
                    key={r}
                    disabled={busy}
                    onClick={() =>
                      r === "did_differently"
                        ? setPicking(`${d.date}|${d.sport}`)
                        : send(d.date, r)
                    }
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-border text-muted hover:text-text hover:bg-[var(--bg-assistant)] transition-colors disabled:opacity-50"
                  >
                    {t(r)}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── CardSkeleton ──────────────────────────────────────────────────────────────

// ── WeekReview ────────────────────────────────────────────────────────────────

type ReviewTier = "ok" | "strained" | "debt" | "insufficient";
const REVIEW_FLAGS = [
  "hrv_suppressed",
  "sleep_debt",
  "load_stress",
  "subjective_strain",
  "easier_than_prescribed",
] as const;

interface WeekReviewData {
  weekStart: string;
  weekEnd: string;
  weekNumber: number;
  tier: ReviewTier;
  flags: Record<(typeof REVIEW_FLAGS)[number], boolean | null>;
  funnel: {
    prescribed: number;
    committed: number;
    doneCommitted: number;
    doneUncommitted: number;
  };
  sentences: string[];
}

const TIER_CHIP: Record<ReviewTier, string> = {
  ok: "text-teal bg-teal/10",
  strained: "text-orange bg-orange/10",
  debt: "text-orange bg-orange/20",
  insufficient: "text-muted bg-[var(--bg-assistant)]",
};

function WeekReview() {
  const t = useTranslations("dashboard.review");
  const { data } = useSWR<{ review: WeekReviewData | null }>(
    `${API_URL}/review/${ATHLETE_ID}/latest`,
    fetcher,
    { revalidateOnFocus: false },
  );
  const r = data?.review;
  if (!r || !r.funnel || !r.flags) return null;

  const fmt = (d: string) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  const sentences = Array.isArray(r.sentences) ? r.sentences : [];

  return (
    <div className="rounded-2xl border border-border bg-bg-card p-4 sm:p-6 space-y-3 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
            {t("title")}
          </h2>
          <p className="text-sm text-muted">
            {fmt(r.weekStart)} – {fmt(r.weekEnd)}
          </p>
        </div>
        <span
          className={`shrink-0 text-xs font-semibold px-2.5 py-1 rounded-full ${TIER_CHIP[r.tier] ?? TIER_CHIP.insufficient}`}
        >
          {t(`tier.${r.tier}`)}
        </span>
      </div>
      {sentences.length > 0 && (
        <div className="space-y-1">
          {sentences.map((s, i) => (
            <p key={i} className="text-sm text-muted leading-relaxed">
              {s}
            </p>
          ))}
        </div>
      )}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {REVIEW_FLAGS.map((k) => {
          const v = r.flags[k];
          return (
            <li key={k}>
              {t(`flag.${k}`)}:{" "}
              <span className={v === true ? "text-orange font-semibold" : ""}>
                {v === null || v === undefined
                  ? t("state.unknown")
                  : v
                    ? t("state.flagged")
                    : t("state.fine")}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CardSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="rounded-2xl border border-border bg-bg-card p-6 shadow-sm animate-pulse space-y-4">
      <div className="h-3 w-24 rounded bg-border" />
      <div className="space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className={`h-4 rounded bg-border ${i % 2 === 0 ? "w-full" : "w-3/4"}`}
          />
        ))}
      </div>
    </div>
  );
}

// ── ErrorCard ──────────────────────────────────────────────────────────────────
// Shown when a card's data fetch fails (e.g. a Vercel cold-start timeout) so it
// doesn't look identical to an indefinite loading spinner — gives the athlete
// something to act on instead of having to force a full page reload.

function ErrorCard({
  message = "Couldn't load this — the server may be waking up.",
  onRetry,
}: {
  message?: string;
  onRetry: () => void;
}) {
  return (
    <div className="rounded-2xl border border-border bg-bg-card px-4 sm:px-6 py-5 shadow-sm flex items-center justify-between gap-4">
      <p className="text-sm text-muted">{message}</p>
      <button
        onClick={onRetry}
        className="shrink-0 rounded-xl bg-orange hover:bg-peach px-4 py-2 text-xs font-semibold text-white transition-colors"
      >
        Retry
      </button>
    </div>
  );
}

// ── Main DashboardPage ────────────────────────────────────────────────────────

export default function DashboardPage() {
  const t = useTranslations("dashboard");

  const {
    data,
    isLoading,
    error: todayError,
    mutate: mutateToday,
  } = useSWR<{
    analysis: Analysis;
    workout: Workout;
    explanation?: string[];
  }>(
    `${API_URL}/analysis/${ATHLETE_ID}/today`,
    fetcher,
    {
      refreshInterval: 0,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );

  const {
    data: wellnessData,
    isLoading: wellnessLoading,
    error: wellnessError,
    mutate: mutateWellness,
  } = useSWR<{
    wellness: WellnessRow[];
  }>(`${API_URL}/analysis/${ATHLETE_ID}/wellness`, fetcher, {
    refreshInterval: 0,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
  });

  const { data: activitiesData, isLoading: activitiesLoading } = useSWR<{
    activities: Activity[];
  }>(`${API_URL}/athlete/${ATHLETE_ID}/activities?days=30`, fetcher, {
    refreshInterval: 0,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
  });

  const { data: progressData } = useSWR<{ sportProgress: SportProgress[] }>(
    `${API_URL}/analysis/${ATHLETE_ID}/sport-progress`,
    fetcher,
    {
      refreshInterval: 0,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );

  const { data: tqData } = useSWR<{
    score: number;
    label: string;
    trend: string;
  }>(`${API_URL}/analysis/${ATHLETE_ID}/training-quality`, fetcher, {
    refreshInterval: 0,
    revalidateOnFocus: false,
  });

  const [analyzingToday, setAnalyzingToday] = useState(false);

  useEffect(() => {
    if (!isLoading && data && !data.workout && !analyzingToday) {
      setAnalyzingToday(true);
      fetch(`${API_URL}/analysis/${ATHLETE_ID}/run`, { method: "POST" })
        .then(() => mutateToday())
        .finally(() => setAnalyzingToday(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, isLoading, analyzingToday]);

  const allDays = wellnessData?.wellness ?? [];
  const today = allDays[0] ?? null;

  function weekAvg(key: keyof WellnessRow): number | null {
    const vals = allDays
      .slice(1)
      .map((r: any) => r[key] as number | null)
      .filter((v): v is number => v != null);
    if (!vals.length) return null;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  }

  function trend(
    curr: number | null,
    avg: number | null | undefined,
    threshold = 1,
  ) {
    if (curr == null || avg == null) return null;
    const diff = curr - avg;
    if (Math.abs(diff) < threshold) return "stable";
    return diff > 0 ? "up" : "down";
  }

  const trendIcon = (tr: ReturnType<typeof trend>) =>
    tr === "up" ? "↑" : tr === "down" ? "↓" : tr === "stable" ? "—" : "";
  const trendColor = (tr: ReturnType<typeof trend>) => {
    if (tr === "stable" || tr == null) return "text-muted";
    return "text-orange";
  };

  // Show loading only while genuinely still fetching or running analysis —
  // an error settles isLoading to false too, so it must NOT be lumped in here
  // (previously it was, via the `!data?.analysis && !data?.workout` clause,
  // which made a failed request look identical to an infinite loading spinner).
  if ((isLoading && !todayError) || analyzingToday) {
    return (
      <div className="min-h-screen bg-bg px-4 py-8">
        <div className="max-w-2xl mx-auto space-y-6">
          <CardSkeleton rows={1} />
          <CardSkeleton rows={3} />
          <CardSkeleton rows={4} />
        </div>
      </div>
    );
  }

  // Settled but still no usable data — either the request failed (offer a
  // retry) or there's genuinely no analysis for today yet.
  if (!analyzingToday && !data?.analysis && !data?.workout) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-bg text-muted gap-4">
        <p className="font-medium">
          {todayError
            ? "Couldn't load today's data — the server may be waking up."
            : "No analysis found for today."}
        </p>
        <button
          onClick={() =>
            todayError
              ? mutateToday()
              : fetch(`${API_URL}/analysis/${ATHLETE_ID}/run`, {
                  method: "POST",
                }).then(() => mutateToday())
          }
          className="rounded-xl bg-orange hover:bg-peach px-5 py-2 text-white text-sm font-semibold transition-colors"
        >
          {todayError ? "Retry" : "Run Analysis Now"}
        </button>
      </div>
    );
  }

  const { analysis, workout } = data!;

  return (
    <>
      <div className="min-h-screen bg-bg px-4 py-8">
        <div className="max-w-2xl mx-auto space-y-6">
          {/* Health Metrics Card */}
          {wellnessLoading ? (
            <CardSkeleton rows={1} />
          ) : wellnessError && !today ? (
            <ErrorCard onRetry={() => mutateWellness()} />
          ) : today ? (
            <div className="rounded-2xl border border-border bg-bg-card px-4 sm:px-6 py-4 sm:py-5 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
                  {t("health.title")}
                </h2>
                <span className="text-xs text-muted">{today.log_date}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
                {/* HRV */}
                <div className="space-y-1 text-center">
                  <p className="text-[10px] font-semibold tracking-[0.12em] uppercase text-muted">
                    {today.hrv_score != null ? "HRV Score" : t("health.hrv")}
                  </p>
                  <div className="flex items-center justify-center gap-1">
                    <span className="text-2xl sm:text-3xl font-bold text-teal tabular-nums">
                      {today.hrv_score != null
                        ? today.hrv_score
                        : today.hrv != null
                          ? today.hrv.toFixed(0)
                          : "–"}
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-teal">
                      {today.hrv_score != null ? "/100" : "ms"}
                    </span>
                    <span
                      className={`text-sm font-semibold ${today.hrv_score != null ? trendColor(trend(today.hrv_score, weekAvg("hrv_score"))) : trendColor(trend(today.hrv, weekAvg("hrv"), 2))}`}
                    >
                      {today.hrv_score != null
                        ? trendIcon(
                            trend(today.hrv_score, weekAvg("hrv_score")),
                          )
                        : trendIcon(trend(today.hrv, weekAvg("hrv"), 2))}
                    </span>
                  </div>
                  {today.hrv_score != null && today.hrv != null && (
                    <p className="text-xs text-muted">
                      {today.hrv.toFixed(1)} ms
                    </p>
                  )}
                </div>

                {/* RHR */}
                <div className="space-y-1 text-center">
                  <p className="text-[10px] font-semibold tracking-[0.12em] uppercase text-muted">
                    {t("health.rhr")}
                  </p>
                  <div className="flex items-center justify-center gap-1">
                    <span className="text-2xl sm:text-3xl font-bold text-teal tabular-nums">
                      {today.rhr ?? "–"}
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-teal">
                      bpm
                    </span>
                    <span
                      className={`text-sm font-semibold ${trendColor(trend(today.rhr, weekAvg("rhr")))}`}
                    >
                      {trendIcon(trend(today.rhr, weekAvg("rhr")))}
                    </span>
                  </div>
                </div>

                {/* Sleep hours or Sleep Score */}
                {/* <div className="space-y-1 text-center">
                  <p className="text-[10px] font-semibold tracking-[0.12em] uppercase text-muted">
                    {today.sleep_hours != null
                      ? t("health.sleep")
                      : "Sleep Score"}
                  </p>
                  <div className="flex items-center justify-center gap-1">
                    <span className="text-2xl sm:text-3xl font-bold text-teal tabular-nums">
                      {today.sleep_hours != null
                        ? today.sleep_hours.toFixed(1)
                        : (today.sleep_score ?? "–")}
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-teal">
                      {today.sleep_hours != null ? "h" : "/100"}
                    </span>
                    <span
                      className={`text-sm font-semibold ${today.sleep_hours != null ? trendColor(trend(today.sleep_hours, weekAvg("sleep_hours"), 0.25)) : trendColor(trend(today.sleep_score, weekAvg("sleep_score"), 3))}`}
                    >
                      {today.sleep_hours != null
                        ? trendIcon(
                            trend(
                              today.sleep_hours,
                              weekAvg("sleep_hours"),
                              0.25,
                            ),
                          )
                        : trendIcon(
                            trend(today.sleep_score, weekAvg("sleep_score"), 3),
                          )}
                    </span>
                  </div>
                  {today.sleep_hours != null && today.sleep_score != null && (
                    <p className="text-xs text-muted">
                      score {today.sleep_score}/100
                    </p>
                  )}
                </div> */}

                {/* Sleep Score (separate column when sleep_hours is available) */}
                {today.sleep_hours != null && (
                  <div className="space-y-1 text-center">
                    <p className="text-[10px] font-semibold tracking-[0.12em] uppercase text-muted">
                      Sleep Score
                    </p>
                    <div className="flex items-center justify-center gap-1">
                      <span className="text-2xl sm:text-3xl font-bold text-teal tabular-nums">
                        {today.sleep_score ?? "–"}
                      </span>
                      <span className="text-xs sm:text-sm font-semibold text-teal">
                        /100
                      </span>
                      <span
                        className={`text-sm font-semibold ${trendColor(trend(today.sleep_score, weekAvg("sleep_score"), 3))}`}
                      >
                        {trendIcon(
                          trend(today.sleep_score, weekAvg("sleep_score"), 3),
                        )}
                      </span>
                    </div>
                    {/* {today.sleep_quality && (
                      <p className="text-xs text-muted capitalize">
                        {today.sleep_quality}
                      </p>
                    )} */}
                  </div>
                )}

                {/* Readiness */}
                {analysis && (
                  <div className="space-y-1 text-center">
                    <p className="text-[10px] font-semibold tracking-[0.12em] uppercase text-muted">
                      Readiness
                    </p>
                    <div className="flex items-center justify-center gap-1">
                      <span className="text-2xl sm:text-3xl font-bold tabular-nums text-teal">
                        {analysis.readiness_score}
                      </span>
                      <span className="text-xs sm:text-sm font-semibold text-teal">
                        /100
                      </span>
                    </div>
                  </div>
                )}

                {/* Training Quality */}
                {tqData?.score != null && (
                  <div className="space-y-1 text-center">
                    <p className="text-[10px] font-semibold tracking-[0.12em] uppercase text-muted">
                      Training Quality
                    </p>
                    <div className="flex items-center justify-center gap-1">
                      <span className="text-2xl sm:text-3xl font-bold tabular-nums text-teal">
                        {tqData.score}
                      </span>
                      <span className="text-xs sm:text-sm font-semibold text-teal">
                        /100
                      </span>
                    </div>
                    <p className="text-[9px] text-muted capitalize">
                      {tqData.label}
                    </p>
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* Welcome Summary Card */}
          {analysis && (
            <div className="rounded-2xl border border-border bg-gradient-to-br from-bg-card to-bg-assistant px-4 sm:px-6 py-5 sm:py-6 shadow-sm">
              <div className="flex items-start gap-3 mb-4">
                <span className="text-2xl">👋</span>
                <div className="flex-1">
                  <h1 className="text-lg font-bold text-text mb-1">
                    {new Date().toLocaleDateString("en-US", {
                      weekday: "long",
                      month: "long",
                      day: "numeric",
                    })}
                  </h1>
                  <p className="text-xs text-muted">
                    {workout?.agent_output?.periodizationPhase && (
                      <span className="capitalize">
                        {workout.agent_output.periodizationPhase} Week •{" "}
                      </span>
                    )}
                    Readiness {analysis.readiness_score}/100
                  </p>
                </div>
              </div>

              <div className="space-y-4">
                {/* State: What biometrics are telling us */}
                {analysis.agent_output?.summary && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold tracking-[0.12em] uppercase text-teal">
                        📊 State
                      </span>
                    </div>
                    <p className="text-sm text-text leading-relaxed">
                      {analysis.agent_output.summary}
                    </p>
                  </div>
                )}

                {/* Action: Today's workout and why */}
                {workout && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold tracking-[0.12em] uppercase text-orange">
                        🎯 Today's Action
                      </span>
                    </div>
                    <p className="text-sm text-text leading-relaxed">
                      <span className="font-semibold capitalize">
                        {workout.sport}
                      </span>{" "}
                      for{" "}
                      <span className="font-semibold">
                        {workout.duration_min} minutes
                      </span>{" "}
                      at{" "}
                      <span className="font-semibold capitalize">
                        {workout.intensity}
                      </span>{" "}
                      intensity. {workout.rationale}
                    </p>
                  </div>
                )}

                {/* Big Picture: Block progress context */}
                {analysis.agent_output?.trainingImplication && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold tracking-[0.12em] uppercase text-text opacity-60">
                        🏔️ Big Picture
                      </span>
                    </div>
                    <div className="text-sm text-text leading-relaxed space-y-1">
                      {analysis.agent_output?.trainingImplication && (
                        <p>{analysis.agent_output.trainingImplication}</p>
                      )}
                    </div>
                  </div>
                )}

                {/* Recovery flags if any */}
                {analysis.agent_output?.flags &&
                  analysis.agent_output.flags.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-2 border-t border-border">
                      {analysis.agent_output.flags.map((flag, i) => (
                        <span
                          key={i}
                          className="text-xs font-medium px-2.5 py-1 rounded-full bg-peach/10 text-peach border border-peach/20"
                        >
                          ⚠️ {flag}
                        </span>
                      ))}
                    </div>
                  )}
              </div>
            </div>
          )}

          {/* Goal Health Banner */}
          <GoalHealthBanner athleteId={ATHLETE_ID} />

          {/* Training Quality Card */}
          <TrainingQualityCard athleteId={ATHLETE_ID} />

          {/* Goal Milestones Card */}
          <GoalMilestonesCard athleteId={ATHLETE_ID} />

          {/* Workout Card */}
          <div
            className={`rounded-2xl border bg-bg-card p-4 sm:p-6 space-y-4 shadow-sm ${workout ? (INTENSITY_BORDERS[workout.intensity] ?? "border-border") : "border-border"}`}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
                {t("workout.title")}
              </h2>
              {workout?.agent_output?.periodizationPhase && (
                <span className="text-xs font-medium text-muted capitalize">
                  {workout.agent_output.periodizationPhase}
                </span>
              )}
            </div>
            {workout ? (
              <>
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div className="flex items-baseline gap-2 sm:gap-3">
                    <span className="text-2xl sm:text-3xl font-bold text-teal capitalize">
                      {workout.sport}
                    </span>
                    <span className="text-orange font-semibold text-sm sm:text-base">
                      {workout.duration_min} min
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <WorkoutBadge
                      energySystem={workout.agent_output?.energySystem}
                      intensity={workout.intensity}
                    />
                    <PushButton workout={workout} />
                  </div>
                </div>
                <p className="text-text text-sm leading-relaxed">
                  {workout.rationale}
                </p>

                {/* Today's prescription context */}
                {analysis &&
                  (analysis.agent_output?.trainingImplication ||
                    analysis.agent_output?.recommendation) && (
                    <div className="space-y-1.5 pt-3 border-t border-border">
                      <p className="text-[10px] font-semibold tracking-[0.12em] uppercase text-muted">
                        Today's prescription context
                      </p>
                      <p className="text-sm text-text leading-relaxed">
                        {analysis.agent_output.trainingImplication ??
                          analysis.agent_output.recommendation}
                      </p>
                    </div>
                  )}

                {data?.explanation && data.explanation.length > 0 && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-xs font-semibold uppercase tracking-widest text-muted">
                      {t("workout.why")}
                    </summary>
                    <ul className="mt-2 space-y-1">
                      {data.explanation.map((line, i) => (
                        <li key={i} className="text-sm text-text">
                          {line}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}

                {/* Training load badges */}
                {(() => {
                  const latestAct = activitiesData?.activities?.[0] ?? null;
                  const tsb =
                    latestAct?.ctl != null && latestAct?.atl != null
                      ? Math.round(latestAct.ctl - latestAct.atl)
                      : null;
                  return (
                    latestAct &&
                    (latestAct.atl != null || latestAct.ctl != null) && (
                      <div className="flex items-center gap-2 pt-3 border-t border-border flex-wrap">
                        {latestAct.atl != null && (
                          <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-orange/10 text-orange border border-orange/20">
                            ATL&nbsp;{Math.round(latestAct.atl)}
                          </span>
                        )}
                        {latestAct.ctl != null && (
                          <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-teal/10 text-teal border border-teal/20">
                            CTL&nbsp;{Math.round(latestAct.ctl)}
                          </span>
                        )}
                        {tsb !== null && (
                          <span
                            className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${
                              tsb >= 0
                                ? "bg-teal/10 text-teal border-teal/20"
                                : "bg-orange/10 text-orange border-orange/20"
                            }`}
                          >
                            TSB&nbsp;{tsb > 0 ? `+${tsb}` : tsb}
                          </span>
                        )}
                      </div>
                    )
                  );
                })()}

                {workout.agent_output?.phases &&
                workout.agent_output.phases.length > 0 ? (
                  <div className="pt-3 border-t border-border space-y-3">
                    <p className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
                      {t("workout.structure")}
                    </p>
                    <WorkoutChart
                      phases={workout.agent_output.phases}
                      sport={workout.agent_output.sport}
                    />
                    {workout.agent_output.workoutStructure && (
                      <pre className="text-sm text-text font-sans whitespace-pre-wrap leading-relaxed">
                        {workout.agent_output.workoutStructure}
                      </pre>
                    )}
                  </div>
                ) : workout.agent_output?.workoutStructure ? (
                  <div className="pt-3 border-t border-border space-y-2">
                    <p className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
                      {t("workout.structure")}
                    </p>
                    <pre className="text-sm text-text font-sans whitespace-pre-wrap leading-relaxed">
                      {workout.agent_output.workoutStructure}
                    </pre>
                  </div>
                ) : workout.agent_output?.structure?.phases?.length > 0 ? (
                  <div className="space-y-3 pt-3 border-t border-border">
                    <p className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
                      {t("workout.structure")}
                    </p>
                    {workout.agent_output.structure.phases.map((phase, i) => (
                      <div key={i} className="flex gap-4 text-sm">
                        <span className="text-orange font-semibold w-12 shrink-0 tabular-nums">
                          {phase.durationMin}m
                        </span>
                        <div>
                          <span className="font-semibold text-text">
                            {phase.name}
                          </span>
                          {phase.targetZone && (
                            <span className="text-muted">
                              {" "}
                              · {phase.targetZone}
                            </span>
                          )}
                          <p className="text-muted text-xs mt-0.5">
                            {phase.description}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-muted">
                {analyzingToday ? t("workout.generating") : t("workout.noData")}
              </p>
            )}
          </div>

          {/* Missed sessions prompt */}
          <MissedSessions />

          {/* Last week's review */}
          <WeekReview />

          {/* Sport Progress Card */}
          {progressData?.sportProgress &&
            progressData.sportProgress.length > 0 && (
              <div className="rounded-2xl border border-border bg-bg-card p-4 sm:p-6 space-y-4 shadow-sm">
                <h2 className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
                  {t("progress.title")}
                </h2>
                <div className="space-y-3">
                  {progressData.sportProgress.map((sp) => (
                    <div key={sp.sport} className="flex items-start gap-3">
                      <span className="text-xl shrink-0 mt-0.5">
                        {SPORT_ICONS[sp.sport] ?? "🏅"}
                      </span>
                      <div>
                        <p className="text-text text-xs font-semibold capitalize mb-0.5">
                          {sp.sport}
                        </p>
                        <p className="text-muted text-sm leading-relaxed">
                          {sp.summary}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
        </div>
      </div>
    </>
  );
}
