// apps/backend/agents/notebook/mapper.ts
import type { NewNotebookItem, NotebookItem, NotebookItemPatch } from "./types.js";

export function toNotebookRow(athleteId: string, item: NewNotebookItem): Record<string, unknown> {
  return {
    athlete_id: athleteId,
    kind: item.kind,
    summary: item.summary,
    starts_on: item.startsOn ?? null,
    ends_on: item.endsOn ?? null,
    status: "active",
    priority: item.priority,
    effects: item.effects,
    tags: item.tags,
    subtype: item.subtype ?? null,
    severity: item.severity ?? null,
    sport: item.sport ?? null,
    trend: item.trend ?? null,
    evidence: item.evidence ?? null,
    source: item.source,
    source_thread_id: item.sourceThreadId ?? null,
    source_message_at: item.sourceMessageAt ?? null,
  };
}

const PATCH_COLUMNS: Record<keyof NotebookItemPatch, string> = {
  summary: "summary",
  startsOn: "starts_on",
  endsOn: "ends_on",
  priority: "priority",
  effects: "effects",
  tags: "tags",
  severity: "severity",
  trend: "trend",
  evidence: "evidence",
};

export function toNotebookPatchRow(patch: NotebookItemPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, col] of Object.entries(PATCH_COLUMNS) as [keyof NotebookItemPatch, string][]) {
    if (patch[k] !== undefined) out[col] = patch[k];
  }
  return out;
}

export function fromNotebookRow(r: Record<string, unknown>): NotebookItem {
  return {
    id: r.id as string,
    athleteId: r.athlete_id as string,
    kind: r.kind as NotebookItem["kind"],
    summary: r.summary as string,
    startsOn: (r.starts_on as string | null) ?? null,
    endsOn: (r.ends_on as string | null) ?? null,
    status: r.status as NotebookItem["status"],
    resolvedAt: (r.resolved_at as string | null) ?? null,
    priority: (r.priority as number | null) ?? 0,
    effects: (r.effects as NotebookItem["effects"] | null) ?? [],
    tags: (r.tags as string[] | null) ?? [],
    subtype: (r.subtype as NotebookItem["subtype"]) ?? null,
    severity: (r.severity as number | null) ?? null,
    sport: (r.sport as NotebookItem["sport"]) ?? null,
    trend: (r.trend as NotebookItem["trend"]) ?? null,
    evidence: (r.evidence as string | null) ?? null,
    source: ((r.source as NotebookItem["source"] | undefined) ?? "chat"),
    sourceThreadId: (r.source_thread_id as string | null) ?? null,
    sourceMessageAt: (r.source_message_at as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}
