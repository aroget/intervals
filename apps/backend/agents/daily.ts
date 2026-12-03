/**
 * Daily orchestrator — runs Recovery Agent then Coach Agent to produce
 * today's readiness analysis + prescribed workout.
 *
 * Called by: `pnpm analyze` (standalone), or via `runFullDailyCycle`
 * (agents/dailyCycle.ts) — the canonical "sync then analyze" entry point
 * used by `pnpm daily-cycle`/`morningsync`, `POST /sync`, and the
 * daily-cycle GitHub Actions cron.
 * Calls: runRecoveryAgent (recovery/agent.ts) → runCoachAgent (coach/agent.ts).
 * Reads: athlete_profiles, wellness_logs, activities, daily_analyses,
 *        prescribed_workouts, goal_milestones (status="active").
 * Writes: daily_analyses (insert only — never updates an existing row),
 *         prescribed_workouts (sole writer of everything except the
 *         compliance-flag columns), goal_milestones.status (sole writer —
 *         blockSummary.ts owns .checkpoints, see its header), agent_memories.
 */
import { todayFor } from "../utils/dates.js";
import { buildAthleteContext } from "./planning/athleteContext.js";
import "dotenv/config";
import { db } from "../db/client.js";
import {
  loadProfile,
  loadWellness,
  loadActivities,
  loadPrescribedWorkouts,
  loadDailyAnalyses,
  loadDailyAnalysis,
  loadGoalMilestones,
} from "../db/loaders.js";
import { buildComputedMetrics } from "../data/processors/readiness.js";
import {
  buildComplianceReport,
  deriveExecutionTag,
} from "../data/processors/workoutCompliance.js";
import {
  analyzeAllRecoveryPatterns,
  type RecoveryPattern,
} from "../data/processors/recoveryPatterns.js";
import { getRecentKeySessions } from "../data/processors/executionHistory.js";
import { fromActivityRow } from "../data/intervals/mapper.js";
import { calculateBlockCompliance } from "../data/processors/weeklyCompliance.js";
import {
  calculateTrainingQuality,
  type TrainingQualityResult,
} from "../data/processors/trainingQuality.js";
import { runRecoveryAgent } from "./recovery/agent.js";
import { fallbackRecovery } from "./recovery/fallback.js";
import { hasLimits } from "./prescriptions/fallback.js";
import { runPhysioRedFlags } from "./safety/redFlagRunner.js";
import { maxTier } from "./safety/redFlags.js";
import { loadWeekSoFar } from "./weekContext.js";
import { runCoachAgent } from "./coach/agent.js";
import { embed } from "./llm/adapter.js";
import {
  evaluateGoalHealth,
  type MilestoneProgress,
} from "../data/processors/goalHealth.js";
import { evaluateLoadGate } from "../data/processors/loadGate.js";
import { computeCurrentBlockBounds } from "../data/processors/cycleTracker.js";
import { planDailyWrite, isLocked } from "./prescriptions/decide.js";
import { savePrescription } from "./prescriptions/save.js";
import { buildTrace } from "./prescriptions/trace.js";
import { prescriptionDeps, reconcileDeps } from "./prescriptions/prescriptionDeps.js";
import { reconcileCommitted } from "./prescriptions/reconcile.js";
import type { AthleteProfile } from "../types.js";
import type { RecoveryOutput } from "./recovery/schema.js";
import type { ComplianceReport } from "../data/processors/workoutCompliance.js";

const MODEL = process.env.LLM_MODEL ?? "gpt-4o-mini";
const ATHLETE_ID = process.env.INTERVALS_ATHLETE_ID!;

async function storeMemory(
  athleteId: string,
  type: string,
  content: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  const embedding = await embed(content);
  await db.from("agent_memories").insert({
    athlete_id: athleteId,
    memory_type: type,
    content,
    embedding,
    metadata,
  });
}

export async function loadAthleteProfile(
  athleteId: string,
): Promise<AthleteProfile> {
  return loadProfile(athleteId);
}

