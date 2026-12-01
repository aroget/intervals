// apps/backend/api/routes/notebook.ts
import { Hono } from "hono";
import { z } from "zod";
import { applyNotebookOps, loadNotebook } from "../../agents/notebook/store.js";
import { addDays, todayFor } from "../../utils/dates.js";
import { loadProfile } from "../../db/loaders.js";

const notebook = new Hono();

const BodySchema = z.object({ ops: z.array(z.unknown()).min(1).max(20) });

/** GET /notebook/:athleteId[?all=1] — active items (plus items changed in the last 30 days with ?all=1). */
notebook.get("/:athleteId", async (c) => {
  const athleteId = c.req.param("athleteId");
  let includeInactiveSince: string | undefined;
  if (c.req.query("all") === "1") {
    const profile = await loadProfile(athleteId);
    includeInactiveSince = addDays(todayFor(profile.timezone ?? "UTC", new Date()), -30);
  }
  return c.json({ items: await loadNotebook(athleteId, { includeInactiveSince }) });
});

/** POST /notebook/:athleteId — body { ops: NotebookOp[] }; the athlete is the actor (UI). */
notebook.post("/:athleteId", async (c) => {
  const parsed = BodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "body must be { ops: [...] } with 1–20 ops" }, 400);
  const result = await applyNotebookOps(c.req.param("athleteId"), parsed.data.ops, { actor: "athlete_ui" });
  return c.json(result);
});

export default notebook;
