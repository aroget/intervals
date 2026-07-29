/**
 * Block Summary — weekly cron that only does work on the Sunday marking the
 * end of the athlete's current 4-week training cycle ("block").
 *
 * Cycle-end detection: `athlete_profiles.cycle_start_date` is the authoritative
 * source for cycle boundaries — it's what `cycleTracker.getCyclePosition`,
 * `blockAnalysis.getBlockAnalysis`, `daily.ts`, and every other consumer in
 * this codebase reads to compute "where are we in the block". Blocks repeat
 * every 28 days from that date, always mapped to the default
 * base/build/peak/recovery week types.
 *
 * On a non-boundary Sunday (or if `cycle_start_date` is unset) this no-ops
 * after logging why. Called by GitHub Actions cron or `pnpm block-summary`.
 */
import "dotenv/config";
import { db } from "../db/client.js";
import { loadProfile, loadActivities, loadWellness } from "../db/loaders.js";
import { chat } from "./llm/adapter.js";
import {
  analyzeAllRecoveryPatterns,
  type RecoveryPattern,
} from "../data/processors/recoveryPatterns.js";
import { computeCurrentBlockBounds } from "../data/processors/cycleTracker.js";
import { calculateBlockCompliance } from "../data/processors/weeklyCompliance.js";
import { evaluateLoadGate } from "../data/processors/loadGate.js";
import {
  getMetricDefinition,
  isBetter,
  type MetricKey,
} from "../data/processors/metricRegistry.js";
import {
  capIncreaseStreak,
  type Checkpoint,
} from "../data/processors/goalCheckpoints.js";
import type { Activity, AthleteProfile, ComputedMetrics } from "../types.js";

// How far back to look for recovery-adaptation patterns (HRV response to key
// sessions, recovery days needed, etc). Wider than one block since the
// pattern detectors need ~5-8 weeks of samples for statistical confidence —
// scoping this to just the current block would usually be too sparse.
const RECOVERY_PATTERN_WINDOW_DAYS = 90;

// The numeric field each recovery-pattern type's "how much is this costing the
// athlete" value lives under, and how much it must move to count as a real
// change rather than noise. For all three, a LOWER value means the athlete is
// recovering faster / tolerating load better — never invert this per type.
const PATTERN_TREND_FIELDS: Record<string, { field: string; epsilon: number }> = {
  hrv_after_key_sessions: { field: "avgDrop", epsilon: 2 },
  recovery_days_needed: { field: "avgDays", epsilon: 0.5 },
  back_to_back_tolerance: { field: "avgHrvDrop", epsilon: 2 },
};

/**
 * Enriches each current-block recovery pattern with `previousValue`/`delta`/
 * `trend` diffed against the same pattern type from the prior block, so
 * block-over-block adaptation ("recovering faster than 3 months ago") is a
 * stored fact rather than something an LLM has to infer from raw arrays.
 */
function withBlockOverBlockTrend(
  current: RecoveryPattern[],
  previous: RecoveryPattern[],
): RecoveryPattern[] {
  return current.map((pattern) => {
    const fieldInfo = PATTERN_TREND_FIELDS[pattern.type];
    const prevPattern = previous.find((p) => p.type === pattern.type);
    if (!fieldInfo || !prevPattern) return pattern;

    const currentValue = pattern.data[fieldInfo.field] as number | undefined;
    const previousValue = prevPattern.data[fieldInfo.field] as
      | number
      | undefined;
    if (currentValue == null || previousValue == null) return pattern;

    const delta = currentValue - previousValue;
    const trend: "improving" | "stable" | "worse" =
      delta < -fieldInfo.epsilon
        ? "improving"
        : delta > fieldInfo.epsilon
          ? "worse"
          : "stable";

    return {
      ...pattern,
      data: {
        ...pattern.data,
        previousValue,
        delta: Math.round(delta * 10) / 10,
        trend,
      },
    };
  });
}

const MODEL = process.env.LLM_MODEL ?? "gpt-4o-mini";
const ATHLETE_ID = process.env.INTERVALS_ATHLETE_ID!;
const BLOCK_DAYS = 28;
const WEEK_DAYS = 7;

type WeekType = "base" | "build" | "peak" | "recovery";

const DEFAULT_WEEK_TYPES: [WeekType, WeekType, WeekType, WeekType] = [
  "base",
  "build",
  "peak",
  "recovery",
];

interface WeekBreakdown {
  weekNumber: 1 | 2 | 3 | 4;
  weekType: WeekType | string;
  startDate: string;
  endDate: string;
  totalTss: number;
  totalHours: number;
  avgTqs: number | null;
  activityCount: number;
}

