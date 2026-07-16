import { db } from "../../db/client.js";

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
}): Promise<string> {
  const { data, error } = await db
    .from("pending_actions")
    .insert({
      athlete_id: params.athleteId,
      action_type: params.actionType,
      payload: params.payload,
      description: params.description,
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
 * Finds the athlete's most recent still-pending, non-expired proposal.
 * Used by confirmAction so the model doesn't have to correctly recall and
 * pass back an opaque actionId across multiple conversation turns — it only
 * has to decide *whether* to confirm, which is far more reliable in practice.
 */
export async function getMostRecentPendingAction(
  athleteId: string,
): Promise<PendingAction | null> {
  const { data, error } = await db
    .from("pending_actions")
    .select(
      "id, athlete_id, action_type, payload, description, status, created_at, expires_at",
    )
    .eq("athlete_id", athleteId)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  return rowToPendingAction(data);
}

export async function markPendingAction(
  id: string,
  status: "confirmed" | "expired",
): Promise<void> {
  await db.from("pending_actions").update({ status }).eq("id", id);
}
