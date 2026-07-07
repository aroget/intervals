import { getPendingAction, markPendingAction } from "./pendingActions.js";
import { applyRegenerateWorkout } from "./regenerateWorkout.js";
import type { AgentTool } from "../llm/types.js";

/**
 * Applies a previously proposed schedule change once the athlete has
 * explicitly confirmed it in their own words.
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
): AgentTool<{ athleteId: string; actionId: string }, string> {
  return {
    name: "confirmAction",
    description:
      "Apply a previously proposed schedule change (from regenerateWorkout) after the athlete has explicitly agreed to it in their own message. Pass the actionId returned when the change was proposed. Never call this in the same turn you proposed the change — only after the athlete's next message confirms it.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        athleteId: { type: "string" },
        actionId: {
          type: "string",
          description: "The actionId returned when the change was proposed",
        },
      },
      required: ["athleteId", "actionId"],
    },
    async execute({ athleteId, actionId }) {
      const action = await getPendingAction(actionId, athleteId);
      if (!action) {
        return "No matching pending action found. It may not exist or belongs to a different athlete.";
      }
      if (action.status !== "pending") {
        return `That action is already ${action.status}, not pending.`;
      }
      if (new Date(action.expiresAt) < new Date()) {
        await markPendingAction(actionId, "expired");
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

      await markPendingAction(actionId, "confirmed");
      return result;
    },
  };
}
