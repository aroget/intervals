// apps/backend/agents/review/weekBoundary.ts
// Pure orchestration of the weekly-review boundary step. No db import: all IO goes through injected deps
// (real ones live in weekBoundaryRunner.ts). Never logs notebook text; counts, week ids and error classes only.
import { todayFor } from "../../utils/dates.js";
import { weeksToReview, type ExistingReview } from "./weeksToReview.js";
import { buildWeekReview } from "./weekReview.js";
import type { LoadedWeek, WeekSpec } from "./reviewDeps.js";

export interface WeekReviewRow {
  athlete_id: string;
  week_start: string;
  week_end: string;
  week_number: number;
  cycle_start_date: string;
  metrics: Record<string, unknown>;
  flags: Record<string, boolean | null>;
  coverage: Record<string, unknown>;
  stressors: { id: string; kind: string; subtype: string | null }[];
  tier: string;
  cause: string;
  computed_at: string;
  finalized_at: string | null;
  superseded_at: null;
}

export interface BoundaryDeps {
  loadProfile(): Promise<{ cycleStartDate: string | null; timezone: string | null }>;
  loadThresholds(): Promise<{ lookbackWeeks: number; finalizeAfterDays: number }>;
  /** "table_missing" when migration phase4_week_reviews.sql has not been applied. */
  loadExisting(): Promise<ExistingReview[] | "table_missing">;
  loadWeek(week: WeekSpec, today: string): Promise<LoadedWeek | { incomplete: string[] } | null>;
  upsert(row: WeekReviewRow): Promise<void>;
  supersede(weekStarts: string[], now: Date): Promise<void>;
}

export interface BoundaryResult { computed: number; finalized: number; superseded: number; incomplete: number; skipped: string | null }

const errClass = (e: unknown) => (e instanceof Error ? e.name : "error");

/** Pure decision: should the daily cycle run the week boundary? (CLI/cron opt in; POST /sync never does.) */
export function shouldRunBoundary(opts: { boundary?: boolean }): boolean {
  return opts.boundary === true;
}

export async function runBoundary(deps: BoundaryDeps, athleteId: string, now: Date): Promise<BoundaryResult> {
  const res: BoundaryResult = { computed: 0, finalized: 0, superseded: 0, incomplete: 0, skipped: null };
  const profile = await deps.loadProfile();
  if (!profile.cycleStartDate) {
    console.warn("[weekBoundary] no cycle start date; skipping");
    return { ...res, skipped: "no_cycle_start" };
  }
  const cycleStart = profile.cycleStartDate;
  const today = todayFor(profile.timezone ?? "UTC", now);
  const th = await deps.loadThresholds();
  const existing = await deps.loadExisting();
  if (existing === "table_missing") {
    console.warn("[weekBoundary] week_reviews table missing (migration not applied); skipping");
    return { ...res, skipped: "table_missing" };
  }
  const plan = weeksToReview(cycleStart, today, existing, th);

  if (plan.supersede.length) {
    try {
      await deps.supersede(plan.supersede, now);
      res.superseded = plan.supersede.length;
    } catch (e) {
      console.warn("[weekBoundary] supersede failed:", errClass(e));
    }
  }

  const finalizedSame = new Set(
    existing.filter((e) => e.finalizedAt !== null && e.cycleStartDate === cycleStart).map((e) => e.weekStart),
  );
  for (const w of plan.compute) {
    try {
      if (finalizedSame.has(w.weekStart)) continue; // defensive: weeksToReview already skips these
      const loaded = await deps.loadWeek({ weekStart: w.weekStart, weekEnd: w.weekEnd, weekNumber: w.weekNumber }, today);
      if (!loaded || "incomplete" in loaded) {
        res.incomplete++;
        console.warn("[weekBoundary] week not reviewed:", w.weekStart, loaded ? loaded.incomplete.join(",") : "no input");
        continue;
      }
      const r = buildWeekReview(loaded.input, loaded.thresholds);
      await deps.upsert({
        athlete_id: athleteId,
        week_start: w.weekStart,
        week_end: w.weekEnd,
        week_number: w.weekNumber,
        cycle_start_date: cycleStart,
        metrics: { ...r.metrics, thresholds: loaded.snapshot },
        flags: r.flags,
        coverage: { usable: r.usable, hrv: { weekN: r.metrics.hrv.weekN, baselineN: r.metrics.hrv.baselineN }, sleep: { weekN: r.metrics.sleep.weekN, baselineN: r.metrics.sleep.baselineN }, shortfallsEvaluated: r.metrics.shortfallsEvaluated },
        stressors: r.stressors.map((s) => ({ id: s.id, kind: s.kind, subtype: s.subtype })),
        tier: r.tier,
        cause: r.cause,
        computed_at: now.toISOString(),
        finalized_at: w.finalize ? now.toISOString() : null,
        superseded_at: null,
      });
      res.computed++;
      if (w.finalize) res.finalized++;
    } catch (e) {
      console.warn("[weekBoundary] week failed:", w.weekStart, errClass(e));
    }
  }
  return res;
}
