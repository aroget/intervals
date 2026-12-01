// apps/backend/agents/notebook/types.ts
import { z } from "zod";
import { isIsoDate } from "../../utils/dates.js";

export const NOTEBOOK_KINDS = ["constraint", "health", "event", "intent", "preference"] as const;
export const INTERRUPTION_SUBTYPES = ["pain", "illness", "travel", "work_family", "equipment_weather", "cycle", "other"] as const;
export const NOTEBOOK_STATUSES = ["active", "resolved", "expired"] as const;
export const NOTEBOOK_SOURCES = ["chat", "ui", "extractor", "intervals_calendar", "system"] as const;
export const RESTRICTABLE_INTENSITIES = ["moderate", "hard"] as const;
export const PRESCRIPTION_INTENSITIES = ["easy", "moderate", "hard"] as const;
const SPORTS = ["bike", "run", "swim", "strength", "other"] as const;

export const EffectSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("unavailable") }),
  z.object({ type: z.literal("max_duration"), minutes: z.number().int().min(0).max(600) }),
  z.object({ type: z.literal("no_intensity"), levels: z.array(z.enum(RESTRICTABLE_INTENSITIES)).min(1) }),
  z.object({ type: z.literal("avoid_sport"), sports: z.array(z.enum(SPORTS)).min(1) }),
  z.object({
    type: z.literal("planned_session"),
    sport: z.enum(SPORTS),
    durationMin: z.number().int().min(1).max(600),
    intensity: z.enum(PRESCRIPTION_INTENSITIES),
  }),
]);
export type Effect = z.infer<typeof EffectSchema>;

const isoDate = z.string().refine(isIsoDate, "must be a real YYYY-MM-DD date");
const summary = z.string().trim().min(1).max(280);

const itemFields = {
  kind: z.enum(NOTEBOOK_KINDS),
  summary,
  startsOn: isoDate.nullable().optional(),
  endsOn: isoDate.nullable().optional(),
  priority: z.number().int().min(0).max(10).default(0),
  effects: z.array(EffectSchema).max(8).default([]),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  subtype: z.enum(INTERRUPTION_SUBTYPES).nullable().optional(),
  severity: z.number().int().min(0).max(10).nullable().optional(),
  sport: z.enum(SPORTS).nullable().optional(),
  trend: z.enum(["better", "same", "worse"]).nullable().optional(),
  evidence: z.string().trim().max(500).nullable().optional(),
  source: z.enum(NOTEBOOK_SOURCES).default("chat"),
  sourceThreadId: z.string().uuid().nullable().optional(),
  sourceMessageAt: z.iso.datetime({ offset: true }).nullable().optional(),
};
export const NewItemSchema = z.object(itemFields);
export type NewNotebookItem = z.infer<typeof NewItemSchema>;

export const ItemPatchSchema = z
  .object({
    summary,
    startsOn: isoDate.nullable(),
    endsOn: isoDate.nullable(),
    // No .default() here: zod 4 applies defaults under .partial(), which would inject keys into every patch.
    priority: z.number().int().min(0).max(10),
    effects: z.array(EffectSchema).max(8),
    tags: z.array(z.string().trim().min(1).max(40)).max(10),
    severity: z.number().int().min(0).max(10).nullable(),
    trend: z.enum(["better", "same", "worse"]).nullable(),
    evidence: itemFields.evidence,
  })
  .partial();
export type NotebookItemPatch = z.infer<typeof ItemPatchSchema>;

export const NotebookOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), item: NewItemSchema }),
  z.object({
    op: z.literal("update"),
    id: z.string().uuid(),
    patch: ItemPatchSchema.refine((p) => Object.keys(p).length > 0, "patch must change something"),
  }),
  z.object({ op: z.literal("resolve"), id: z.string().uuid(), evidence: z.string().trim().max(500).optional() }),
]);
export type NotebookOp = z.infer<typeof NotebookOpSchema>;

export interface NotebookItem {
  id: string;
  athleteId: string;
  kind: (typeof NOTEBOOK_KINDS)[number];
  summary: string;
  startsOn: string | null;
  endsOn: string | null;
  status: (typeof NOTEBOOK_STATUSES)[number];
  resolvedAt: string | null;
  priority: number;
  effects: Effect[];
  tags: string[];
  subtype: (typeof INTERRUPTION_SUBTYPES)[number] | null;
  severity: number | null;
  sport: (typeof SPORTS)[number] | null;
  trend: "better" | "same" | "worse" | null;
  evidence: string | null;
  source: (typeof NOTEBOOK_SOURCES)[number];
  sourceThreadId: string | null;
  sourceMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
}
