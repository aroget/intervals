import { db } from "../../db/client.js";
import type { AgentTool } from "../llm/types.js";

/**
 * Captures the athlete's own qualitative account of how a completed session
 * went — the primary source for activities.reflection_note (deliberately
 * not Intervals.icu's own athlete_comment field, since the athlete may
 * never use that). Read back by executionHistory.ts alongside the
 * deterministic execution_tag (daily.ts) when the Coach Agent looks at how
 * recent key sessions of a given type actually went.
 */
export const saveWorkoutReflection: AgentTool<
  { athleteId: string; date: string; reflectionNote: string },
  { status: "saved" | "not_found"; message: string }
> = {
  name: "saveWorkoutReflection",
  description:
    "Store the athlete's own words on how a completed session went (energy, RPE, how intervals felt, anything notable) against that activity. Call this whenever the athlete describes how a past session went — whether you asked or they brought it up unprompted. Store it close to verbatim; don't editorialize or summarize away specifics.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      date: {
        type: "string",
        description: "Date of the activity being reflected on (YYYY-MM-DD)",
      },
      reflectionNote: {
        type: "string",
        description:
          "The athlete's own account of the session, close to their own words, e.g. 'Legs were dead by the third interval, had to back off the pace' or 'Felt great, could have gone harder'.",
      },
    },
    required: ["athleteId", "date", "reflectionNote"],
  },
  async execute({ athleteId, date, reflectionNote }) {
    const { data: activity, error: findError } = await db
      .from("activities")
      .select("id")
      .eq("athlete_id", athleteId)
      .eq("activity_date", date)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (findError) throw new Error(findError.message);

    if (!activity) {
      return {
        status: "not_found",
        message: `No logged activity found for ${date} — tell the athlete this couldn't be saved because there's no matching session on record for that date.`,
      };
    }

    const { error: updateError } = await db
      .from("activities")
      .update({ reflection_note: reflectionNote })
      .eq("id", activity.id);
    if (updateError) throw new Error(updateError.message);

    return { status: "saved", message: `Reflection saved for ${date}.` };
  },
};