export async function runDailyAnalysis(
  athleteId: string = ATHLETE_ID,
  today?: string,
  upcomingWorkouts?: {
    date: string;
    sport: string;
    durationMin: number;
    intensity: string;
    periodizationPhase?: string;
  }[],
  cachedProfile?: AthleteProfile,
  force = false,
  now: Date = new Date(),
): Promise<void> {
  // Resolve the athlete-local date from the profile timezone (UTC would flip "today" at the wrong hour).
  const profile = cachedProfile ?? (await loadProfile(athleteId));
  today ??= todayFor(profile.timezone ?? "UTC", now);
  console.log(`[daily] Running analysis for ${athleteId} on ${today}`);

  // Idempotency check — check both tables independently
  const [loadedAnalysis, { data: existingWorkout }] = await Promise.all([
    loadDailyAnalysis(athleteId, today),
    db
      .from("prescribed_workouts")
      .select("*")
      .eq("athlete_id", athleteId)
      .eq("workout_date", today)
      .single(),
  ]);

  let existingAnalysis = loadedAnalysis;

  if (!force && existingAnalysis) {
    console.log(
      "[daily] Analysis and workout already exist for today, skipping",
    );
    return;
  }

  if (force) {
    console.log(
      "[daily] Force flag set — deleting today's analysis for a fresh run",
    );
    // Never delete prescription rows: a locked (pushed/confirmed) workout must survive a force run.
    if (existingAnalysis) {
      await db.from("daily_analyses").delete().eq("id", existingAnalysis.id);
      // Forget the deleted row so the recovery analysis is regenerated and stored again, not reused and lost.
      existingAnalysis = null;
    }
  }

  const [logs, activities] = await Promise.all([
    loadWellness(athleteId, 90),
    loadActivities(athleteId, 90),
  ]);

  if (!profile.cycleStartDate) {
    throw new Error(
      "Athlete profile missing cycle_start_date. Set it before running analysis.",
    );
  }

  const metrics = buildComputedMetrics({
    logs,
    activities,
    cycleStartDate: profile.cycleStartDate,
    weeklyMaxHours: profile.weeklyMaxHours,
    today,
  });

  console.log(
    `[daily] Readiness: ${metrics.readinessScore}/100 | TSB: ${metrics.tsb} | Week ${metrics.cycleWeekNumber} (${metrics.cycleWeekType})`,
  );

  // ── Recovery-adaptation patterns (this athlete's measured HRV/recovery
  // history, same detectors blockSummary.ts uses monthly) ───────────────────
  const recoveryPatterns: RecoveryPattern[] = analyzeAllRecoveryPatterns(
    logs,
    activities,
  );
  if (recoveryPatterns.length) {
    console.log(
      `[daily] Recovery patterns: ${recoveryPatterns.map((p) => p.type).join(", ")}`,
    );
  }

  // ── Yesterday's activity (for recovery context) ───────────────────────────
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = yesterday.toISOString().slice(0, 10);

  const yesterdayActivityForRecovery =
    activities.find((a) => a.activityDate === yesterdayStr) ?? null;

  // ── Training Quality Score ────────────────────────────────────────────────
  let trainingQuality: TrainingQualityResult | null = null;
  try {
    // Fetch recent TQ scores for trend detection (last 14 days)
    const twoWeeksAgo = new Date(today + "T00:00:00Z");
    twoWeeksAgo.setUTCDate(twoWeeksAgo.getUTCDate() - 14);
    const twoWeeksAgoStr = twoWeeksAgo.toISOString().slice(0, 10);
    // Inclusive `to: today` is safe here — by this point in the function a
    // daily_analyses row for `today` never exists yet (either it never did,
    // or the force-flag branch above just deleted it).
    const recentTq = await loadDailyAnalyses(athleteId, {
      from: twoWeeksAgoStr,
      to: today,
      ascending: true,
    });

    const pastTqScores = recentTq
      .map((r) => (r.trainingQuality as { score?: number } | null)?.score)
      .filter((s): s is number => typeof s === "number");

    trainingQuality = calculateTrainingQuality(
      activities,
      logs,
      profile,
      today,
      pastTqScores,
    );
    console.log(
      `[daily] Training Quality: ${trainingQuality.score}/100 (${trainingQuality.label}, trend: ${trainingQuality.trend})`,
    );
    console.log(
      `  Fitness Base: ${trainingQuality.components.fitnessBase.score} | Overload: ${trainingQuality.components.progressiveOverload.score} | Consistency: ${trainingQuality.components.consistency.score} | Load Mgmt: ${trainingQuality.components.loadManagement.score}`,
    );
  } catch (err) {
    console.warn("[daily] Could not calculate training quality:", err);
  }

  metrics.trainingQuality = trainingQuality;

  // ── Physiological red flags (best-effort, never throws; runs before the recovery LLM) ────────────────────
  // Writes the red-flag notebook item (if any) so later constraint composition sees it; the tier is kept for the decision trace.
  const redFlag = await runPhysioRedFlags(athleteId, logs, today, profile.timezone ?? "UTC");

  // ── Recovery Agent (skip if analysis already exists) ──────────────────────
  let recovery: RecoveryOutput;
  let recoveryFailed = false;
  if (existingAnalysis) {
    console.log(
      "[daily] Reusing existing recovery analysis, running coach only",
    );
    recovery = existingAnalysis.agentOutput as RecoveryOutput;
  } else {
    try {
      recovery = await runRecoveryAgent(
        metrics,
        today,
        yesterdayActivityForRecovery
          ? {
              sport: yesterdayActivityForRecovery.sport,
              durationSecs: yesterdayActivityForRecovery.durationSecs ?? null,
              tss: yesterdayActivityForRecovery.tss ?? null,
              intensityFactor:
                yesterdayActivityForRecovery.intensityFactor ?? null,
              avgHr: yesterdayActivityForRecovery.avgHr ?? null,
            }
          : null,
        profile.coachingNotes,
        recoveryPatterns,
      );
    } catch (err) {
      console.warn("[daily] Recovery agent failed; planning with conservative readiness:", err instanceof Error ? err.name : "error");
      recovery = fallbackRecovery();
      recoveryFailed = true;
    }
    console.log(
      `[daily] Recovery: ${recovery.readiness} (confidence: ${recovery.confidence})`,
    );

    if (!recoveryFailed) {
      await db.from("daily_analyses").insert({
        athlete_id: athleteId,
        analysis_date: today,
        readiness_score: metrics.readinessScore,
        hrv_trend: metrics.hrvTrend,
        training_quality: trainingQuality ?? null,
        agent_output: recovery,
        model_used: MODEL,
      });
    }
  }

  // ── Yesterday's compliance ─────────────────────────────────────────────────
  // (yesterdayStr already computed above for recovery context)

  const [{ data: yesterdayPrescription }, yesterdayActivityRaw] =
    await Promise.all([
      db
        .from("prescribed_workouts")
        .select("sport,duration_min,intensity,workout_date")
        .eq("athlete_id", athleteId)
        .eq("workout_date", yesterdayStr)
        .single(),
      (async () => {
        const { data } = await db
          .from("activities")
          .select("*")
          .eq("athlete_id", athleteId)
          .eq("activity_date", yesterdayStr)
          .order("created_at", { ascending: false })
          .limit(1)
          .single();
        return data ?? null;
      })(),
    ]);

  // Transform activity using mapper
  const yesterdayActivity = yesterdayActivityRaw
    ? fromActivityRow(yesterdayActivityRaw)
    : null;

  let compliance: ComplianceReport | null = null;
  if (yesterdayPrescription) {
    compliance = buildComplianceReport(
      {
        date: yesterdayStr,
        sport: yesterdayPrescription.sport,
        durationMin: yesterdayPrescription.duration_min,
        intensity: yesterdayPrescription.intensity,
      },
      yesterdayActivity
        ? {
            date: yesterdayStr,
            sport: yesterdayActivity.sport,
            durationSecs: yesterdayActivity.durationSecs,
            tss: yesterdayActivity.tss,
            intensityFactor: yesterdayActivity.intensityFactor,
            avgHr: yesterdayActivity.avgHr,
            rpe: yesterdayActivity.rpe ?? null,
            athleteComments: yesterdayActivity.athleteComments ?? null,
          }
        : null,
    );
    console.log(
      `[daily] Yesterday compliance: ${compliance.complianceSummary}`,
    );
  }

  // ── Execution tag ──────────────────────────────────────────────────────────
  // Deterministic (no LLM) — feeds executionHistory.ts's "recent key session
  // history" the Coach Agent reads before prescribing similar sessions.
  // Only meaningful when there's an activity row to attach it to; a missed/
  // rest day with nothing logged has nothing to tag.
  if (yesterdayActivityRaw) {
    const executionTag =
      yesterdayPrescription && compliance
        ? deriveExecutionTag(
            {
              date: yesterdayStr,
              sport: yesterdayPrescription.sport,
              durationMin: yesterdayPrescription.duration_min,
              intensity: yesterdayPrescription.intensity,
            },
            compliance,
          )
        : "unplanned"; // logged an activity with no matching prescription at all

    const { error: tagError } = await db
      .from("activities")
      .update({ execution_tag: executionTag })
      .eq("id", (yesterdayActivityRaw as { id: string }).id);
    if (tagError) {
      console.warn("[daily] Failed to set execution_tag (non-fatal):", tagError.message);
    } else {
      console.log(`[daily] Execution tag for ${yesterdayStr}: ${executionTag}`);
    }
  }

  // ── Goal milestones ─────────────────────────────────────────────────────────
  // daily.ts is the sole writer of goal_milestones.status (blockSummary.ts
  // owns .checkpoints) — partial .update() calls only, so the two writers
  // never clobber each other's column on a block-boundary day.
  let milestoneProgress: MilestoneProgress[] | null = null;
  try {
    const milestones = await loadGoalMilestones(athleteId, {
      status: "active",
    });

    if (milestones.length) {
      // asOfDate: today — required, never defaulted. The reverted version's
      // exact bug was defaulting this to blockStartDate.
      const { progress, issues } = evaluateGoalHealth(
        profile,
        milestones,
        activities,
        today,
      );
      milestoneProgress = progress;

      for (const issue of issues) {
        if (issue.type === "achieved" || issue.type === "missed") {
          await db
            .from("goal_milestones")
            .update({ status: issue.type, updated_at: new Date().toISOString() })
            .eq("id", issue.milestoneId)
            .eq("status", "active");
          console.log(`[daily] Milestone ${issue.type}: ${issue.description}`);
        }
      }

      const { blockStart } = computeCurrentBlockBounds(
        profile.cycleStartDate,
        today,
      );
      const blockPrescriptions = await loadPrescribedWorkouts(athleteId, {
        from: blockStart,
        to: today,
      });

      const blockComplianceSoFar = calculateBlockCompliance(
        blockStart,
        blockPrescriptions,
        activities,
      ).filter((w) => w.weekNumber <= metrics.cycleWeekNumber);

      const gate = evaluateLoadGate({
        blockComplianceSoFar,
        hrvTrend: metrics.hrvTrend,
        recoveryFlags: recovery.flags,
        isRecoveryWeek: metrics.cycleWeekType === "recovery",
      });
      console.log(
        `[daily] Goal load gate: ${gate.passed ? "passed" : "failed"}${gate.reasons.length ? ` (${gate.reasons.join(", ")})` : ""}`,
      );
    }
  } catch (err) {
    console.warn("[daily] Goal milestone evaluation failed (non-fatal):", err);
  }

  // ── Coach Agent ────────────────────────────────────────────────────────────
  // FAIL CLOSED: if the notebook cannot be read we must neither replace a pushed workout nor prescribe without the athlete's
  // limits. Keep whatever prescription exists and skip generation, the write and semantic memory; the next run retries.
  let ctx: Awaited<ReturnType<typeof buildAthleteContext>>;
  try {
    ctx = await buildAthleteContext(athleteId, today, recovery.readiness, metrics.todayMaxHours * 60);
  } catch (err) {
    console.warn("[daily] Athlete context unavailable; keeping the existing prescription:", err instanceof Error ? err.name : "error");
    console.log("[daily] Complete");
    return;
  }
  const constraints = ctx.constraints;
  let fallbackUsed = false;
  const isToday = today === todayFor(profile.timezone ?? "UTC", now);
  const rxDeps = prescriptionDeps();
  const current = await rxDeps.loadRow(athleteId, today); // fresh read; not the pre-LLM snapshot
  const plan = planDailyWrite(current, constraints, { force, isToday });

  const traceBase = {
    at: now.toISOString(),
    source: force ? "force" : "daily",
    intent: plan.intent,
    committed: !!current?.committedAt,
    confirmed: !!current?.athleteConfirmedAt,
    readiness: recovery.readiness,
    limits: ctx.limits,
    progress: ctx.progressTrace,
    applied: ctx.applied,
    plannedSession: !!ctx.plannedRequest,
    adaptedReason: plan.reason,
    redFlag: redFlag.acknowledged ? ctx.redFlag : maxTier(redFlag.tier, ctx.redFlag),
    model: MODEL,
  };

  if (!plan.generate) {
    await rxDeps
      .recordTrace?.(athleteId, today, buildTrace({ ...traceBase, outcome: "kept", fallbackUsed: false }))
      .catch(() => undefined);
    console.log(
      `[daily] Keeping existing prescription for ${today} (locked or future date)`,
    );
    console.log("[daily] Complete");
    return;
  }

  // If an unlocked prescription already exists for today, surface it so the
  // coach agent can preserve it instead of silently regenerating it.
  // A locked row is never shown as "the plan to keep": it is either replaced
  // for safety or explicitly regenerated by the athlete.
  const existingPlan =
    existingWorkout &&
    !isLocked(current) &&
    existingWorkout.sport &&
    existingWorkout.rationale
      ? {
          sport: existingWorkout.sport as string,
          durationMin: existingWorkout.duration_min as number,
          intensity: existingWorkout.intensity as string,
          rationale: existingWorkout.rationale as string,
          structure: (existingWorkout.structure as string | null) ?? null,
        }
      : null;

  const recentActivities = activities.slice(-14);
  const recentKeySessions = await getRecentKeySessions(athleteId);
  const workout = await runCoachAgent({
    profile,
    metrics,
    recovery,
    recentActivities,
    today,
    upcomingWorkouts:
      upcomingWorkouts ??
      (await loadWeekSoFar(athleteId, profile.cycleStartDate!, today)),
    compliance,
    existingPlan,
    milestoneProgress,
    recoveryPatterns,
    recentKeySessions,
    conversationContext: ctx.contextText || null,
    userRequest: ctx.plannedRequest ?? undefined,
    constraints,
    onFallback: () => {
      fallbackUsed = true;
    },
    fallbackOnAnyError: recoveryFailed || plan.intent === "safety" || hasLimits(constraints),
  });
  console.log(
    `[daily] Workout: ${workout.durationMin}min ${workout.sport} (${workout.intensity})`,
  );

  const saved = await savePrescription(
    rxDeps,
    athleteId,
    today,
    {
      sport: workout.sport,
      durationMin: workout.durationMin,
      intensity: workout.intensity,
      sessionType: workout.sessionType ?? null,
      energySystem: workout.energySystem ?? null,
      structure: workout.workoutStructure,
      rationale: workout.rationale,
      agentOutput: workout,
      modelUsed: MODEL,
      decisionTrace: buildTrace({ ...traceBase, outcome: current ? "updated" : "inserted", fallbackUsed }),
    },
    {
      intent: plan.intent,
      source: force ? "force" : "daily",
      adaptedReason: plan.reason,
    },
  );
  console.log(
    `[daily] Prescription ${saved.result}${plan.intent === "safety" ? ` (safety: ${plan.reason})` : ""}`,
  );
  if (saved.syncPending) {
    const r = await reconcileCommitted(reconcileDeps(), athleteId, {
      date: today,
    }).catch(() => null);
    if (!r || r.failed)
      console.warn(
        "[daily] Intervals still shows the previous session; it will be retried by the next cron run",
      );
  }

  // ── Store in semantic memory ───────────────────────────────────────────────
  // Skip when the recovery text is a stand-in (recoveryFailed).
  if (!recoveryFailed) {
    const memorySummary = `${today}: ${recovery.summary} Workout prescribed: ${workout.durationMin}min ${workout.sport} (${workout.intensity}). ${workout.rationale}`;
    try {
      await storeMemory(athleteId, "analysis", memorySummary, {
        date: today,
        readiness: recovery.readiness,
      });
    } catch (err) {
      console.warn(
        "[daily] Semantic memory storage failed (non-fatal):",
        (err as Error).message,
      );
    }
  }

  console.log("[daily] Complete");
}

