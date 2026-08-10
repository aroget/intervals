import { Hono } from "hono";
import { runFullDailyCycle } from "../../agents/dailyCycle.js";

const sync = new Hono();

/** POST /sync — trigger a full data sync then re-run today's analysis */
sync.post("/", async (c) => {
  try {
    await runFullDailyCycle();
    return c.json({ success: true });
  } catch (err) {
    return c.json({ error: String(err) }, 500);
  }
});

export default sync;
