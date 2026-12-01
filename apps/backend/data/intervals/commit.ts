/**
 * Pure commit logic: pushing a prescription to the calendar provider is the
 * athlete's "commit". Idempotent — re-pushing updates the same event.
 * No db/client access here (injected via CommitDeps) so it is unit-testable.
 */
import { IntervalsApiError, type WorkoutEventParams } from "./client.js";

export interface CommitRow {
  athleteId: string;
  workoutDate: string;
  sport: string;
  intensity: string;
  durationMin: number;
  structure: string;
  providerEventId: string | null;
  committedAt: string | null;
}

export interface CommitDeps {
  findEvent(date: string, externalId: string): Promise<{ id: string | number } | null>;
  createEvent(p: WorkoutEventParams): Promise<{ id: string | number }>;
  updateEvent(eventId: string, p: WorkoutEventParams): Promise<unknown>;
  saveCommit(
    athleteId: string,
    date: string,
    c: { providerEventId: string; committedAt: string },
  ): Promise<void>;
}

export function externalIdFor(athleteId: string, date: string): string {
  return `coach:${athleteId}:${date}`;
}

export function eventNameFor(row: Pick<CommitRow, "sport" | "intensity" | "durationMin">): string {
  return `${row.sport.charAt(0).toUpperCase() + row.sport.slice(1)} — ${row.intensity} ${row.durationMin}min`;
}

export async function commitPrescription(
  deps: CommitDeps,
  row: CommitRow,
  now: Date,
): Promise<{ eventId: string; created: boolean }> {
  const params: WorkoutEventParams = {
    name: eventNameFor(row),
    sport: row.sport,
    durationMin: row.durationMin,
    description: row.structure,
    date: row.workoutDate,
    externalId: externalIdFor(row.athleteId, row.workoutDate),
  };

  let eventId: string | null = null;
  let created = false;

  if (row.providerEventId) {
    try {
      await deps.updateEvent(row.providerEventId, params);
      eventId = row.providerEventId;
    } catch (err) {
      // Event deleted in Intervals → fall through and re-create. Anything else is a real failure.
      if (!(err instanceof IntervalsApiError && err.status === 404)) throw err;
    }
  }

  if (!eventId) {
    const existing = await deps.findEvent(row.workoutDate, params.externalId!);
    if (existing) {
      eventId = String(existing.id);
      await deps.updateEvent(eventId, params);
    } else {
      eventId = String((await deps.createEvent(params)).id);
      created = true;
    }
  }

  await deps.saveCommit(row.athleteId, row.workoutDate, {
    providerEventId: eventId,
    committedAt: row.committedAt ?? now.toISOString(),
  });
  return { eventId, created };
}
