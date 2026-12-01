// apps/backend/agents/prescriptions/reconcile.ts
// Push DB-first prescription changes to the provider calendar. Safe to run repeatedly; one failing row never blocks the rest.
export interface PendingRow {
  athleteId: string;
  workoutDate: string;
  sport: string;
  intensity: string;
  durationMin: number;
  structure: string;
  providerEventId: string | null;
  committedAt: string | null;
}

export interface ReconcileDeps {
  listPending(athleteId: string, date?: string): Promise<PendingRow[]>;
  commit(row: PendingRow): Promise<void>;
  deleteEvent(eventId: string): Promise<void>;
  clearCommit(athleteId: string, date: string): Promise<void>;
}

export async function reconcileCommitted(
  deps: ReconcileDeps,
  athleteId: string,
  opts: { date?: string } = {},
): Promise<{ pushed: number; deleted: number; failed: number }> {
  const out = { pushed: 0, deleted: 0, failed: 0 };
  for (const row of await deps.listPending(athleteId, opts.date)) {
    try {
      if (row.intensity === "rest") {
        if (row.providerEventId) await deps.deleteEvent(row.providerEventId);
        await deps.clearCommit(row.athleteId, row.workoutDate);
        out.deleted++;
      } else {
        await deps.commit(row);
        out.pushed++;
      }
    } catch {
      out.failed++; // stays provider_sync_pending; the next cron run retries
    }
  }
  return out;
}