interface SportBreakdown {
  count: number;
  durationHours: number;
}

function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Round to 1 decimal place. */
function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Mean of a numeric array, or null if empty. */
function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function detectTqsTrend(
  weeklyAvgTqs: (number | null)[],
): "improving" | "stable" | "declining" | null {
  const firstHalf = weeklyAvgTqs
    .slice(0, 2)
    .filter((v): v is number => v != null);
  const secondHalf = weeklyAvgTqs
    .slice(2, 4)
    .filter((v): v is number => v != null);
  if (!firstHalf.length || !secondHalf.length) return null;

  const firstAvg = mean(firstHalf)!;
  const secondAvg = mean(secondHalf)!;
  if (secondAvg > firstAvg + 5) return "improving";
  if (secondAvg < firstAvg - 5) return "declining";
  return "stable";
}

async function buildNarrativeSummary(
  profile: AthleteProfile,
  blockStart: string,
  blockEnd: string,
  totals: {
    totalActivities: number;
    totalDurationHours: number;
    totalDistanceKm: number;
    avgTss: number | null;
    bySport: Record<string, SportBreakdown>;
  },
  weeklyBreakdown: WeekBreakdown[],
  avgTqs: number | null,
  tqsTrend: string | null,
  recoveryPatterns: RecoveryPattern[],
): Promise<string> {
  const weeksText = weeklyBreakdown
    .map(
      (w) =>
        `  Week ${w.weekNumber} (${w.weekType}, ${w.startDate}–${w.endDate}): ${w.activityCount} activities, ${round1(w.totalHours)}h, TSS ${Math.round(w.totalTss)}, avg TQS ${w.avgTqs ?? "n/a"}`,
    )
    .join("\n");

  const sportText = Object.entries(totals.bySport)
    .map(([sport, s]) => `${sport}: ${s.count}x (${round1(s.durationHours)}h)`)
    .join(", ");

  const userPrompt = `Athlete: ${profile.name}
Goals: ${profile.goals || "none specified"}
Training philosophy: ${profile.trainingPhilosophy || "none specified"}

Completed training block: ${blockStart} to ${blockEnd}

TOTALS:
  Activities: ${totals.totalActivities}
  Duration: ${round1(totals.totalDurationHours)}h
  Distance: ${round1(totals.totalDistanceKm)}km
  Avg TSS/activity: ${totals.avgTss ?? "n/a"}
  By sport: ${sportText || "none"}
  Avg Training Quality Score (TQS): ${avgTqs ?? "n/a"}/100
  TQS trend across the block: ${tqsTrend ?? "insufficient data"}

WEEK-BY-WEEK:
${weeksText}
${
  recoveryPatterns.length
    ? `\nRECOVERY-ADAPTATION PATTERNS (detected over the trailing ${RECOVERY_PATTERN_WINDOW_DAYS} days, not just this block):\n${recoveryPatterns
        .map((p) => {
          const trend = p.data.trend as string | undefined;
          const trendText =
            trend && trend !== "stable"
              ? ` [${trend} vs previous block: was ${p.data.previousValue}, now ${p.data[PATTERN_TREND_FIELDS[p.type]?.field ?? ""]}]`
              : trend === "stable"
                ? ` [stable vs previous block]`
                : "";
          return `  - ${p.description} (confidence: ${Math.round(p.confidence * 100)}%)${trendText}`;
        })
        .join("\n")}\n`
    : ""
}
Write a short narrative summary (4-6 sentences, plain text, no markdown) of how this training block went: notable trends in load and quality, whether the week-to-week ramp matched the intended week types (base/build/peak/recovery), adherence to the athlete's plan/goals, and — if recovery-adaptation patterns are listed above — what they suggest about how the athlete is currently adapting to training stress (explicitly call out any block-over-block trend shown in brackets). Be factual and specific to the numbers above — do not invent data.`;

  return chat(
    [
      {
        role: "system",
        content:
          "You are an endurance coach writing a permanent record of a completed 4-week training block for the athlete's long-term history. Be concise, factual, and grounded strictly in the provided data.",
      },
      { role: "user", content: userPrompt },
    ],
    { model: MODEL, temperature: 0.4 },
  );
}

/**
 * Runs the block-summary job for `athleteId` as of `today`. No-ops (logs and
 * returns) unless `today` is exactly the end date of the athlete's current
 * 4-week block, or a summary for that block already exists (unless `force`).
 */
