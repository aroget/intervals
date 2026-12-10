import { db } from "../../db/client.js";
import type { AgentTool } from "../llm/types.js";

const MAX_RANGE_DAYS = 92; // ~3 months

interface ActivitySummary {
  date: string;
  sport: string | null;
  durationMin: number | null;
  distanceKm: number | null;
  tss: number | null;
  avgHr: number | null;
  intensityFactor: number | null;
  rpe: number | null;
}

interface SportBreakdown {
  count: number;
  durationHours: number;
}

export const getActivitiesInRange: AgentTool<
  { athleteId: string; startDate: string; endDate: string },
  {
    startDate: string;
    endDate: string;
    clamped: boolean;
    activities: ActivitySummary[];
    summary: {
      totalActivities: number;
      totalDurationHours: number;
      totalDistanceKm: number;
      avgTss: number | null;
      bySport: Record<string, SportBreakdown>;
    };
  }
> = {
  name: "getActivitiesInRange",
  description:
    "Fetch completed activities between two explicit dates (not relative to today) — use this to look back at a specific past period, e.g. 'how did December 2023 go' or comparing one training block to another. Range is capped at ~3 months; call it more than once (with different ranges) to compare periods. Returns condensed activities plus an aggregate summary (totals, sport breakdown) rather than full raw rows.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      startDate: {
        type: "string",
        description: "Start date, inclusive (YYYY-MM-DD)",
      },
      endDate: {
        type: "string",
        description: "End date, inclusive (YYYY-MM-DD)",
      },
    },
    required: ["athleteId", "startDate", "endDate"],
  },
  async execute({ athleteId, startDate, endDate }) {
    const start = new Date(startDate);
    let end = new Date(endDate);
    let clamped = false;

    const spanDays = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
    if (spanDays > MAX_RANGE_DAYS) {
      end = new Date(start);
      end.setUTCDate(end.getUTCDate() + MAX_RANGE_DAYS);
      clamped = true;
    }
    const clampedEndDate = end.toISOString().slice(0, 10);

    const { data, error } = await db
      .from("activities")
      .select(
        "activity_date, sport, duration_secs, distance_m, tss, avg_hr, intensity_factor, rpe",
      )
      .eq("athlete_id", athleteId)
      .gte("activity_date", startDate)
      .lte("activity_date", clampedEndDate)
      .order("activity_date", { ascending: true });

    if (error) throw new Error(error.message);

    const rows = (data ?? []) as Record<string, unknown>[];
    const activities: ActivitySummary[] = rows.map((r) => ({
      date: r.activity_date as string,
      sport: r.sport as string | null,
      durationMin: r.duration_secs ? Math.round((r.duration_secs as number) / 60) : null,
      distanceKm: r.distance_m ? Math.round((r.distance_m as number) / 100) / 10 : null,
      tss: r.tss as number | null,
      avgHr: r.avg_hr as number | null,
      intensityFactor: r.intensity_factor as number | null,
      rpe: r.rpe as number | null,
    }));

    const bySport: Record<string, SportBreakdown> = {};
    let totalDurationHours = 0;
    let totalDistanceKm = 0;
    let tssSum = 0;
    let tssCount = 0;

    for (const a of activities) {
      const sport = a.sport ?? "unknown";
      const hours = (a.durationMin ?? 0) / 60;
      bySport[sport] ??= { count: 0, durationHours: 0 };
      bySport[sport].count += 1;
      bySport[sport].durationHours += hours;
      totalDurationHours += hours;
      totalDistanceKm += a.distanceKm ?? 0;
      if (a.tss != null) {
        tssSum += a.tss;
        tssCount += 1;
      }
    }

    for (const sport of Object.keys(bySport)) {
      bySport[sport].durationHours = Math.round(bySport[sport].durationHours * 10) / 10;
    }

    return {
      startDate,
      endDate: clampedEndDate,
      clamped,
      activities,
      summary: {
        totalActivities: activities.length,
        totalDurationHours: Math.round(totalDurationHours * 10) / 10,
        totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
        avgTss: tssCount ? Math.round(tssSum / tssCount) : null,
        bySport,
      },
    };
  },
};
