// apps/backend/agents/chat/notebookContext.ts
// Pure: the notebook block placed in the volatile system message (it changes after any turn, so it must not sit in the cached prefix).
import { describeItem } from "../notebook/render.js";
import type { NotebookItem } from "../notebook/types.js";

const DEFAULT_HEADER =
  "ATHLETE NOTEBOOK (what you currently know about the athlete; use the [#ref] with recordAthleteFact to update or resolve an item):";

const isHealth = (i: NotebookItem) => i.kind === "health" || i.subtype === "pain" || i.subtype === "illness";

export function renderNotebookBlock(items: NotebookItem[], header: string = DEFAULT_HEADER): string {
  const active = items.filter((i) => i.status === "active");
  const sections: [string, NotebookItem[]][] = [
    ["ACTIVE HEALTH", active.filter(isHealth)],
    ["CONSTRAINTS", active.filter((i) => !isHealth(i) && i.kind === "constraint")],
    ["PLANNED SESSIONS", active.filter((i) => !isHealth(i) && i.kind === "intent")],
    ["EVENTS", active.filter((i) => !isHealth(i) && i.kind === "event")],
    ["PREFERENCES", active.filter((i) => !isHealth(i) && i.kind === "preference")],
  ];
  const lines = [header];
  let any = false;
  for (const [title, list] of sections) {
    if (!list.length) continue;
    any = true;
    lines.push(`${title}:`, ...list.map((i) => `- ${describeItem(i)}`));
  }
  if (!any) lines.push("Nothing recorded yet.");
  return lines.join("\n");
}
