import {
  getPendingActionsForConfirmation,
  markPendingAction,
  type PendingAction,
} from "./pendingActions.js";
import { applyRegenerateWorkout } from "./regenerateWorkout.js";
import { applyProposeMilestones } from "./proposeMilestones.js";
import type { AgentTool } from "../llm/types.js";

async function applyAction(
  athleteId: string,
  action: PendingAction,
): Promise<string> {
  switch (action.actionType) {
    case "regenerateWorkout": {
      const { date, notes } = action.payload as { date: string; notes: string };
      return applyRegenerateWorkout({ athleteId, date, notes });
    }
    case "proposeMilestones": {
      return applyProposeMilestones({
        athleteId,
        ...(action.payload as Omit<
          Parameters<typeof applyProposeMilestones>[0],
          "athleteId"
        >),
      });
    }
    default:
      return `Unknown action type: ${action.actionType}`;
  }
}

/**
 * Applies ALL of the athlete's currently-pending proposals once they've
 * explicitly confirmed in their own words — not just the single most recent
 * one. Early versions (and an even earlier version of this file) resolved
 * only "the most recent pending proposal," which worked fine when there was
 * only ever one kind of proposal alive at a time (regenerateWorkout, for a
 * single day). Once proposeMilestones could leave multiple unrelated
 * proposals pending at once (e.g. an FTP goal and a running-volume goal
 * proposed back to back), a single "yes" only ever resolved one of them,
 * silently stranding the other as forever-pending — the athlete's "yes"
 * looked like it did nothing for the other proposal.
 *
 * Deliberately takes no actionId — the model doesn't have to recall or
 * reproduce an opaque UUID, only decide *whether* to confirm.
 *
 * `turnStartedAt` is captured once per chat request (before the tool-calling
 * loop starts). A pending action can only be confirmed if it was created
 * *before* the current turn started — since a whole tool-calling loop runs
 * within a single HTTP request with no human in between, this makes it
 * structurally impossible for the model to propose a change and confirm it
 * in the same turn. It must wait for the athlete's next real message.
 */
export function makeConfirmAction(
  turnStartedAt: Date,
): AgentTool<{ athleteId: string }, string> {
  return {
    name: "confirmAction",
    description:
      "Apply ALL of the athlete's currently pending proposals (from regenerateWorkout and/or proposeMilestones) after they have explicitly agreed in their own message. No actionId needed — it automatically applies every eligible pending proposal, not just the latest one, so a single 'yes' correctly confirms multiple proposals made back to back (e.g. two separate goal milestones). Never call this in the same turn you proposed the change — only after the athlete's next message confirms it.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        athleteId: { type: "string" },
      },
      required: ["athleteId"],
    },
    async execute({ athleteId }) {
      const actions = await getPendingActionsForConfirmation(athleteId);
      if (!actions.length) {
        return "No pending change found to confirm. Ask the athlete what they'd like to change, then propose it with regenerateWorkout or proposeMilestones.";
      }

      const now = new Date();
      const expired = actions.filter((a) => new Date(a.expiresAt) < now);
      const stillValid = actions.filter((a) => new Date(a.expiresAt) >= now);
      const sameTurn = stillValid.filter(
        (a) => new Date(a.createdAt) >= turnStartedAt,
      );
      const eligible = stillValid.filter(
        (a) => new Date(a.createdAt) < turnStartedAt,
      );

      for (const action of expired) {
        await markPendingAction(action.id, "expired");
      }

      const notes: string[] = [];
      if (expired.length) {
        notes.push(
          `${expired.length} pending proposal${expired.length > 1 ? "s" : ""} expired (pending changes last 30 minutes) and were cleared: ${expired.map((a) => `"${a.description}"`).join(", ")}. Tell the athlete these expired and ask if they still want them, then propose again — do not silently re-propose without saying so.`,
        );
      }
      if (sameTurn.length) {
        notes.push(
          `${sameTurn.length} proposal${sameTurn.length > 1 ? "s were" : " was"} made in this same message and cannot be confirmed yet — wait for the athlete's explicit confirmation in a future message.`,
        );
      }

      if (!eligible.length) {
        return notes.length
          ? notes.join(" ")
          : "No pending change found to confirm. Ask the athlete what they'd like to change, then propose it with regenerateWorkout or proposeMilestones.";
      }

      const results: string[] = [];
      for (const action of eligible) {
        try {
          const result = await applyAction(athleteId, action);
          await markPendingAction(action.id, "confirmed");
          results.push(result);
        } catch (err) {
          results.push(
            `Failed to apply "${action.description}": ${(err as Error).message}`,
          );
        }
      }

      return [...results, ...notes].join("\n\n");
    },
  };
}
