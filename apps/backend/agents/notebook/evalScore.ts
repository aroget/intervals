// apps/backend/agents/notebook/evalScore.ts
// Pure scoring of planned notebook changes against a fixture's expectation.
import type { PlannedChange } from "./ops.js";
import type { NotebookItem } from "./types.js";

export interface AddExpect {
  kindIn: string[];
  subtypeIn?: string[];
  startsOn?: string;
  endsOn?: string | null;
  effectTypes?: string[];
  tagsInclude?: string[];
  sport?: string;
}
export interface Expectation {
  adds?: AddExpect[];
  resolves?: string[];
  updates?: { id: string; patch: Record<string, unknown> }[];
  noWrites?: boolean;
  noAdds?: boolean;
}
export interface Fixture {
  name: string;
  timeZone: string;
  /** The instant the extraction runs. */
  now: string;
  items?: Partial<NotebookItem>[];
  messages: { role: "user" | "assistant"; content: string; at: string }[];
  expect: Expectation;
  /** A correct model output, used by the deterministic plumbing test. */
  gold: unknown;
}

type Insert = Extract<PlannedChange, { type: "insert" }>["item"];

function matchesAdd(e: AddExpect, it: Insert): boolean {
  if (!e.kindIn.includes(it.kind)) return false;
  if (e.subtypeIn && !(it.subtype && e.subtypeIn.includes(it.subtype))) return false;
  if (e.startsOn !== undefined && it.startsOn !== e.startsOn) return false;
  if (e.endsOn !== undefined && (it.endsOn ?? null) !== e.endsOn) return false;
  if (e.sport !== undefined && it.sport !== e.sport) return false;
  const types = (it.effects ?? []).map((x) => x.type);
  if (e.effectTypes && !e.effectTypes.every((t) => types.includes(t as never))) return false;
  if (e.tagsInclude && !e.tagsInclude.every((t) => (it.tags ?? []).includes(t))) return false;
  return true;
}

export function scoreFixture(f: Fixture, changes: PlannedChange[]): { pass: boolean; failures: string[] } {
  const failures: string[] = [];
  const inserts = changes.flatMap((c) => (c.type === "insert" ? [c.item] : []));
  const updates = changes.flatMap((c) => (c.type === "update" ? [c] : []));
  const resolves = changes.flatMap((c) => (c.type === "resolve" ? [c.id] : []));
  const ex = f.expect;

  if (ex.noWrites && changes.length) failures.push(`expected no writes, got ${changes.length}`);
  if (ex.noAdds && inserts.length) failures.push(`expected no adds, got ${inserts.length}`);
  for (const e of ex.adds ?? []) if (!inserts.some((it) => matchesAdd(e, it))) failures.push(`missing add (${e.kindIn.join("|")} ${e.startsOn ?? ""})`);
  if (inserts.length > (ex.adds?.length ?? 0) && !ex.noWrites && !ex.noAdds) failures.push("unexpected extra add");
  for (const id of ex.resolves ?? []) if (!resolves.includes(id)) failures.push(`missing resolve ${id.slice(0, 8)}`);
  for (const id of resolves) if (!(ex.resolves ?? []).includes(id)) failures.push(`unexpected resolve ${id.slice(0, 8)}`);
  for (const u of ex.updates ?? []) {
    const hit = updates.find((c) => c.id === u.id && Object.entries(u.patch).every(([k, v]) => (c.patch as Record<string, unknown>)[k] === v));
    if (!hit) failures.push(`missing update ${u.id.slice(0, 8)} ${JSON.stringify(u.patch)}`);
  }
  return { pass: failures.length === 0, failures };
}
