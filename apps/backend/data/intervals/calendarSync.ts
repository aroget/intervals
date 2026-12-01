// apps/backend/data/intervals/calendarSync.ts
// Glue: fetch the Intervals calendar, plan the sync (pure), apply it through the notebook write path, persist links.
import { applyNotebookOps } from "../../agents/notebook/store.js";
import type { NewNotebookItem } from "../../agents/notebook/types.js";
import { db } from "../../db/client.js";
import { loadProfile } from "../../db/loaders.js";
import { addDays, todayFor } from "../../utils/dates.js";
import { fetchEvents, type IntervalsCalendarEvent } from "./client.js";
import { eventDates, eventFingerprint, planCalendarSync, proposalToItem, type EventLink, type EventMeta, type LinkState } from "./calendarIngest.js";

const PROVIDER = "intervals";

function fromLinkRow(r: Record<string, unknown>): EventLink {
  return {
    providerEventId: String(r.provider_event_id), category: String(r.category), state: r.state as LinkState,
    notebookId: (r.notebook_id as string | null) ?? null, fingerprint: String(r.fingerprint), meta: (r.meta as EventMeta) ?? { name: "", startsOn: "", endsOn: "" },
  };
}

async function loadLinks(athleteId: string): Promise<EventLink[]> {
  const { data, error } = await db.from("calendar_event_links").select("*").eq("athlete_id", athleteId).eq("provider", PROVIDER);
  if (error) throw new Error(`calendar links: ${error.message}`);
  return (data ?? []).map(fromLinkRow);
}

async function loadIgnoreNames(athleteId: string): Promise<string[]> {
  const { data, error } = await db.from("athlete_settings").select("calendar_ignore_names").eq("athlete_id", athleteId).maybeSingle();
  if (error) {
    console.warn("[calendar] ignore list unavailable:", error.message);
    return [];
  }
  return (data?.calendar_ignore_names as string[] | null) ?? [];
}

async function upsertLink(athleteId: string, e: IntervalsCalendarEvent, state: LinkState, notebookId: string | null): Promise<void> {
  const { error } = await db.from("calendar_event_links").upsert(
    {
      athlete_id: athleteId, provider: PROVIDER, provider_event_id: String(e.id), category: e.category, state, notebook_id: notebookId,
      fingerprint: eventFingerprint(e), meta: { name: e.name ?? "", ...eventDates(e) }, updated_at: new Date().toISOString(),
    },
    { onConflict: "athlete_id,provider,provider_event_id" },
  );
  if (error) throw new Error(`calendar link upsert: ${error.message}`);
}

async function deleteLink(athleteId: string, providerEventId: string): Promise<void> {
  const { error } = await db.from("calendar_event_links").delete().eq("athlete_id", athleteId).eq("provider", PROVIDER).eq("provider_event_id", providerEventId);
  if (error) throw new Error(`calendar link delete: ${error.message}`);
}

