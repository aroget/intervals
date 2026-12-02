import { Hono } from "hono";
import { buildAthleteContext } from "../../agents/planning/athleteContext.js";
import {
  loadProfile,
  loadAthleteToday,
  loadWellness,
  loadActivities,
  loadDailyAnalysis,
  loadPrescribedWorkouts,
} from "../../db/loaders.js";
import { buildComputedMetrics } from "../../data/processors/readiness.js";
import { getRecentKeySessions } from "../../data/processors/executionHistory.js";
import { runRecoveryAgent } from "../../agents/recovery/agent.js";
import { runCoachAgent } from "../../agents/coach/agent.js";
import { intervalsCommitDeps } from "../../data/intervals/commitDeps.js";
import { commitPrescription } from "../../data/intervals/commit.js";
import { savePrescription } from "../../agents/prescriptions/save.js";
import { prescriptionDeps } from "../../agents/prescriptions/prescriptionDeps.js";
import { isIsoDate, todayFor } from "../../utils/dates.js";
import type { CoachOutput } from "../../agents/coach/schema.js";

const workout = new Hono();

// ── Routes ────────────────────────────────────────────────────────────────────

/**
 * POST /workout/:athleteId/generate
 * Body: { sport: string, durationMin: number, notes?: string }
 * Returns: CoachOutput (structured workout)
 */
workout.post("/:athleteId/generate", async (c) => {
  const athleteId = c.req.param("athleteId");
  const body = await c.req.json<{
    sport: string;
    durationMin: number;
    notes?: string;
  }>();

  const { sport, durationMin, notes } = body;
  if (!sport || !durationMin) {
    return c.json({ error: "sport and durationMin are required" }, 400);
  }

  // Load all data in parallel
  const [profile, logs, activities] = await Promise.all([
    loadProfile(athleteId),
    loadWellness(athleteId, 60),
    loadActivities(athleteId, 90),
  ]);
  const today = todayFor(profile.timezone ?? "UTC", new Date());

  if (!profile.cycleStartDate) {
    return c.json({ error: "Athlete profile missing cycle_start_date" }, 400);
  }

  const metrics = buildComputedMetrics({
    logs,
    activities,
    cycleStartDate: profile.cycleStartDate,
    weeklyMaxHours: profile.weeklyMaxHours,
    today,
  });

  // Try to reuse today's recovery analysis if it exists
  let recovery: Awaited<ReturnType<typeof runRecoveryAgent>>;
  const existingAnalysis = await loadDailyAnalysis(athleteId, today);

  if (existingAnalysis?.agentOutput) {
    recovery = existingAnalysis.agentOutput as typeof recovery;
  } else {
    recovery = await runRecoveryAgent(
      metrics,
      today,
      null,
      profile.coachingNotes,
    );
  }

  const recentActivities = activities.slice(-14);
  const recentKeySessions = await getRecentKeySessions(athleteId);
  // FAIL CLOSED: an error here propagates (500) rather than generating without the notebook limits.
  const ctx = await buildAthleteContext(athleteId, today, recovery.readiness, metrics.todayMaxHours * 60);
  const generated = await runCoachAgent({
    profile,
    metrics,
    recovery,
    recentActivities,
    today,
    userRequest: { sport, durationMin, notes },
    recentKeySessions,
    conversationContext: ctx.contextText || null,
    constraints: ctx.constraints,
  });

  return c.json({ workout: generated, recovery });
});

/**
 * POST /workout/:athleteId/push
 * Body: { date?: string, workout?: CoachOutput }
 * - { date }            → push the STORED prescription for that date (dashboard).
 * - { workout, date? }  → ad hoc workout (workout/new): stored as that day's prescription, then pushed.
 * Idempotent: re-pushing updates the same Intervals.icu event (external_id de-dup).
 * Records provider_event_id + committed_at on the prescription (the athlete's commit).
 */
workout.post("/:athleteId/push", async (c) => {
  const athleteId = c.req.param("athleteId");
  let body: { workout?: CoachOutput; date?: string };
  try {
    body = await c.req.json<{ workout?: CoachOutput; date?: string }>();
  } catch {
    return c.json({ error: "Request body must be valid JSON" }, 400);
  }
  if (!body || typeof body !== "object") return c.json({ error: "Request body must be a JSON object" }, 400);
  if (body.date !== undefined && !isIsoDate(body.date)) {
    return c.json({ error: "date must be a valid YYYY-MM-DD date" }, 400);
  }
  const date = body.date ?? (await loadAthleteToday(athleteId));

  const [existing] = await loadPrescribedWorkouts(athleteId, { from: date, to: date });

  if (body.workout) {
    if (existing?.committedAt) {
      return c.json({ error: `A workout for ${date} is already pushed to Intervals.icu` }, 409);
    }
    const w = body.workout;
    try {
      await savePrescription(
        prescriptionDeps(),
        athleteId,
        date,
        {
          sport: w.sport,
          durationMin: w.durationMin,
          intensity: w.intensity,
          sessionType: w.sessionType ?? null,
          energySystem: w.energySystem ?? null,
          structure: w.workoutStructure,
          rationale: w.rationale,
          agentOutput: w,
          modelUsed: undefined,
        },
        // Keep a chat confirmation if the row already had one: a failed push must not silently unlock it.
        { intent: "athlete", source: "push", confirmed: !!existing?.athleteConfirmedAt },
      );
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  } else if (!existing) {
    return c.json({ error: `No prescribed workout found for ${date}` }, 404);
  }

  const [row] = await loadPrescribedWorkouts(athleteId, { from: date, to: date });
  if (!row?.sport || row.durationMin == null || !row.intensity) {
    return c.json({ error: "Prescription is incomplete (sport, duration and intensity are required)" }, 422);
  }

  const result = await commitPrescription(
    intervalsCommitDeps(),
    {
      athleteId,
      workoutDate: date,
      sport: row.sport,
      intensity: row.intensity,
      durationMin: row.durationMin,
      structure:
        typeof row.structure === "string"
          ? row.structure
          : ((row.agentOutput as { workoutStructure?: string } | null)?.workoutStructure ?? ""),
      providerEventId: row.providerEventId ?? null,
      committedAt: row.committedAt ?? null,
    },
    new Date(),
  );
  return c.json({ event: { id: result.eventId }, created: result.created });
});

export default workout;
