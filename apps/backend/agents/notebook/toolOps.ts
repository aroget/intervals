// apps/backend/agents/notebook/toolOps.ts
// Pure: turn the chat tool's flat input into NotebookOp objects (validated later by planNotebookOps).
import type { NotebookItem } from "./types.js";

export interface ToolOpInput {
  op: "add" | "update" | "resolve";
  /** 8-char id from the notebook block, for update/resolve. */
  ref?: string;
  kind?: string;
  summary?: string;
  startsOn?: string | null;
  endsOn?: string | null;
  subtype?: string | null;
  severity?: number | null;
  sport?: string | null;
  trend?: string | null;
  tags?: string[];
  effects?: unknown[];
  priority?: number;
  evidence?: string | null;
}

const clean = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export function resolveRef(ref: string | undefined, items: Pick<NotebookItem, "id">[]): string | null {
  const r = (ref ?? "").replace(/^#/, "").trim().toLowerCase();
  if (r.length < 6) return null;
  const hits = items.filter((i) => i.id.toLowerCase().startsWith(r));
  return hits.length === 1 ? hits[0].id : null;
}

export function toNotebookOps(
  raw: ToolOpInput[],
  items: Pick<NotebookItem, "id">[],
  meta: { threadId: string; messageAt: string },
): { ops: unknown[]; badRefs: number[] } {
  const badRefs: number[] = [];
  const ops = raw.map((r, index) => {
    if (r.op === "add") {
      return {
        op: "add",
        item: clean({
          kind: r.kind, summary: r.summary, startsOn: r.startsOn, endsOn: r.endsOn, subtype: r.subtype, severity: r.severity,
          sport: r.sport, trend: r.trend, tags: r.tags, effects: r.effects, priority: r.priority, evidence: r.evidence,
          source: "chat", sourceThreadId: meta.threadId, sourceMessageAt: meta.messageAt,
        }),
      };
    }
    const id = resolveRef(r.ref, items);
    if (!id) {
      badRefs.push(index);
      return { op: r.op, id: "unresolved-ref" }; // fails schema validation, keeping indices aligned
    }
    if (r.op === "update") {
      return {
        op: "update",
        id,
        patch: clean({
          summary: r.summary, startsOn: r.startsOn, endsOn: r.endsOn, priority: r.priority, effects: r.effects, tags: r.tags,
          severity: r.severity, trend: r.trend, evidence: r.evidence,
        }),
      };
    }
    return { op: "resolve", id, evidence: r.evidence ?? undefined };
  });
  return { ops, badRefs };
}
