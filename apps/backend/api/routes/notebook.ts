// apps/backend/api/routes/notebook.ts
import { Hono } from "hono";
import { z } from "zod";
import { applyNotebookOps, loadNotebook } from "../../agents/notebook/store.js";
import { addDays, todayFor } from "../../utils/dates.js";
import { loadProfile } from "../../db/loaders.js";
import { acceptProposal, declineProposal, listProposals, syncCalendar } from "../../data/intervals/calendarSync.js";
import { INTERRUPTION_SUBTYPES } from "../../agents/notebook/types.js";

const notebook = new Hono();

/** loadProfile throws "No athlete profile found ... (code: PGRST116)" when .single() finds no row (other errors carry other codes); map that to 404, let the rest reach app.onError. */
const isUnknownAthlete = (e: unknown) => e instanceof Error && e.message.startsWith("No athlete profile found") && e.message.includes("PGRST116");

const BodySchema = z.object({ ops: z.array(z.unknown()).min(1).max(20) });

/** GET /notebook/:athleteId[?all=1] — active items (plus items changed in the last 30 days with ?all=1). */
notebook.get("/:athleteId", async (c) => {
  const athleteId = c.req.param("athleteId");
  try {
    const profile = await loadProfile(athleteId); // 404s unknown athletes consistently
    let includeInactiveSince: string | undefined;
    if (c.req.query("all") === "1") {
      includeInactiveSince = addDays(todayFor(profile.timezone ?? "UTC", new Date()), -30);
    }
    return c.json({ items: await loadNotebook(athleteId, { includeInactiveSince }) });
  } catch (e) {
    if (isUnknownAthlete(e)) return c.json({ error: "athlete not found" }, 404);
    throw e;
  }
});

/** POST /notebook/:athleteId — body { ops: NotebookOp[] }; the athlete is the actor (UI). */
notebook.post("/:athleteId", async (c) => {
  const parsed = BodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "body must be { ops: [...] } with 1–20 ops" }, 400);
  try {
    const result = await applyNotebookOps(c.req.param("athleteId"), parsed.data.ops, { actor: "athlete_ui" });
    return c.json(result, result.failed.length ? 207 : 200);
  } catch (e) {
    if (isUnknownAthlete(e)) return c.json({ error: "athlete not found" }, 404);
    throw e;
  }
});

const AcceptSchema = z.object({
  kind: z.enum(["event", "constraint"]),
  subtype: z.enum(INTERRUPTION_SUBTYPES).optional(),
  unavailable: z.boolean().optional(),
  summary: z.string().trim().min(1).max(280).optional(),
});

/** POST /notebook/:athleteId/sync-calendar — pull the Intervals calendar now (the cron also does this daily). */
notebook.post("/:athleteId/sync-calendar", async (c) => {
  try {
    return c.json(await syncCalendar(c.req.param("athleteId")));
  } catch (e) {
    if (isUnknownAthlete(e)) return c.json({ error: "athlete not found" }, 404);
    throw e;
  }
});

/** GET /notebook/:athleteId/proposals — calendar notes waiting for the athlete's decision. */
notebook.get("/:athleteId/proposals", async (c) => c.json({ proposals: await listProposals(c.req.param("athleteId")) }));

/** POST /notebook/:athleteId/proposals/:eventId/accept */
notebook.post("/:athleteId/proposals/:eventId/accept", async (c) => {
  const parsed = AcceptSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "body must be { kind: 'event'|'constraint', subtype?, unavailable?, summary? }" }, 400);
  const r = await acceptProposal(c.req.param("athleteId"), c.req.param("eventId"), parsed.data);
  if (!r.ok) return c.json({ error: r.reason }, r.reason === "no_such_proposal" ? 404 : 422);
  return c.json(r);
});

/** POST /notebook/:athleteId/proposals/:eventId/decline */
notebook.post("/:athleteId/proposals/:eventId/decline", async (c) => {
  const ok = await declineProposal(c.req.param("athleteId"), c.req.param("eventId"));
  return ok ? c.json({ ok: true }) : c.json({ error: "no_such_proposal" }, 404);
});

export default notebook;
