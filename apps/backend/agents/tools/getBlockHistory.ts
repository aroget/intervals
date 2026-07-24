import { db } from "../../db/client.js";
import type { AgentTool } from "../llm/types.js";

interface WeekBreakdown {
  weekNumber: 1 | 2 | 3 | 4;
  weekType: string;
  startDate: string;
  endDate: string;
  totalTss: number;
  totalHours: number;
  avgTqs: number | null;
  activityCount: number;
}

interface RecoveryPattern {
  type: string;
  description: string;
  confidence: number;
  data: Record<string, unknown>;
}

interface BlockSummary {
  cycleStartDate: string;
  cycleEndDate: string;
  totalActivities: number;
  totalDurationHours: number;
  totalDistanceKm: number;
  bySport: Record<string, { count: number; durationHours: number }>;
  avgTss: number | null;
  avgTqs: number | null;
  tqsTrend: string | null;
  weeklyBreakdown: WeekBreakdown[];
  recoveryPatterns: RecoveryPattern[];
  narrativeSummary: string | null;
}

export const getBlockHistory: AgentTool<
  { athleteId: string; blocks?: number },
  BlockSummary[]
> = {
  name: "getBlockHistory",
  description:
    "Fetch permanent summaries of the athlete's completed 4-week training blocks (cycles), most recent first. Each summary covers the whole block — total activities/hours/distance, sport breakdown, avg TSS, avg/trend of daily Training Quality Score (TQS), a week-by-week breakdown (for inspecting progressive overload within the block against the base/build/peak/recovery week types), detected recovery-adaptation patterns (e.g. HRV response to key sessions, recovery days needed — snapshotted as of that block's end, so comparing this across blocks shows whether the athlete is adapting better or worse over time), and a short narrative. Use this for questions about how training or recovery has progressed over multiple blocks or months (e.g. 'how has my training progressed over the last few blocks' or 'am I adapting better to hard sessions than I used to'). Summaries are only generated at the end of each block, so recent in-progress blocks won't appear yet.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      blocks: {
        type: "number",
        description: "How many recent completed blocks to fetch (default 6, max 24)",
      },
    },
    required: ["athleteId"],
  },
  async execute({ athleteId, blocks = 6 }) {
    const limit = Math.min(blocks, 24);

    const { data, error } = await db
      .from("block_summaries")
      .select(
        "cycle_start_date, cycle_end_date, total_activities, total_duration_hours, total_distance_km, sport_breakdown, avg_tss, avg_tqs, tqs_trend, weekly_breakdown, recovery_patterns, narrative_summary",
      )
      .eq("athlete_id", athleteId)
      .order("cycle_start_date", { ascending: false })
      .limit(limit);

    if (error) throw new Error(error.message);

    return ((data ?? []) as Record<string, unknown>[]).map((row) => ({
      cycleStartDate: row.cycle_start_date as string,
      cycleEndDate: row.cycle_end_date as string,
      totalActivities: row.total_activities as number,
      totalDurationHours: row.total_duration_hours as number,
      totalDistanceKm: row.total_distance_km as number,
      bySport:
        (row.sport_breakdown as Record<
          string,
          { count: number; durationHours: number }
        >) ?? {},
      avgTss: row.avg_tss as number | null,
      avgTqs: row.avg_tqs as number | null,
      tqsTrend: row.tqs_trend as string | null,
      weeklyBreakdown: (row.weekly_breakdown as WeekBreakdown[]) ?? [],
      recoveryPatterns: (row.recovery_patterns as RecoveryPattern[]) ?? [],
      narrativeSummary: row.narrative_summary as string | null,
    }));
  },
};
