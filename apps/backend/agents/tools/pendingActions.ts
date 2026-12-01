import { db } from "../../db/client.js";
import { computeExpiry } from "./pendingExpiry.js";

export interface PendingAction {
  id: string;
  athleteId: string;
  actionType: string;
  payload: Record<string, unknown>;
  description: string;
  status: "pending" | "confirmed" | "expired";
  createdAt: string;
  expiresAt: string;
}

export async function createPendingAction(params: {
  athleteId: string;
  actionType: string;
  payload: Record<string, unknown>;
  description: string;
  ttlMinutes?: number;
}): Promise<string> {
  const { data, error } = await db
    .from("pending_actions")
    .insert({
      athlete_id: params.athleteId,
      action_type: params.actionType,
      payload: params.payload,
      description: params.description,
      expires_at: computeExpiry(new Date(), params.ttlMinutes),
    })
    .select("id")
    .single();

  if (error || !data) {
    throw new Error(`Failed to create pending action: ${error?.message}`);
  }
  return data.id as string;
}

function rowToPendingAction(data: Record<string, unknown>): PendingAction {
  return {
    id: data.id as string,
    athleteId: data.athlete_id as string,
    actionType: data.action_type as string,
    payload: data.payload as Record<string, unknown>,
    description: data.description as string,
    status: data.status as PendingAction["status"],
    createdAt: data.created_at as string,
    expiresAt: data.expires_at as string,
  };
}

export async function getPendingAction(
  id: string,
  athleteId: string,
): Promise<PendingAction | null> {
  const { data, error } = await db
    .from("pending_actions")
    .select(
      "id, athlete_id, action_type, payload, description, status, created_at, expires_at",
    )
    .eq("id", id)
    .eq("athlete_id", athleteId)
    .single();

  if (error || !data) return null;
  return rowToPendingAction(data);
}

/**
 * Finds ALL of the athlete's still-`pending`-status proposals (oldest first),
 * expired or not — confirmAction partitions these into expired/same-turn/
 * eligible itself. Used instead of a single "most recent" lookup because an
 * athlete can easily have multiple unrelated proposals alive at once now
 * (e.g. two different goal milestones proposed back to back) — resolving
 * only the latest one silently stranded the others as forever-pending.
 */
export async function getPendingActionsForConfirmation(
  athleteId: string,
): Promise<PendingAction[]> {
  const { data, error } = await db
    .from("pending_actions")
    .select(
      "id, athlete_id, action_type, payload, description, status, created_at, expires_at",
    )
    .eq("athlete_id", athleteId)
    .eq("status", "pending")
    .order("created_at", { ascending: true });

  if (error || !data) return [];
  return (data as Record<string, unknown>[]).map(rowToPendingAction);
}

export async function markPendingAction(
  id: string,
  status: "confirmed" | "expired",
): Promise<void> {
  await db.from("pending_actions").update({ status }).eq("id", id);
}
