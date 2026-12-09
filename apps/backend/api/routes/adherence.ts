// apps/backend/api/routes/adherence.ts
// "The tap": missed sessions with no activity, and the athlete's one-tap reason for each.
import { Hono } from "hono";
import { z } from "zod";
import { db } from "../../db/client.js";
import { loadPrescribedWorkouts, loadProfile } from "../../db/loaders.js";
import { applyNotebookOps } from "../../agents/notebook/store.js";
import { invalidateAdherence, loadAdherenceBundle } from "../../agents/progression/progressData.js";
import { tapDays } from "../../data/processors/adherence.js";
import { isIsoDate, todayFor } from "../../utils/dates.js";

const adherence = new Hono();

const MAX_DAYS = 3;
const DEFAULT_WINDOW = 14;
const MAX_WINDOW = 60;
const REASONS = ["tired", "busy", "sick", "planned_rest", "did_differently", "other"] as const;

const isUnknownAthlete = (e: unknown) => e instanceof Error && e.message.startsWith("No athlete profile found") && e.message.includes("PGRST116");
/** Postgres 42P01 / PostgREST PGRST205: the day_reasons table does not exist until the phase 3c migration is applied. */
const isMissingTable = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205";
const TABLE_MISSING = { error: "Missed-session reasons are not available yet (database update pending)." };

const BodySchema = z.object({
  date: z.string().refine(isIsoDate, "date must be YYYY-MM-DD"),
  reason: z.enum(REASONS),
  activityId: z.string().min(1).max(64).optional(),
});

interface ActRow {
  id: string;
  activity_date: string;
  name: string | null;
  sport: string | null;
  duration_secs: number | null;
}

/** GET /adherence/:athleteId/unresolved?days=14 — up to 3 newest missed days with no reason, plus same-date activities as candidates. */
adherence.get("/:athleteId/unresolved", async (c) => {
  const athleteId = c.req.param("athleteId");
  const n = Number(c.req.query("days") ?? DEFAULT_WINDOW);
  const window = Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_WINDOW) : DEFAULT_WINDOW;
  try {
    const profile = await loadProfile(athleteId);
    const today = todayFor(profile.timezone ?? "UTC", new Date());
    const bundle = await loadAdherenceBundle(athleteId, { asOf: today, fresh: true });
    if (bundle.incomplete.length) return c.json({ days: [], incomplete: true });
    const missed = tapDays(bundle, today, window, MAX_DAYS);
    if (!missed.length) return c.json({ days: [] });

    const dates = missed.map((d) => d.date);
    const { data, error } = await db
      .from("activities")
      .select("id, activity_date, name, sport, duration_secs")
      .eq("athlete_id", athleteId)
      .in("activity_date", dates);
    if (error) throw new Error("activities query failed");
    const rx = await loadPrescribedWorkouts(athleteId, { from: dates[dates.length - 1], to: dates[0] });
    const rxMin = new Map(rx.map((r) => [`${r.workoutDate}|${r.sport}`, r.durationMin]));
    const byDate = new Map<string, ActRow[]>();
    for (const a of (data ?? []) as ActRow[]) byDate.set(a.activity_date, [...(byDate.get(a.activity_date) ?? []), a]);

    return c.json({
      days: missed.map((d) => ({
        date: d.date,
        sport: d.sport,
        intensity: d.intensity,
        durationMin: rxMin.get(`${d.date}|${d.sport}`) ?? null,
        unverified: d.state === "unverified",
        candidates: (byDate.get(d.date) ?? []).map((a) => ({
          id: a.id,
          name: a.name ?? "",
          durationMin: Math.round((a.duration_secs ?? 0) / 60),
          sport: a.sport ?? "",
        })),
      })),
    });
  } catch (e) {
    if (isUnknownAthlete(e)) return c.json({ error: "athlete not found" }, 404);
    throw e;
  }
});

/** POST /adherence/:athleteId/reason — body { date, reason, activityId? }. */
adherence.post("/:athleteId/reason", async (c) => {
  const athleteId = c.req.param("athleteId");
  const parsed = BodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "body must be { date: 'YYYY-MM-DD', reason, activityId? }" }, 400);
  const { date, reason, activityId } = parsed.data;
  try {
    const profile = await loadProfile(athleteId);
    const today = todayFor(profile.timezone ?? "UTC", new Date());
    if (date > today) return c.json({ error: "date is in the future" }, 400);

    if (reason === "did_differently") {
      if (!activityId) return c.json({ error: "activityId is required for did_differently" }, 400);
      const { data, error } = await db
        .from("activities")
        .select("id")
        .eq("athlete_id", athleteId)
        .eq("activity_date", date)
        .eq("id", activityId)
        .maybeSingle();
      if (error) {
        // An id that is not a valid uuid is a client error, not a server one.
        if (error.code === "22P02") return c.json({ error: "activityId is not an activity of that date" }, 400);
        throw new Error("activities query failed");
      }
      if (!data) return c.json({ error: "activityId is not an activity of that date" }, 400);
    }

    const { error } = await db.from("day_reasons").upsert(
      { athlete_id: athleteId, day: date, reason, activity_id: reason === "did_differently" ? activityId : null },
      { onConflict: "athlete_id,day" },
    );
    if (error) {
      if (isMissingTable(error)) return c.json(TABLE_MISSING, 503);
      throw new Error("day_reasons upsert failed");
    }
    invalidateAdherence(athleteId);

    if (reason === "sick") {
      const result = await applyNotebookOps(
        athleteId,
        [{ op: "add", item: { kind: "health", subtype: "illness", tags: ["illness"], startsOn: date, endsOn: date, source: "ui", summary: "Sick (reported on the dashboard)" } }],
        { actor: "athlete_ui" },
      ).catch((e) => {
        console.warn("[adherence] illness note failed:", e instanceof Error ? e.name : "error");
        return { applied: [], rejected: [], failed: [{ index: 0, error: "threw" }] };
      });
      // A duplicate means the note already exists: success. Anything else leaves the day excused by day_reasons
      // and a retry is idempotent, so report a warning instead of a 500.
      const real = result.rejected.filter((r) => r.reason !== "duplicate");
      if (real.length || result.failed.length) {
        console.warn("[adherence] illness note not saved:", { rejected: real.map((r) => r.reason), failed: result.failed.length });
        return c.json({ ok: true, warning: "Your reason was saved, but the illness note could not be added." });
      }
    }
    return c.json({ ok: true });
  } catch (e) {
    if (isUnknownAthlete(e)) return c.json({ error: "athlete not found" }, 404);
    throw e;
  }
});

export default adherence;