// Only run if this file is executed directly (not imported)
if (import.meta.url === `file://${process.argv[1]}`) {
  const force = process.argv.includes("--force");
  runDailyAnalysis(undefined, undefined, undefined, undefined, force).catch(
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}

/**
 * Regenerates the prescribed workouts for the next `days` days starting from
 * `fromDate`, running the Coach Agent sequentially so each day's plan is aware
 * of the ones already prescribed before it.
 *
 * @param athleteId - the athlete to replan for
 * @param fromDate  - first date to replan (YYYY-MM-DD), defaults to today
 * @param notes     - optional context injected into every coach prompt
 *                    (e.g. "challenging mountain terrain all week")
 * @param days      - how many days to replan (default 7)
 */
export async function replanWeekWorkouts(
  athleteId: string,
  fromDate?: string,
  notes?: string,
  days = 7,
): Promise<
  { date: string; sport: string; durationMin: number; intensity: string }[]
> {
  const [profile, logs, activities, recentAnalyses] = await Promise.all([
    loadProfile(athleteId),
    loadWellness(athleteId, 60),
    loadActivities(athleteId, 90),
    loadDailyAnalyses(athleteId, { limit: 1 }),
  ]);
  const startDate = fromDate ?? todayFor(profile.timezone ?? "UTC", new Date());
  const dates: string[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(startDate);
    d.setDate(d.getDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }
  const latestAnalysis = recentAnalyses[0] ?? null;

  if (!profile.cycleStartDate) {
    throw new Error("Athlete profile missing cycle_start_date");
  }

  const recoveryContext: RecoveryOutput = latestAnalysis?.agentOutput
    ? (latestAnalysis.agentOutput as RecoveryOutput)
    : {
        readiness: "moderate",
        summary: "Week replanned on athlete request.",
        recommendation: notes ?? "Follow the plan.",
        flags: [],
        confidence: 0.5,
        yesterdayImpact: "No recent recovery data available.",
        trainingImplication: notes ?? "Follow the plan.",
      };

  // Nothing is deleted: locked (pushed/confirmed) days are skipped by the single write path.
  const rxDeps = prescriptionDeps();
  // Today's readiness only constrains the analysis date; other days get "moderate" plus their own notebook effects.
  const analysisDate = latestAnalysis?.analysisDate ?? null;
  let skipped = 0;

  // Fetched once and reused every iteration — it's about the athlete's
  // past sessions, unaffected by what this loop is about to plan.
  const recentKeySessions = await getRecentKeySessions(athleteId);

  const planned: {
    date: string;
    sport: string;
    durationMin: number;
    intensity: string;
  }[] = [];
  // What the coach sees as "the week so far": planned days plus locked days that were kept.
  const context: typeof planned = [];

  for (const date of dates) {
    // A pushed or chat-confirmed day is never changed by a replan: skip it before spending an LLM call.
    const current = await rxDeps.loadRow(athleteId, date);
    if (isLocked(current)) {
      console.log(`[replan] ${date} is locked (pushed or confirmed) — kept as is`);
      await rxDeps
        .recordTrace?.(
          athleteId,
          date,
          buildTrace({
            at: new Date().toISOString(), source: "replan", intent: "system", outcome: "kept",
            committed: !!current?.committedAt, confirmed: !!current?.athleteConfirmedAt,
            readiness: date === analysisDate ? recoveryContext.readiness : null,
            limits: [], applied: [], plannedSession: false, fallbackUsed: false, adaptedReason: null, redFlag: "none", model: MODEL,
          }),
        )
        .catch(() => undefined);
      // The kept session still counts for the spacing of the days that follow.
      if (current?.sport && current.intensity && current.durationMin !== null) {
        context.push({ date, sport: current.sport, durationMin: current.durationMin, intensity: current.intensity });
      }
      continue;
    }
    const metrics = buildComputedMetrics({
      logs,
      activities,
      cycleStartDate: profile.cycleStartDate,
      weeklyMaxHours: profile.weeklyMaxHours,
      today: date,
    });

    let fallbackUsed = false;
    // FAIL CLOSED: without the notebook we cannot honour the athlete's limits, so skip this date (its existing plan stays).
    let ctx: Awaited<ReturnType<typeof buildAthleteContext>>;
    try {
      ctx = await buildAthleteContext(
        athleteId,
        date,
        date === analysisDate ? recoveryContext.readiness : "moderate",
        metrics.todayMaxHours * 60,
      );
    } catch (err) {
      console.warn(`[replan] ${date} skipped, athlete context unavailable:`, err instanceof Error ? err.name : "error");
      continue;
    }

    const workout = await runCoachAgent({
      profile,
      metrics,
      recovery: recoveryContext,
      recentActivities: activities.slice(-14),
      today: date,
      // An explicit request wins over a session the athlete planned in the notebook.
      userRequest: notes ? { notes } : (ctx.plannedRequest ?? undefined),
      upcomingWorkouts: context.map((p) => ({
        date: p.date,
        sport: p.sport,
        durationMin: p.durationMin,
        intensity: p.intensity,
      })),
      recentKeySessions,
      conversationContext: ctx.contextText || null,
      constraints: ctx.constraints,
      onFallback: () => {
        fallbackUsed = true;
      },
    });

    const saved = await savePrescription(
      rxDeps,
      athleteId,
      date,
      {
        sport: workout.sport,
        durationMin: workout.durationMin,
        intensity: workout.intensity,
        sessionType: workout.sessionType ?? null,
        energySystem: workout.energySystem ?? null,
        structure: workout.workoutStructure,
        rationale: workout.rationale,
        agentOutput: workout,
        modelUsed: MODEL,
        decisionTrace: buildTrace({
          at: new Date().toISOString(), source: "replan", intent: "system", outcome: current ? "updated" : "inserted",
          committed: false, confirmed: false,
          readiness: date === analysisDate ? recoveryContext.readiness : "moderate",
          limits: ctx.limits, applied: ctx.applied, plannedSession: !!ctx.plannedRequest && !notes, fallbackUsed,
          adaptedReason: null, redFlag: ctx.redFlag, model: MODEL, progress: ctx.progressTrace,
        }),
      },
      { intent: "system", source: "replan" },
    );
    if (saved.result === "skipped") {
      skipped++;
      continue;
    }

    console.log(
      `[replan] ${date}: ${workout.durationMin}min ${workout.sport} (${workout.intensity})`,
    );

    const day = {
      date,
      sport: workout.sport,
      durationMin: workout.durationMin,
      intensity: workout.intensity,
    };
    planned.push(day);
    context.push(day);
  }

  if (skipped) console.log(`[replan] Kept ${skipped} locked day(s) unchanged`);
  return planned;
}
