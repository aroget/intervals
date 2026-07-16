import {
  getMostRecentPendingAction,
  markPendingAction,
} from "./pendingActions.js";
import { applyRegenerateWorkout } from "./regenerateWorkout.js";
import type { AgentTool } from "../llm/types.js";

/**
 * Applies the athlete's most recently proposed schedule change once they've
 * explicitly confirmed it in their own words.
 *
 * Deliberately takes no actionId — early versions required the model to
 * recall and pass back an opaque UUID from several turns earlier, and in
 * practice it frequently failed to do so (hallucinating a "technical
 * hiccup" and re-proposing instead of confirming). Auto-resolving "the most
 * recent pending proposal" removes that failure point: the model only has
 * to decide *whether* to confirm, not correctly reproduce an ID.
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
      "Apply the athlete's most recently proposed schedule change (from regenerateWorkout) after they have explicitly agreed to it in their own message. No actionId needed — it automatically applies the latest pending proposal. Never call this in the same turn you proposed the change — only after the athlete's next message confirms it.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        athleteId: { type: "string" },
      },
      required: ["athleteId"],
    },
    async execute({ athleteId }) {
      const action = await getMostRecentPendingAction(athleteId);
      if (!action) {
        return "No pending change found to confirm. Ask the athlete what they'd like to change, then propose it with regenerateWorkout.";
      }
      if (new Date(action.expiresAt) < new Date()) {
        await markPendingAction(action.id, "expired");
        return "That proposal expired (pending changes last 30 minutes). Ask the athlete if they still want it, then propose it again.";
      }
      if (new Date(action.createdAt) >= turnStartedAt) {
        return "That change was proposed in this same message — you must wait for the athlete's explicit confirmation in a future message before calling confirmAction.";
      }

      let result: string;
      switch (action.actionType) {
        case "regenerateWorkout": {
          const { date, notes } = action.payload as {
            date: string;
            notes: string;
          };
          result = await applyRegenerateWorkout({ athleteId, date, notes });
          break;
        }
        default:
          return `Unknown action type: ${action.actionType}`;
      }

      await markPendingAction(action.id, "confirmed");
      return result;
    },
  };
}
