// apps/backend/agents/prescriptions/prescriptionDeps.ts
// DB and Intervals.icu implementations of the prescription deps. The ONLY place that writes prescribed_workouts content.
import { db } from "../../db/client.js";
import { commitPrescription } from "../../data/intervals/commit.js";
import { intervalsCommitDeps } from "../../data/intervals/commitDeps.js";
import { IntervalsApiError, deleteWorkoutEvent } from "../../data/intervals/client.js";
import type { ExistingRx } from "./decide.js";
import type { PendingRow, ReconcileDeps } from "./reconcile.js";
import type { PrescriptionContent, PrescriptionDeps } from "./save.js";

const contentColumns = (c: PrescriptionContent) => ({
  sport: c.sport,
  duration_min: c.durationMin,
  intensity: c.intensity,
  session_type: c.sessionType ?? null,
  energy_system: c.energySystem ?? null,
  structure: c.structure,
  rationale: c.rationale,
  agent_output: c.agentOutput,
  ...(c.modelUsed !== undefined ? { model_used: c.modelUsed } : {}),
  ...(c.decisionTrace !== undefined ? { decision_trace: c.decisionTrace } : {}),
});

export function prescriptionDeps(): PrescriptionDeps {
  return {
    async loadRow(athleteId, date): Promise<ExistingRx | null> {
      const { data, error } = await db.from("prescribed_workouts").select("*").eq("athlete_id", athleteId).eq("workout_date", date).maybeSingle();
      if (error) throw new Error(`prescription load: ${error.message}`);
      if (!data) return null;
      return {
        committedAt: (data.committed_at as string | null) ?? null,
        athleteConfirmedAt: (data.athlete_confirmed_at as string | null) ?? null,
        providerEventId: (data.provider_event_id as string | null) ?? null,
        sport: (data.sport as string | null) ?? null,
        durationMin: (data.duration_min as number | null) ?? null,
        intensity: (data.intensity as string | null) ?? null,
        structure: typeof data.structure === "string" ? data.structure : null,
        phases: ((data.agent_output as { phases?: { durationMin: number; intensityPct: number }[] } | null)?.phases ?? null),
      };
    },
    async insertRow(athleteId, date, c, extra) {
      const { error } = await db.from("prescribed_workouts").insert({
        athlete_id: athleteId, workout_date: date, ...contentColumns(c), source: extra.source, athlete_confirmed_at: extra.confirmedAt, adapted_reason: extra.adaptedReason,
      });
      if (error) throw new Error(`prescription insert: ${error.message}`);
    },
    async updateRow(athleteId, date, c, patch) {
      const { error } = await db
        .from("prescribed_workouts")
        .update({
          ...contentColumns(c), source: patch.source, adapted_reason: patch.adaptedReason,
          ...(patch.confirmedAt !== undefined ? { athlete_confirmed_at: patch.confirmedAt } : {}),
          ...(patch.syncPending ? { provider_sync_pending: true } : {}),
        })
        .eq("athlete_id", athleteId)
        .eq("workout_date", date);
      if (error) throw new Error(`prescription update: ${error.message}`);
    },
    async recordTrace(athleteId, date, trace) {
      const { error } = await db.from("prescribed_workouts").update({ decision_trace: trace }).eq("athlete_id", athleteId).eq("workout_date", date);
      if (error) throw new Error(`prescription trace: ${error.message}`);
    },
    now: () => new Date(),
  };
}

export function reconcileDeps(): ReconcileDeps {
  const commitDeps = intervalsCommitDeps();
  return {
    async listPending(athleteId, date) {
      let q = db.from("prescribed_workouts").select("athlete_id, workout_date, sport, intensity, duration_min, structure, provider_event_id, committed_at").eq("athlete_id", athleteId).eq("provider_sync_pending", true);
      if (date) q = q.eq("workout_date", date);
      const { data, error } = await q;
      if (error) throw new Error(`reconcile list: ${error.message}`);
      return (data ?? []).map((r) => ({
        athleteId: r.athlete_id as string, workoutDate: r.workout_date as string, sport: (r.sport as string | null) ?? "", intensity: (r.intensity as string | null) ?? "easy",
        durationMin: (r.duration_min as number | null) ?? 0, structure: typeof r.structure === "string" ? r.structure : "", providerEventId: (r.provider_event_id as string | null) ?? null,
        committedAt: (r.committed_at as string | null) ?? null,
      }));
    },
    async commit(row: PendingRow) {
      await commitPrescription(commitDeps, { athleteId: row.athleteId, workoutDate: row.workoutDate, sport: row.sport, intensity: row.intensity, durationMin: row.durationMin, structure: row.structure, providerEventId: row.providerEventId, committedAt: row.committedAt }, new Date());
    },
    async deleteEvent(eventId) {
      try {
        await deleteWorkoutEvent(eventId);
      } catch (e) {
        if (!(e instanceof IntervalsApiError && e.status === 404)) throw e; // already gone is fine
      }
    },
    async clearCommit(athleteId, date) {
      const { error } = await db.from("prescribed_workouts").update({ provider_event_id: null, committed_at: null, provider_sync_pending: false }).eq("athlete_id", athleteId).eq("workout_date", date);
      if (error) throw new Error(`reconcile clear: ${error.message}`);
    },
  };
}
