// apps/backend/agents/prescriptions/save.ts
// The single write path for prescribed_workouts content. Deps-injected so every call-site rule is unit-tested without a database.
import { decideWrite, type ExistingRx, type Source, type WriteInput } from "./decide.js";

export interface PrescriptionContent {
  sport: string;
  durationMin: number;
  intensity: string;
  sessionType?: string | null;
  energySystem?: string | null;
  structure: string;
  rationale: string;
  agentOutput: unknown;
  modelUsed?: string | null;
  /** undefined = leave the decision_trace column alone. */
  decisionTrace?: unknown;
}

export interface PrescriptionDeps {
  loadRow(athleteId: string, date: string): Promise<ExistingRx | null>;
  insertRow(athleteId: string, date: string, c: PrescriptionContent, extra: { source: Source; confirmedAt: string | null; adaptedReason: string | null }): Promise<void>;
  /** confirmedAt: ISO = set, null = clear, undefined = leave as is. */
  updateRow(athleteId: string, date: string, c: PrescriptionContent, patch: { source: Source; confirmedAt: string | null | undefined; adaptedReason: string | null; syncPending: boolean }): Promise<void>;
  /** Updates only decision_trace (e.g. a kept/locked decision). */
  recordTrace?(athleteId: string, date: string, trace: unknown): Promise<void>;
  now(): Date;
}

export async function savePrescription(
  deps: PrescriptionDeps,
  athleteId: string,
  date: string,
  content: PrescriptionContent,
  input: WriteInput,
): Promise<{ result: "inserted" | "updated" | "skipped"; syncPending: boolean }> {
  // Always decide against the CURRENT row, never a snapshot taken before a long LLM call.
  const existing = await deps.loadRow(athleteId, date);
  const decision = decideWrite(existing, input);
  const stamp = deps.now().toISOString();

  if (decision.action === "skip") return { result: "skipped", syncPending: false };
  if (decision.action === "insert") {
    await deps.insertRow(athleteId, date, content, {
      source: input.source,
      confirmedAt: decision.confirmedAt === "set" ? stamp : null,
      adaptedReason: decision.adaptedReason,
    });
    return { result: "inserted", syncPending: false };
  }
  await deps.updateRow(athleteId, date, content, {
    source: input.source,
    confirmedAt: decision.confirmedAt === "set" ? stamp : decision.confirmedAt === "clear" ? null : undefined,
    adaptedReason: decision.adaptedReason,
    syncPending: decision.syncPending,
  });
  return { result: "updated", syncPending: decision.syncPending };
}