export async function syncCalendar(
  athleteId: string,
  now: Date = new Date(),
): Promise<{ ingested: number; updated: number; resolved: number; proposed: number }> {
  const profile = await loadProfile(athleteId);
  const today = todayFor(profile.timezone ?? "UTC", now);
  const window = { from: addDays(today, -14), to: addDays(today, 365) };
  const [events, links, ignoreNames] = await Promise.all([fetchEvents(window.from, window.to), loadLinks(athleteId), loadIgnoreNames(athleteId)]);
  const plan = planCalendarSync(events, links, today, ignoreNames, window);
  const counts = { ingested: 0, updated: 0, resolved: 0, proposed: 0 };
  const opts = { actor: "athlete_ui" as const, today };

  if (plan.ingest.length) {
    const r = await applyNotebookOps(athleteId, plan.ingest.map((i) => ({ op: "add", item: i.item })), opts);
    const idByIndex = new Map<number, string>(r.applied.map((a) => [a.index, a.id]));
    for (const rej of r.rejected) if (rej.reason === "duplicate" && rej.existingId) idByIndex.set(rej.index, rej.existingId);
    for (const [index, { event }] of plan.ingest.entries()) {
      const id = idByIndex.get(index);
      if (!id) continue; // rejected (e.g. dates out of range) or failed: retried on the next sync
      await upsertLink(athleteId, event, "ingested", id);
      counts.ingested++;
    }
  }

  const updatable = plan.updates.filter((u) => u.link.notebookId);
  if (updatable.length) {
    const r = await applyNotebookOps(athleteId, updatable.map((u) => ({ op: "update", id: u.link.notebookId, patch: u.patch })), opts);
    const done = new Set([...r.applied.map((a) => a.index), ...r.rejected.filter((x) => x.reason === "not_active").map((x) => x.index)]);
    for (const [index, u] of updatable.entries()) {
      if (!done.has(index)) continue;
      await upsertLink(athleteId, u.event, "ingested", u.link.notebookId);
      counts.updated++;
    }
  }

  const resolvable = plan.resolves.filter((x) => x.link.notebookId);
  // A link whose item could not be resolved (a failed write) is kept, so the next sync retries instead of orphaning the item.
  const settled = new Set<string>(plan.resolves.filter((x) => !x.link.notebookId).map((x) => x.link.providerEventId));
  if (resolvable.length) {
    // The athlete deleted their own marker in Intervals: that is an athlete action, so no evidence quote is required.
    const r = await applyNotebookOps(athleteId, resolvable.map((x) => ({ op: "resolve", id: x.link.notebookId })), opts);
    const done = new Set([...r.applied.map((a) => a.index), ...r.rejected.filter((x) => x.reason === "not_active").map((x) => x.index)]);
    for (const [index, x] of resolvable.entries()) if (done.has(index)) settled.add(x.link.providerEventId);
  }
  for (const { link } of plan.resolves) {
    if (!settled.has(link.providerEventId)) continue;
    await deleteLink(athleteId, link.providerEventId);
    counts.resolved++;
  }

  for (const { event } of plan.proposals) {
    await upsertLink(athleteId, event, "proposed", null);
    counts.proposed++;
  }
  for (const { link } of plan.dropProposals) await deleteLink(athleteId, link.providerEventId);
  return counts;
}

export async function listProposals(athleteId: string): Promise<{ eventId: string; category: string; name: string; startsOn: string; endsOn: string }[]> {
  const links = (await loadLinks(athleteId)).filter((l) => l.state === "proposed");
  return links.map((l) => ({ eventId: l.providerEventId, category: l.category, ...l.meta })).sort((a, b) => a.startsOn.localeCompare(b.startsOn));
}

export async function acceptProposal(
  athleteId: string,
  eventId: string,
  choice: { kind: "event" | "constraint"; subtype?: NewNotebookItem["subtype"]; unavailable?: boolean; summary?: string },
): Promise<{ ok: boolean; reason?: string; notebookId?: string }> {
  const link = (await loadLinks(athleteId)).find((l) => l.providerEventId === eventId && l.state === "proposed");
  if (!link) return { ok: false, reason: "no_such_proposal" };
  const r = await applyNotebookOps(athleteId, [{ op: "add", item: proposalToItem(link.meta, choice) }], { actor: "athlete_ui" });
  const notebookId = r.applied[0]?.id ?? r.rejected.find((x) => x.reason === "duplicate")?.existingId;
  if (!notebookId) return { ok: false, reason: r.rejected[0]?.reason ?? "failed" };
  const { error } = await db
    .from("calendar_event_links")
    .update({ state: "ingested", notebook_id: notebookId, updated_at: new Date().toISOString() })
    .eq("athlete_id", athleteId).eq("provider", PROVIDER).eq("provider_event_id", eventId);
  if (error) throw new Error(`calendar link update: ${error.message}`);
  return { ok: true, notebookId };
}

export async function declineProposal(athleteId: string, eventId: string): Promise<boolean> {
  const { data, error } = await db
    .from("calendar_event_links")
    .update({ state: "declined", updated_at: new Date().toISOString() })
    .eq("athlete_id", athleteId).eq("provider", PROVIDER).eq("provider_event_id", eventId).eq("state", "proposed")
    .select("provider_event_id");
  if (error) throw new Error(`calendar link decline: ${error.message}`);
  return (data?.length ?? 0) > 0;
}
