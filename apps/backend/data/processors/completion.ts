// apps/backend/data/processors/completion.ts
// Pure: was a prescribed workout done? Trust Intervals pairing; fall back to the pushed workout's name.
// prescribed_workouts is unique per (athlete_id, workout_date), so one activity cannot be claimed by two prescriptions.
import { eventNameFor } from "../intervals/commit.js";

export interface CompletionPrescription {
  workoutDate: string;
  sport: string | null;
  intensity: string | null;
  durationMin: number | null;
  providerEventId?: string | null;
  committedAt?: string | null;
}
export interface CompletionActivity {
  name: string | null;
  pairedEventId?: string | null;
  durationSecs?: number | null;
}
export type CompletionState = "uncommitted" | "pending" | "done_paired" | "done_unpaired" | "excused" | "not_done";
export interface CompletionResult {
  state: CompletionState;
  activityName?: string;
  durationRatio?: number;
  /** The prescription was never linked to an Intervals event, but an activity carries the pushed workout's name. */
  inferredCommit?: boolean;
}

const norm = (s: string) => s.toLowerCase().replace(/[—–-]/g, "-").replace(/\s+/g, " ").trim();

export function classifyCompletion(
  p: CompletionPrescription,
  activitiesOnDate: CompletionActivity[],
  opts: { today: string; excused: boolean },
): CompletionResult {
  const committed = !!p.committedAt && !!p.providerEventId;

  if (committed && activitiesOnDate.some((a) => a.pairedEventId != null && String(a.pairedEventId) === String(p.providerEventId))) {
    return { state: "done_paired" };
  }

  if (p.sport && p.intensity && p.durationMin != null) {
    const want = norm(eventNameFor({ sport: p.sport, intensity: p.intensity, durationMin: p.durationMin }));
    const hit = activitiesOnDate.find((a) => a.name && norm(a.name).includes(want));
    if (hit) {
      const minutes = hit.durationSecs ? hit.durationSecs / 60 : null;
      return {
        state: "done_unpaired",
        activityName: hit.name ?? undefined,
        ...(minutes && p.durationMin ? { durationRatio: minutes / p.durationMin } : {}),
        // Pushed but the Intervals event is gone, so it was never linked: the name match proves the commit.
        ...(committed ? {} : { inferredCommit: true }),
      };
    }
  }

  // Spec 3.11: excused past days leave the commit/completion denominators, committed or not.
  if (!committed) return { state: opts.excused && p.workoutDate < opts.today ? "excused" : "uncommitted" };
  if (p.workoutDate >= opts.today) return { state: "pending" };
  return { state: opts.excused ? "excused" : "not_done" };
}

export interface CompletionRates {
  prescribed: number;
  committed: number;
  commitRate: number | null;
  done: number;
  donePaired: number;
  doneUnpaired: number;
  notDone: number;
  completionGivenCommit: number | null;
  excused: number;
  pending: number;
  inferredCommits: number;
}

const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

export function completionRates(results: { state: CompletionState; inferredCommit?: boolean }[]): CompletionRates {
  const count = (s: CompletionState) => results.filter((r) => r.state === s).length;
  const donePaired = count("done_paired");
  const doneUnpaired = count("done_unpaired");
  const notDone = count("not_done");
  const excused = count("excused");
  const pending = count("pending");
  const uncommitted = count("uncommitted");
  const prescribed = results.length;
  // Excused rows (committed or not; the state cannot tell) leave both sides of the commit rate, and are not counted as committed.
  const committed = prescribed - uncommitted - excused;
  const done = donePaired + doneUnpaired;
  return {
    prescribed,
    committed,
    commitRate: ratio(committed, prescribed - excused),
    done,
    donePaired,
    doneUnpaired,
    notDone,
    completionGivenCommit: ratio(done, done + notDone),
    excused,
    pending,
    inferredCommits: results.filter((r) => r.inferredCommit).length,
  };
}