export async function runBlockSummary(
  athleteId: string = ATHLETE_ID,
  today: string = new Date().toISOString().slice(0, 10),
  force = false,
): Promise<void> {
  console.log(`[blockSummary] Checking cycle boundary for ${athleteId} on ${today}`);

  const profile = await loadProfile(athleteId);
  if (!profile.cycleStartDate) {
    console.log(
      "[blockSummary] Athlete profile missing cycle_start_date, skipping",
    );
    return;
  }

  if (today < profile.cycleStartDate) {
    console.log(
      `[blockSummary] Today (${today}) is before cycle_start_date (${profile.cycleStartDate}), skipping`,
    );
    return;
  }

  const { blockStart, blockEnd, blockNumber } = computeCurrentBlockBounds(
    profile.cycleStartDate,
    today,
  );

  if (today !== blockEnd) {
    console.log(
      `[blockSummary] Today (${today}) is not the current block's end date (${blockEnd}) — no-op`,
    );
    return;
  }

  const { data: existing } = await db
    .from("block_summaries")
    .select("id")
    .eq("athlete_id", athleteId)
    .eq("cycle_start_date", blockStart)
    .maybeSingle();

  if (existing && !force) {
    console.log(
      `[blockSummary] Summary for block ${blockStart}–${blockEnd} already exists, skipping`,
    );
    return;
  }

  console.log(`[blockSummary] Block boundary hit: ${blockStart} → ${blockEnd}`);

  // Activities within the block. loadActivities computes `since = asOf - daysBack`,
  // so daysBack = BLOCK_DAYS - 1 anchored at blockEnd yields exactly blockStart.
  const [
    allActivities,
    { data: tqRows },
    recoveryWellness,
    recoveryActivities,
    { data: previousBlockRow },
  ] = await Promise.all([
    loadActivities(athleteId, BLOCK_DAYS - 1, blockEnd),
    db
      .from("daily_analyses")
      .select("analysis_date, training_quality")
      .eq("athlete_id", athleteId)
      .gte("analysis_date", blockStart)
      .lte("analysis_date", blockEnd)
      .order("analysis_date", { ascending: true }),
    loadWellness(athleteId, RECOVERY_PATTERN_WINDOW_DAYS, blockEnd),
    loadActivities(athleteId, RECOVERY_PATTERN_WINDOW_DAYS, blockEnd),
    db
      .from("block_summaries")
      .select("recovery_patterns")
      .eq("athlete_id", athleteId)
      .lt("cycle_start_date", blockStart)
      .order("cycle_start_date", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const previousRecoveryPatterns =
    (previousBlockRow?.recovery_patterns as RecoveryPattern[] | null) ?? [];

  const recoveryPatterns: RecoveryPattern[] = withBlockOverBlockTrend(
    analyzeAllRecoveryPatterns(recoveryWellness, recoveryActivities),
    previousRecoveryPatterns,
  );
  console.log(
    `[blockSummary] Recovery patterns detected: ${recoveryPatterns.length ? recoveryPatterns.map((p) => p.type).join(", ") : "none"}`,
  );

  const blockActivities: Activity[] = allActivities.filter(
    (a) => a.activityDate >= blockStart && a.activityDate <= blockEnd,
  );

  const tqByDate = new Map<string, number>();
  for (const row of (tqRows ?? []) as Record<string, unknown>[]) {
    const tq = row.training_quality as { score?: number } | null;
    if (tq?.score != null) {
      tqByDate.set(row.analysis_date as string, tq.score);
    }
  }

  // ── Block totals ──────────────────────────────────────────────────────────
  const bySport: Record<string, SportBreakdown> = {};
  let totalDurationHours = 0;
  let totalDistanceKm = 0;
  let tssSum = 0;
  let tssCount = 0;

  for (const a of blockActivities) {
    const sport = a.sport ?? "unknown";
    const hours = (a.durationSecs ?? 0) / 3600;
    bySport[sport] ??= { count: 0, durationHours: 0 };
    bySport[sport].count += 1;
    bySport[sport].durationHours += hours;
    totalDurationHours += hours;
    totalDistanceKm += (a.distanceM ?? 0) / 1000;
    if (a.tss != null) {
      tssSum += a.tss;
      tssCount += 1;
    }
  }
  for (const sport of Object.keys(bySport)) {
    bySport[sport].durationHours = round1(bySport[sport].durationHours);
  }

  const totals = {
    totalActivities: blockActivities.length,
    totalDurationHours: round1(totalDurationHours),
    totalDistanceKm: round1(totalDistanceKm),
    avgTss: tssCount ? Math.round(tssSum / tssCount) : null,
    bySport,
  };

  // ── Week-by-week breakdown ────────────────────────────────────────────────
  const weekTypes = DEFAULT_WEEK_TYPES;
  const weeklyBreakdown: WeekBreakdown[] = [];
  for (let w = 0; w < 4; w++) {
    const weekNumber = (w + 1) as 1 | 2 | 3 | 4;
    const weekStart = addDays(blockStart, w * WEEK_DAYS);
    const weekEnd = addDays(weekStart, WEEK_DAYS - 1);

    const weekActivities = blockActivities.filter(
      (a) => a.activityDate >= weekStart && a.activityDate <= weekEnd,
    );
    const weekTss = weekActivities.reduce((s, a) => s + (a.tss ?? 0), 0);
    const weekHours = weekActivities.reduce(
      (s, a) => s + (a.durationSecs ?? 0) / 3600,
      0,
    );

    const weekTqScores: number[] = [];
    for (const [date, score] of tqByDate) {
      if (date >= weekStart && date <= weekEnd) weekTqScores.push(score);
    }

    weeklyBreakdown.push({
      weekNumber,
      weekType: weekTypes[w],
      startDate: weekStart,
      endDate: weekEnd,
      totalTss: Math.round(weekTss),
      totalHours: round1(weekHours),
      avgTqs: weekTqScores.length ? Math.round(mean(weekTqScores)!) : null,
      activityCount: weekActivities.length,
    });
  }

  const allTqScores = [...tqByDate.values()];
  const avgTqs = allTqScores.length ? Math.round(mean(allTqScores)!) : null;
  const tqsTrend = detectTqsTrend(weeklyBreakdown.map((w) => w.avgTqs));

  console.log(
    `[blockSummary] Totals: ${totals.totalActivities} activities, ${totals.totalDurationHours}h, avg TSS ${totals.avgTss ?? "n/a"}, avg TQS ${avgTqs ?? "n/a"} (${tqsTrend ?? "n/a"})`,
  );

  // ── Goal milestones ──────────────────────────────────────────────────────────
  // blockSummary.ts is the sole writer of goal_milestones.checkpoints
  // (daily.ts owns .status) — partial .update() calls only, so the two
  // writers never clobber each other's column on a block-boundary day.
  try {
    const { data: milestoneRows } = await db
      .from("goal_milestones")
      .select("id, metric_key, checkpoints")
      .eq("athlete_id", athleteId)
      .eq("status", "active");

    const milestones = ((milestoneRows ?? []) as Record<string, unknown>[]).map(
      (row) => ({
        id: row.id as string,
        metricKey: row.metric_key as MetricKey,
        checkpoints: (row.checkpoints as Checkpoint[]) ?? [],
      }),
    );

    if (milestones.length) {
      const { data: blockPrescriptions } = await db
        .from("prescribed_workouts")
        .select("workout_date, sport, duration_min, intensity")
        .eq("athlete_id", athleteId)
        .gte("workout_date", blockStart)
        .lte("workout_date", blockEnd);

      const { data: blockEndAnalysis } = await db
        .from("daily_analyses")
        .select("agent_output, hrv_trend")
        .eq("athlete_id", athleteId)
        .eq("analysis_date", blockEnd)
        .maybeSingle();

      const recoveryFlags =
        (blockEndAnalysis?.agent_output as { flags?: string[] } | null)
          ?.flags ?? [];
      const blockEndHrvTrend =
        (blockEndAnalysis?.hrv_trend as ComputedMetrics["hrvTrend"] | null) ??
        "insufficient_data";

      const blockComplianceReports = calculateBlockCompliance(
        blockStart,
        (blockPrescriptions ?? []) as {
          workout_date: string;
          sport: string | null;
          duration_min: number | null;
          intensity: string | null;
        }[],
        blockActivities,
      );

      // isRecoveryWeek is hardcoded false — this job runs exactly on the
      // block's last day, which is *always* the recovery week by construction,
      // so that flag would be meaningless here. blockComplianceReports
      // (which already bakes a lower TSS target into the recovery week)
      // captures that dimension instead. Computed once, outside the
      // per-milestone loop, since its inputs don't vary by metric.
      const gate = evaluateLoadGate({
        blockComplianceSoFar: blockComplianceReports,
        hrvTrend: blockEndHrvTrend,
        recoveryFlags,
        isRecoveryWeek: false,
      });
      console.log(
        `[blockSummary] Goal load gate: ${gate.passed ? "passed" : "failed"}${gate.reasons.length ? ` (${gate.reasons.join(", ")})` : ""}`,
      );

      for (const milestone of milestones) {
        const def = getMetricDefinition(milestone.metricKey);
        // Never a plain resolveCurrentValue(..., blockEnd) call — that's
        // exactly the recovery-week-overlap trap runningVolumeKm's
        // resolveBlockValue override exists to avoid.
        const actualValue =
          def.resolveBlockValue?.(profile, allActivities, blockStart, blockEnd) ??
          def.resolveCurrentValue(profile, allActivities, blockEnd);
        if (actualValue == null) continue;

        const checkpoint = milestone.checkpoints.find(
          (c) => c.blockNumber === blockNumber,
        );
        if (!checkpoint) continue;

        const expectedValue = checkpoint.expectedValue;
        const relativeDiff =
          expectedValue !== 0
            ? Math.abs(actualValue - expectedValue) / Math.abs(expectedValue)
            : 0;
        // Never a raw numeric comparison — routed through isBetter, or a
        // pace milestone would evaluate backwards.
        const rawSignal: "increase" | "hold" | "consolidate" =
          relativeDiff <= def.toleranceFraction
            ? "hold"
            : isBetter(actualValue, expectedValue, def.direction)
              ? "increase"
              : "consolidate";

        // Gate failure hard-caps any increase to hold — never blended
        // against how far behind the athlete is.
        const finalSignal = gate.passed
          ? capIncreaseStreak(rawSignal, milestone.checkpoints)
          : rawSignal === "increase"
            ? "hold"
            : rawSignal;

        const checkedAt = new Date().toISOString();
        // Read-modify-write: Supabase's .update() replaces the whole JSONB
        // column, so only the matching entry is replaced — every other
        // entry (all future expectedValues) is left untouched. Never call
        // computeCheckpoints(...) again here, which would regenerate and
        // clobber future targets.
        const newCheckpoints = milestone.checkpoints.map((c) =>
          c.blockNumber === blockNumber
            ? { ...c, actualValue, checkedAt, signal: finalSignal }
            : c,
        );

        const { error: checkpointError } = await db
          .from("goal_milestones")
          .update({ checkpoints: newCheckpoints, updated_at: checkedAt })
          .eq("id", milestone.id);
        if (checkpointError) {
          console.warn(
            `[blockSummary] Failed to write checkpoint for milestone ${milestone.id}:`,
            checkpointError.message,
          );
        } else {
          console.log(
            `[blockSummary] Milestone ${milestone.id} (${milestone.metricKey}): actual ${actualValue}, expected ${expectedValue}, signal ${finalSignal}`,
          );
        }
      }
    }
  } catch (err) {
    console.warn("[blockSummary] Goal milestone checkpoint update failed (non-fatal):", err);
  }

  // ── Narrative (single LLM call) ───────────────────────────────────────────
  let narrativeSummary: string | null = null;
  try {
    narrativeSummary = await buildNarrativeSummary(
      profile,
      blockStart,
      blockEnd,
      totals,
      weeklyBreakdown,
      avgTqs,
      tqsTrend,
      recoveryPatterns,
    );
  } catch (err) {
    console.warn("[blockSummary] Narrative generation failed (non-fatal):", err);
  }

  // ── Persist ────────────────────────────────────────────────────────────────
  const row = {
    athlete_id: athleteId,
    cycle_start_date: blockStart,
    cycle_end_date: blockEnd,
    total_activities: totals.totalActivities,
    total_duration_hours: totals.totalDurationHours,
    total_distance_km: totals.totalDistanceKm,
    sport_breakdown: totals.bySport,
    avg_tss: totals.avgTss,
    avg_tqs: avgTqs,
    tqs_trend: tqsTrend,
    weekly_breakdown: weeklyBreakdown,
    recovery_patterns: recoveryPatterns,
    narrative_summary: narrativeSummary,
    model_used: MODEL,
  };

  const { error } = await db
    .from("block_summaries")
    .upsert(row, { onConflict: "athlete_id,cycle_start_date" });

  if (error) throw new Error(`block_summaries upsert failed: ${error.message}`);

  console.log(`[blockSummary] Stored summary for block ${blockStart}–${blockEnd}`);
}

// Only run if this file is executed directly (not imported)
if (import.meta.url === `file://${process.argv[1]}`) {
  const force = process.argv.includes("--force");
  runBlockSummary(undefined, undefined, force).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
