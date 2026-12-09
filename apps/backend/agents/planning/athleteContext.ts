// apps/backend/agents/planning/athleteContext.ts
// Glue: everything the planner needs about the athlete for one date — hard limits, the notebook, the planned session, the chat tail.
import { renderNotebookBlock } from "../chat/notebookContext.js";
import { composeDayContext, type DayContext } from "../prescriptions/dayContext.js";
import type { Readiness } from "../prescriptions/constraints.js";
import { loadEffectThresholds, loadPlanningNotebook } from "../notebook/store.js";
import { redFlagFromItems, type Tier } from "../safety/redFlags.js";
import { buildProgressContext } from "../progression/progressData.js";
import { ftpTestSection } from "../progression/progressContext.js";
import { addDays } from "../../utils/dates.js";
import { loadChatTail } from "./chatTail.js";

export interface AthleteDayContext extends DayContext {
  contextText: string;
  /** Tier implied by the active notebook's red-flag tags (for the decision trace). */
  redFlag: Tier;
  /** Up to 3 short progression facts for the decision trace (advisory; empty when unavailable). */
  progressTrace: string[];
  plannedRequest: { sport: string; durationMin: number; notes: string } | null;
}

export async function buildAthleteContext(athleteId: string, date: string, readiness: Readiness, todayMaxMin: number): Promise<AthleteDayContext> {
  // FAIL CLOSED: a notebook/threshold read error must propagate. Silently planning without the notebook would drop every
  // limit (including a hard chest-pain stop). Only the chat tail is optional context.
  const [th, tail] = await Promise.all([loadEffectThresholds(athleteId), loadChatTail(athleteId).catch(() => null)]);
  // Recently resolved/expired items only feed the effects (illness return ramp); everything shown or counted uses active items.
  const all = await loadPlanningNotebook(athleteId, date, th);
  const items = all.filter((i) => i.status === "active");
  const day = composeDayContext(all, th, date, readiness, todayMaxMin);
  const sections: string[] = [];
  if (day.limits.length) sections.push(`HARD LIMITS TODAY (a workout that breaks any of these is rejected and replaced):\n${day.limits.map((l) => `- ${l}`).join("\n")}`);
  if (day.planned) sections.push(`THE ATHLETE PLANNED THIS SESSION FOR TODAY: ${day.planned.durationMin} min ${day.planned.intensity} ${day.planned.sport}. Use it as the session unless it conflicts with a hard limit.`);
  // A test the athlete scheduled (intent tagged ftp_test): the one exception to the recovery-week rule; limits still win.
  const tests = items.filter((it) => it.tags?.includes("ftp_test") && it.startsOn);
  sections.push(
    ...ftpTestSection({
      testToday: tests.some((it) => it.startsOn === date),
      testTomorrow: tests.some((it) => it.startsOn === addDays(date, 1)),
      yesterdayWasTest: tests.some((it) => it.startsOn === addDays(date, -1)),
    }),
  );
  if (items.length) sections.push(renderNotebookBlock(items, "ATHLETE NOTEBOOK (current facts the athlete has shared — respect them when prescribing):"));
  // Advisory only: progression targets, FTP check, goal realism, adherence. Never allowed to break planning.
  const progress = await buildProgressContext(athleteId, date).catch(() => ({ sections: [] as string[], traceLines: [] as string[] }));
  sections.push(...progress.sections);
  if (tail) sections.push(tail);
  return {
    ...day,
    redFlag: redFlagFromItems(items, date),
    progressTrace: progress.traceLines,
    contextText: sections.join("\n\n"),
    plannedRequest: day.planned
      ? { sport: day.planned.sport, durationMin: day.planned.durationMin, notes: `Planned by the athlete: ${day.planned.intensity} intensity. Do not exceed it.` }
      : null,
  };
}
