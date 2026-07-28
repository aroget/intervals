"use client";

import useSWR from "swr";
import { useTranslations } from "next-intl";
import { API_URL, fetcher } from "@/lib/api";

// ── Types ─────────────────────────────────────────────────────────────────────

type MetricKey = "ftp" | "runningThresholdPace" | "runningVolumeKm";

interface Milestone {
  id: string;
  metricKey: MetricKey;
  description: string;
  baselineValue: number;
  baselineDate: string;
  targetValue: number;
  targetDate: string;
  status: "active" | "achieved" | "missed" | "superseded";
}

interface MilestoneProgress {
  milestoneId: string;
  metricKey: MetricKey;
  status: "ahead" | "on_pace" | "behind";
  currentValue: number | null;
  expectedValue: number | null;
}

interface GoalsResponse {
  milestones: Milestone[];
  progress: MilestoneProgress[];
}

interface GoalMilestonesCardProps {
  athleteId: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatMetricValue(metricKey: MetricKey, value: number): string {
  if (metricKey === "runningThresholdPace") {
    const m = Math.floor(value / 60);
    const s = Math.round(value % 60);
    return `${m}:${String(s).padStart(2, "0")}/km`;
  }
  if (metricKey === "ftp") return `${Math.round(value)}W`;
  return `${Math.round(value * 10) / 10}km/wk`;
}

const PROGRESS_STYLES: Record<string, string> = {
  ahead: "text-teal",
  on_pace: "text-muted",
  behind: "text-orange",
};

const PROGRESS_LABELS: Record<string, string> = {
  ahead: "Ahead",
  on_pace: "On pace",
  behind: "Behind",
};

const STATUS_BADGE: Record<string, string> = {
  active: "bg-teal/10 text-teal border-teal/20",
  achieved: "bg-teal/10 text-teal border-teal/20",
  missed: "bg-orange-bright/10 text-orange-bright border-orange-bright/20",
  superseded: "bg-border text-muted border-border",
};

// ── Component ─────────────────────────────────────────────────────────────────

export default function GoalMilestonesCard({ athleteId }: GoalMilestonesCardProps) {
  const t = useTranslations("dashboard.goals");
  const { data, error, isLoading } = useSWR<GoalsResponse>(
    `${API_URL}/goals/${athleteId}`,
    fetcher,
    { refreshInterval: 0, revalidateOnFocus: false },
  );

  if (isLoading) {
    return (
      <div className="rounded-2xl border border-border bg-bg-card px-4 sm:px-6 py-4 sm:py-5 shadow-sm animate-pulse space-y-3">
        <div className="h-3 w-32 rounded bg-border" />
        <div className="h-16 rounded bg-border" />
      </div>
    );
  }

  const milestones = (data?.milestones ?? []).filter((m) => m.status !== "superseded");

  if (error || !milestones.length) {
    return (
      <div className="rounded-2xl border border-border bg-bg-card px-4 sm:px-6 py-4 sm:py-5 shadow-sm">
        <p className="text-xs font-semibold tracking-[0.15em] uppercase text-muted mb-2">
          {t("title")}
        </p>
        <p className="text-sm text-muted">{t("noData")}</p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border bg-bg-card px-4 sm:px-6 py-4 sm:py-5 shadow-sm space-y-4">
      <p className="text-xs font-semibold tracking-[0.15em] uppercase text-muted">
        {t("title")}
      </p>

      {milestones.map((m) => {
        const p = data?.progress.find((pr) => pr.milestoneId === m.id);
        const rawFraction =
          m.targetValue !== m.baselineValue
            ? ((p?.currentValue ?? m.baselineValue) - m.baselineValue) /
              (m.targetValue - m.baselineValue)
            : 1;
        const fraction = Math.min(1, Math.max(0, rawFraction));

        return (
          <div key={m.id} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-text truncate">
                {m.description}
              </span>
              <span
                className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border capitalize ${STATUS_BADGE[m.status]}`}
              >
                {m.status}
              </span>
            </div>

            <div className="flex items-center justify-between text-[11px] text-muted">
              <span>{formatMetricValue(m.metricKey, m.baselineValue)}</span>
              {p && m.status === "active" && (
                <span className={`font-semibold ${PROGRESS_STYLES[p.status]}`}>
                  {PROGRESS_LABELS[p.status]}
                  {p.currentValue != null
                    ? ` — ${formatMetricValue(m.metricKey, p.currentValue)}`
                    : ""}
                </span>
              )}
              <span>{formatMetricValue(m.metricKey, m.targetValue)}</span>
            </div>

            <div className="h-1.5 rounded-full bg-border overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  m.status === "missed" ? "bg-orange-bright" : "bg-teal"
                }`}
                style={{ width: `${fraction * 100}%` }}
              />
            </div>

            <p className="text-[11px] text-muted">
              Target by {m.targetDate}
            </p>
          </div>
        );
      })}
    </div>
  );
}
