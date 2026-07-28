"use client";

import useSWR from "swr";
import { API_URL, fetcher } from "@/lib/api";

// ── Types ─────────────────────────────────────────────────────────────────────

interface Milestone {
  id: string;
  description: string;
}

interface GoalIssue {
  milestoneId: string;
  type: "missed" | "stalled" | "achieved" | "goal_changed";
  description: string;
}

interface GoalsResponse {
  milestones: Milestone[];
  issues: GoalIssue[];
}

interface GoalHealthBannerProps {
  athleteId: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const ISSUE_ICON: Record<string, string> = {
  achieved: "🎉",
  missed: "⚠️",
  stalled: "⏸️",
  goal_changed: "✏️",
};

const ISSUE_STYLES: Record<string, string> = {
  achieved: "bg-teal/10 text-teal border-teal/20",
  missed: "bg-orange-bright/10 text-orange-bright border-orange-bright/20",
  stalled: "bg-orange/10 text-orange border-orange/20",
  goal_changed: "bg-orange/10 text-orange border-orange/20",
};

// ── Component ─────────────────────────────────────────────────────────────────

/**
 * Lists every simultaneously-broken/notable milestone issue in one place —
 * each row names the specific milestone and issue type, rather than
 * surfacing only one issue at a time.
 */
export default function GoalHealthBanner({ athleteId }: GoalHealthBannerProps) {
  const { data } = useSWR<GoalsResponse>(`${API_URL}/goals/${athleteId}`, fetcher, {
    refreshInterval: 0,
    revalidateOnFocus: false,
  });

  const issues = data?.issues ?? [];
  if (!issues.length) return null;

  return (
    <div className="rounded-2xl border border-border bg-bg-card px-4 sm:px-6 py-4 sm:py-5 shadow-sm space-y-2">
      {issues.map((issue, i) => {
        const milestone = data?.milestones.find((m) => m.id === issue.milestoneId);
        return (
          <div
            key={`${issue.milestoneId}-${issue.type}-${i}`}
            className={`flex items-start gap-2 text-sm px-3 py-2 rounded-lg border ${ISSUE_STYLES[issue.type]}`}
          >
            <span>{ISSUE_ICON[issue.type]}</span>
            <div>
              {milestone && (
                <span className="font-semibold">{milestone.description}: </span>
              )}
              <span>{issue.description}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
