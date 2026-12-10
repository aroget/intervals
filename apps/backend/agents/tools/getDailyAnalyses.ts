import { loadDailyAnalyses } from "../../db/loaders.js";
import type { AgentTool } from "../llm/types.js";

interface AnalysisSummary {
  analysisDate: string;
  readinessScore: number;
  hrvTrend: string | null;
  trainingQualityScore: number | null;
  trainingQualityLabel: string | null;
  trainingQualityTrend: string | null;
  readiness: string;
  summary: string;
  flags: string[];
  recommendation: string;
}

export const getDailyAnalyses: AgentTool<
  { athleteId: string; days?: number },
  AnalysisSummary[]
> = {
  name: "getDailyAnalyses",
  description:
    "Fetch past daily recovery analyses produced by the Recovery Agent. Returns readiness scores, HRV trends, Training Quality Score (TQS/TQ Score), flags, and recommendations. Use this to discuss trends in recovery and training quality over time.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      days: {
        type: "number",
        description: "How many days back to look (default 14, max 60)",
      },
    },
    required: ["athleteId"],
  },
  async execute({ athleteId, days = 14 }) {
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - Math.min(days, 60));

    const rows = await loadDailyAnalyses(athleteId, {
      from: since.toISOString().slice(0, 10),
    });

    return rows.map((row) => {
      const tq = row.trainingQuality as {
        score?: number;
        label?: string;
        trend?: string;
      } | null;
      return {
        analysisDate: row.analysisDate,
        readinessScore: row.readinessScore,
        hrvTrend: row.hrvTrend,
        trainingQualityScore: tq?.score ?? null,
        trainingQualityLabel: tq?.label ?? null,
        trainingQualityTrend: tq?.trend ?? null,
        readiness: row.agentOutput?.readiness ?? "unknown",
        summary: row.agentOutput?.summary ?? "",
        flags: row.agentOutput?.flags ?? [],
        recommendation: row.agentOutput?.recommendation ?? "",
      };
    });
  },
};
