import { savePrescription } from "../prescriptions/save.js";
import { prescriptionDeps, reconcileDeps } from "../prescriptions/prescriptionDeps.js";
import { reconcileCommitted } from "../prescriptions/reconcile.js";
import type { RecoveryOutput } from "../recovery/schema.js";
import { buildTrace } from "../prescriptions/trace.js";
import { buildAthleteContext } from "../planning/athleteContext.js";
import {
  loadProfile,
  loadWellness,
  loadActivities,
  loadPrescribedWorkouts,
  loadDailyAnalysis,
} from "../../db/loaders.js";
import { buildComputedMetrics } from "../../data/processors/readiness.js";
import { getRecentKeySessions } from "../../data/processors/executionHistory.js";
import { runCoachAgent } from "../coach/agent.js";
import { createPendingAction } from "./pendingActions.js";
import type { AgentTool } from "../llm/types.js";

/**
 * Applies a regenerated workout for a specific date using the coach agent,
 * incorporating the athlete's instructions (change sport, duration, intensity, etc.).
 * Replaces the existing prescription for that date in the DB.
 *
 * Called only from confirmAction, after the athlete has explicitly confirmed
 * the proposal returned by the `regenerateWorkout` tool below.
 */
export async function applyRegenerateWorkout({
  athleteId,
  date,
  notes,
}: {
  athleteId: string;
  date: string;
  notes: string;
}): Promise<string> {
  // Load profile, wellness, activities in parallel
    const weekFrom = (() => {
      const d = new Date(date);
      d.setDate(d.getDate() - 3);
      return d.toISOString().slice(0, 10);
    })();
    const weekTo = (() => {
      const d = new Date(date);
      d.setDate(d.getDate() + 3);
      return d.toISOString().slice(0, 10);
    })();

    const [profile, logs, activities, weekContext, recentKeySessions] =
      await Promise.all([
        loadProfile(athleteId),
        loadWellness(athleteId, 60, date),
        loadActivities(athleteId, 90, date),
        // Load the rest of the week for sport-rotation context (excluding the target date)
        loadPrescribedWorkouts(athleteId, { from: weekFrom, to: weekTo }),
        getRecentKeySessions(athleteId),
      ]);

    const upcomingWorkouts = weekContext
      .filter((w) => w.workoutDate !== date)
      .map((w) => ({
        date: w.workoutDate,
        sport: w.sport as string,
        durationMin: w.durationMin as number,
        intensity: w.intensity as string,
        periodizationPhase: w.agentOutput?.periodizationPhase as
          | string
          | undefined,
      }));

    if (!profile.cycleStartDate) {
      throw new Error("Athlete profile missing cycle_start_date");
    }

    const metrics = buildComputedMetrics({
      logs,
      activities,
      cycleStartDate: profile.cycleStartDate,
      weeklyMaxHours: profile.weeklyMaxHours,
      today: date,
    });

    // Use the real recovery analysis for that date when it exists; otherwise a synthetic one from the readiness score.
    const analysis = await loadDailyAnalysis(athleteId, date);
    const recovery: RecoveryOutput = analysis?.agentOutput
      ? (analysis.agentOutput as RecoveryOutput)
      : {
        readiness:
          metrics.readinessScore >= 70
            ? "high"
            : metrics.readinessScore >= 50
              ? "moderate"
              : "low",
        summary: "Regenerated on athlete request.",
        yesterdayImpact: "No recovery data available.",
        trainingImplication: notes,
        recommendation: notes,
        flags: [],
        confidence: 0.8,
      };
    // FAIL CLOSED: an error here propagates (tool error) rather than prescribing without the notebook limits.
    const ctx = await buildAthleteContext(athleteId, date, recovery.readiness, metrics.todayMaxHours * 60);

    let fallbackUsed = false;
    const workout = await runCoachAgent({
      profile,
      metrics,
      recovery,
      recentActivities: activities.slice(-14),
      today: date,
      // The athlete's explicit request wins; a planned session is only a fallback when there are no notes.
      userRequest: notes ? { notes } : (ctx.plannedRequest ?? undefined),
      upcomingWorkouts,
      recentKeySessions,
      conversationContext: ctx.contextText || null,
      constraints: ctx.constraints,
      onFallback: () => {
        fallbackUsed = true;
      },
    });

    // Explicit, athlete-confirmed change: overrides a lock and is itself locked.
    const saved = await savePrescription(
      prescriptionDeps(),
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
        decisionTrace: buildTrace({
          at: new Date().toISOString(), source: "regenerate", intent: "athlete", outcome: "updated",
          committed: false, confirmed: true, readiness: recovery.readiness,
          limits: ctx.limits, applied: ctx.applied, plannedSession: !notes && !!ctx.plannedRequest, fallbackUsed,
          adaptedReason: null, redFlag: ctx.redFlag, model: null, progress: ctx.progressTrace,
        }),
      },
      { intent: "athlete", source: "regenerate", confirmed: true },
    );

    let calendarNote = "";
    if (saved.syncPending) {
      const r = await reconcileCommitted(reconcileDeps(), athleteId, { date }).catch(() => null);
      if (!r || r.failed) calendarNote = "\n(The Intervals calendar will update at the next sync.)";
    }

  return (
    `Updated ${date}: ${workout.durationMin} min ${workout.sport} (${workout.intensity}).\n` +
    `${workout.rationale ?? ""}\n` +
    (workout.workoutStructure
      ? `\nWorkout structure:\n${workout.workoutStructure}`
      : "") +
    calendarNote
  ).trim();
}

/**
 * Proposes regenerating the prescribed workout for a specific day, incorporating
 * the athlete's instructions. Does NOT apply the change — it registers a pending
 * action for the athlete to confirm. Only after the athlete explicitly agrees in
 * a later message should `confirmAction` be called (no ID needed — it applies
 * the most recent pending proposal), which runs `applyRegenerateWorkout`.
 */
export const regenerateWorkout: AgentTool<
  { athleteId: string; date: string; notes: string },
  { status: string; description: string; instructions: string }
> = {
  name: "regenerateWorkout",
  description:
    "Propose regenerating the prescribed workout for a specific day, incorporating the athlete's instructions. Use when the athlete wants to change the sport, duration, intensity, or overall nature of a planned session. This only PROPOSES the change — it does not apply anything. Describe the proposal to the athlete and call confirmAction only after they explicitly agree in a later message.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      date: {
        type: "string",
        description: "The date to regenerate (YYYY-MM-DD)",
      },
      notes: {
        type: "string",
        description:
          "The athlete's instructions, e.g. 'make it a bike ride instead of a run, keep it easy' or 'I can only do 30 minutes today'",
      },
    },
    required: ["athleteId", "date", "notes"],
  },
  async execute({ athleteId, date, notes }) {
    const description = `Regenerate ${date}'s workout: "${notes}"`;
    await createPendingAction({
      athleteId,
      actionType: "regenerateWorkout",
      payload: { date, notes },
      description,
    });
    return {
      status: "pending_confirmation",
      description,
      instructions:
        `NOTHING HAS BEEN CHANGED YET. Tell the athlete this proposal — do not say it's done, updated, or confirmed. ` +
        `If they explicitly agree in their NEXT message, call confirmAction (no arguments needed beyond athleteId — do not call regenerateWorkout again). ` +
        `Only after confirmAction succeeds may you say the schedule changed.`,
    };
  },
};
