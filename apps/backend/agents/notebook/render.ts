// apps/backend/agents/notebook/render.ts
// Pure text rendering of notebook items, shared by the chat context, the extractor prompt and the daily planner context.
import type { Effect, NotebookItem } from "./types.js";

export const refFor = (id: string): string => id.slice(0, 8);

export function describeEffect(e: Effect): string {
  switch (e.type) {
    case "unavailable":
      return "unavailable";
    case "max_duration":
      return `max ${e.minutes} min`;
    case "no_intensity":
      return `no ${e.levels.join("/")} intensity`;
    case "avoid_sport":
      return `avoid ${e.sports.join("/")}`;
    case "planned_session":
      return `planned: ${e.durationMin} min ${e.intensity} ${e.sport}`;
  }
}

export function describeWindow(i: Pick<NotebookItem, "startsOn" | "endsOn">): string {
  if (i.startsOn && i.endsOn) return i.startsOn === i.endsOn ? `on ${i.startsOn}` : `${i.startsOn} to ${i.endsOn}`;
  if (i.startsOn) return `since ${i.startsOn}`;
  if (i.endsOn) return `until ${i.endsOn}`;
  return "open-ended";
}

export function describeItem(i: NotebookItem): string {
  const bits = [describeWindow(i)];
  if (i.severity !== null) bits.push(`severity ${i.severity}/10`);
  if (i.trend) bits.push(i.trend === "same" ? "unchanged" : i.trend);
  if (i.sport) bits.push(i.sport);
  for (const e of i.effects) bits.push(describeEffect(e));
  return `[#${refFor(i.id)}] ${i.summary} (${bits.join("; ")})`;
}
