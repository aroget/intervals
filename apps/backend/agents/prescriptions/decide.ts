// apps/backend/agents/prescriptions/decide.ts
// Pure: the single lock rule. A row is locked once pushed to the provider (committed_at) or confirmed in chat (athlete_confirmed_at).
// Locked rows change only by an explicit athlete action or a safety trigger, never by the cron or a replan.
import { violations, type DayConstraints } from "./constraints.js";

export interface ExistingRx {
  committedAt: string | null;
  athleteConfirmedAt: string | null;
  providerEventId: string | null;
  sport: string | null;
  durationMin: number | null;
  intensity: string | null;
  structure?: string | null;
  phases?: { durationMin: number; intensityPct: number }[] | null;
}

export type Intent = "system" | "athlete" | "safety";
export type Source = "daily" | "force" | "run" | "replan" | "regenerate" | "push" | "safety_stop";
export interface WriteInput {
  intent: Intent;
  source: Source;
  /** The athlete explicitly confirmed this exact prescription in chat. */
  confirmed?: boolean;
  adaptedReason?: string | null;
}

export type Decision =
  | { action: "insert"; confirmedAt: "set" | "none"; adaptedReason: string | null }
  | { action: "update"; confirmedAt: "set" | "clear" | "keep"; syncPending: boolean; adaptedReason: string | null }
  | { action: "skip"; reason: "locked" };

export const isLocked = (r: Pick<ExistingRx, "committedAt" | "athleteConfirmedAt"> | null): boolean => !!r && (!!r.committedAt || !!r.athleteConfirmedAt);

export function decideWrite(existing: ExistingRx | null, input: WriteInput): Decision {
  const adaptedReason = input.adaptedReason ?? null;
  if (!existing) return { action: "insert", confirmedAt: input.confirmed ? "set" : "none", adaptedReason };
  if (!isLocked(existing)) return { action: "update", confirmedAt: input.confirmed ? "set" : "keep", syncPending: false, adaptedReason };
  if (input.intent === "system") return { action: "skip", reason: "locked" };
  return {
    action: "update",
    confirmedAt: input.confirmed ? "set" : "clear",
    syncPending: existing.providerEventId !== null,
    adaptedReason: input.intent === "safety" ? adaptedReason : null,
  };
}

/** Should the daily step even call the coach, and with which intent? Locked + compliant + not forced => no LLM call. */
export function planDailyWrite(
  existing: ExistingRx | null,
  c: DayConstraints,
  opts: { force: boolean; isToday: boolean },
): { generate: boolean; intent: Intent; reason: string | null } {
  if (!existing) return { generate: true, intent: "system", reason: null };
  if (opts.force) return { generate: true, intent: isLocked(existing) ? "athlete" : "system", reason: null };
  if (!isLocked(existing)) return { generate: opts.isToday, intent: "system", reason: null };
  const v = violations(existing, c);
  if (v.length) return { generate: true, intent: "safety", reason: v.join("; ") };
  return { generate: false, intent: "system", reason: null };
}
