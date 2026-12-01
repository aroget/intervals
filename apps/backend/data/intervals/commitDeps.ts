import { db } from "../../db/client.js";
import { createWorkoutEvent, updateWorkoutEvent, findEventByExternalId } from "./client.js";
import type { CommitDeps } from "./commit.js";

/** Real (Intervals.icu + Supabase) implementation of the injected commit dependencies. */
export function intervalsCommitDeps(): CommitDeps {
  return {
    findEvent: (date, externalId) => findEventByExternalId(date, externalId),
    createEvent: (p) => createWorkoutEvent(p),
    updateEvent: (id, p) => updateWorkoutEvent(id, p),
    saveCommit: async (athleteId, date, c) => {
      const { error } = await db
        .from("prescribed_workouts")
        .update({
          provider: "intervals",
          provider_event_id: c.providerEventId,
          committed_at: c.committedAt,
          provider_sync_pending: false,
        })
        .eq("athlete_id", athleteId)
        .eq("workout_date", date);
      if (error) throw new Error(`Failed to record commit: ${error.message}`);
    },
  };
}
