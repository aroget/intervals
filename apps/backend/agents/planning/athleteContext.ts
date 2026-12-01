// apps/backend/agents/planning/athleteContext.ts
// Glue: everything the planner needs about the athlete for one date — hard limits, the notebook, the planned session, the chat tail.
import { renderNotebookBlock } from "../chat/notebookContext.js";
import { composeDayContext, type DayContext } from "../prescriptions/dayContext.js";
import type { Readiness } from "../prescriptions/constraints.js";
import { loadEffectThresholds, loadNotebook } from "../notebook/store.js";
import { redFlagFromItems, type Tier } from "../safety/redFlags.js";
import { loadChatTail } from "./chatTail.js";

export interface AthleteDayContext extends DayContext {
  contextText: string;
  /** Tier implied by the active notebook's red-flag tags (for the decision trace). */
  redFlag: Tier;
  plannedRequest: { sport: string; durationMin: number; notes: string } | null;
}

export async function buildAthleteContext(athleteId: string, date: string, readiness: Readiness, todayMaxMin: number): Promise<AthleteDayContext> {
  const [items, th, tail] = await Promise.all([
    loadNotebook(athleteId).catch(() => []),
    loadEffectThresholds(athleteId),
    loadChatTail(athleteId).catch(() => null),
  ]);
  const day = composeDayContext(items, th, date, readiness, todayMaxMin);
  const sections: string[] = [];
  if (day.limits.length) sections.push(`HARD LIMITS TODAY (a workout that breaks any of these is rejected and replaced):\n${day.limits.map((l) => `- ${l}`).join("\n")}`);
  if (day.planned) sections.push(`THE ATHLETE PLANNED THIS SESSION FOR TODAY: ${day.planned.durationMin} min ${day.planned.intensity} ${day.planned.sport}. Use it as the session unless it conflicts with a hard limit.`);
  if (items.length) sections.push(renderNotebookBlock(items, "ATHLETE NOTEBOOK (current facts the athlete has shared — respect them when prescribing):"));
  if (tail) sections.push(tail);
  return {
    ...day,
    redFlag: redFlagFromItems(items),
    contextText: sections.join("\n\n"),
    plannedRequest: day.planned
      ? { sport: day.planned.sport, durationMin: day.planned.durationMin, notes: `Planned by the athlete: ${day.planned.intensity} intensity. Do not exceed it.` }
      : null,
  };
}
