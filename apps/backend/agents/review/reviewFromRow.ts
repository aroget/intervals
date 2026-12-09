// apps/backend/agents/review/reviewFromRow.ts
// Pure: map a stored week_reviews row to the API shape. No db import. Malformed rows give null, never a throw.
import { z } from "zod";
import { explainReview, type WeekReview } from "./weekReview.js";

const Num = z.number().nullable();
const Status = z.object({ flag: z.boolean().nullable(), weekN: z.number(), baselineN: z.number() });
const Funnel = z.object({
  prescribed: z.number(), excused: z.number(), pending: z.number(), unverified: z.number().default(0), committed: z.number(),
  commitRate: Num, doneCommitted: z.number(), missedCommitted: z.number(), doneGivenCommit: Num,
  doneUncommitted: z.number(), keyPrescribed: z.number(), keyDone: z.number(),
});
const Flags = z.object({
  hrv_suppressed: z.boolean().nullable(), sleep_debt: z.boolean().nullable(), load_stress: z.boolean().nullable(),
  subjective_strain: z.boolean().nullable(), easier_than_prescribed: z.boolean().nullable(),
});
// Only id/kind/subtype are kept: any other key (e.g. free text) is stripped by zod.
const Stressor = z.object({ id: z.string(), kind: z.string(), subtype: z.string().nullable() });
const Metrics = z.object({
  funnel: Funnel, weekTss: Num, suggestedTss: Num, loadRatio: Num,
  shortfallsEvaluated: z.number(), hrv: Status, sleep: Status,
});
const Row = z.object({
  week_start: z.string(), week_end: z.string(), week_number: z.number(),
  tier: z.enum(["ok", "strained", "debt", "insufficient"]),
  cause: z.enum(["external", "training", "unexplained", "adherence", "none"]),
  flags: Flags, metrics: Metrics, stressors: z.array(Stressor),
  finalized_at: z.string().nullable().optional(),
});

export interface ReviewDto {
  weekStart: string; weekEnd: string; weekNumber: number;
  tier: WeekReview["tier"]; cause: WeekReview["cause"];
  flags: WeekReview["flags"]; funnel: WeekReview["metrics"]["funnel"];
  stressors: WeekReview["stressors"]; finalized: boolean; sentences: string[];
}

export function reviewFromRow(row: unknown): ReviewDto | null {
  const p = Row.safeParse(row);
  if (!p.success) return null;
  const r = p.data;
  const usable = Object.values(r.flags).filter((v) => v !== null).length;
  const review: WeekReview = { flags: r.flags, tier: r.tier, cause: r.cause, usable, metrics: r.metrics, stressors: r.stressors };
  return {
    weekStart: r.week_start, weekEnd: r.week_end, weekNumber: r.week_number,
    tier: r.tier, cause: r.cause, flags: r.flags, funnel: r.metrics.funnel, stressors: r.stressors,
    finalized: r.finalized_at != null, sentences: explainReview(review),
  };
}
