// apps/backend/api/routes/review.ts
// Latest weekly review (read-only) for the dashboard card.
import { Hono } from "hono";
import { db } from "../../db/client.js";
import { loadProfile } from "../../db/loaders.js";
import { reviewFromRow } from "../../agents/review/reviewFromRow.js";
import { isMissingTableError } from "../../settings/missingTable.js";

const review = new Hono();

const isUnknownAthlete = (e: unknown) => e instanceof Error && e.message.startsWith("No athlete profile found") && e.message.includes("PGRST116");

/** GET /review/:athleteId/latest — newest non-superseded review of the current cycle, or { review: null }. */
review.get("/:athleteId/latest", async (c) => {
  const athleteId = c.req.param("athleteId");
  try {
    const profile = await loadProfile(athleteId);
    if (!profile.cycleStartDate) return c.json({ review: null });
    const { data, error } = await db
      .from("week_reviews")
      .select("week_start, week_end, week_number, tier, cause, flags, metrics, stressors, finalized_at")
      .eq("athlete_id", athleteId)
      .eq("cycle_start_date", profile.cycleStartDate)
      .is("superseded_at", null)
      .order("week_end", { ascending: false })
      .limit(1);
    if (error) {
      if (isMissingTableError(error)) return c.json({ review: null });
      throw new Error("week_reviews query failed");
    }
    const row = (data ?? [])[0];
    return c.json({ review: row ? reviewFromRow(row) : null });
  } catch (e) {
    if (isUnknownAthlete(e)) return c.json({ error: "athlete not found" }, 404);
    throw e;
  }
});

export default review;
