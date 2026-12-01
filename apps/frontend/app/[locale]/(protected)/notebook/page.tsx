"use client";

import { useState } from "react";
import useSWR from "swr";
import { useTranslations } from "next-intl";
import { API_URL, ATHLETE_ID, fetcher } from "@/lib/api";

type Effect =
  | { type: "unavailable" }
  | { type: "max_duration"; minutes: number }
  | { type: "no_intensity"; levels: string[] }
  | { type: "avoid_sport"; sports: string[] }
  | { type: "planned_session"; sport: string; durationMin: number; intensity: string };

interface Item {
  id: string;
  kind: "constraint" | "health" | "event" | "intent" | "preference";
  summary: string;
  startsOn: string | null;
  endsOn: string | null;
  status: "active" | "resolved" | "expired";
  severity: number | null;
  trend: string | null;
  effects: Effect[];
  subtype: string | null;
  sport: string | null;
  evidence: string | null;
  source: string;
  resolvedAt: string | null;
}
interface Proposal {
  eventId: string;
  category: string;
  name: string;
  startsOn: string;
  endsOn: string;
}

const KINDS: Item["kind"][] = ["health", "constraint", "intent", "event", "preference"];
const ADDABLE: Item["kind"][] = ["constraint", "event", "preference", "health"];

function describeEffect(e: Effect): string {
  switch (e.type) {
    case "unavailable":
      return "Unavailable";
    case "max_duration":
      return `Max ${e.minutes} min`;
    case "no_intensity":
      return `No ${e.levels.join("/")} intensity`;
    case "avoid_sport":
      return `Avoid ${e.sports.join("/")}`;
    case "planned_session":
      return `Planned: ${e.durationMin} min ${e.intensity} ${e.sport}`;
  }
}

function window_(i: Pick<Item, "startsOn" | "endsOn">): string {
  if (i.startsOn && i.endsOn) return i.startsOn === i.endsOn ? i.startsOn : `${i.startsOn} → ${i.endsOn}`;
  if (i.startsOn) return `since ${i.startsOn}`;
  if (i.endsOn) return `until ${i.endsOn}`;
  return "";
}

const inputCls = "w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-text";
const btn = "rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-text hover:border-teal transition-colors disabled:opacity-50";

export default function NotebookPage() {
  const t = useTranslations("notebook");
  const base = `${API_URL}/notebook/${ATHLETE_ID}`;
  const { data, mutate } = useSWR<{ items: Item[] }>(`${base}?all=1`, fetcher, { revalidateOnFocus: false });
  const { data: propData, mutate: mutateProposals } = useSWR<{ proposals: Proposal[] }>(`${base}/proposals`, fetcher, { revalidateOnFocus: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const items = data?.items ?? [];
  const active = items.filter((i) => i.status === "active");
  const cleared = items.filter((i) => i.status !== "active");
  const proposals = propData?.proposals ?? [];

  async function send(url: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const json = await res.json().catch(() => ({}));
      const failed = Array.isArray(json.failed) ? json.failed.length : 0;
      const rejected = Array.isArray(json.rejected) ? json.rejected.length : 0;
      if (!res.ok && res.status !== 207) throw new Error("request failed");
      if (failed || rejected) setError(t("error"));
      await Promise.all([mutate(), mutateProposals()]);
      return !failed && !rejected;
    } catch {
      setError(t("error"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const ops = (o: unknown[]) => send(base, { ops: o });

  return (
    <div className="min-h-screen bg-bg px-4 py-8">
      <div className="max-w-2xl mx-auto space-y-6">
        <header>
          <h1 className="text-xl font-bold text-text">{t("title")}</h1>
          <p className="text-sm text-muted mt-1">{t("subtitle")}</p>
        </header>

        {error && <p className="text-sm text-orange">{error}</p>}

        {proposals.length > 0 && (
          <section className="rounded-xl border border-border p-4 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-widest text-muted">{t("proposalsTitle")}</h2>
            <p className="text-xs text-muted">{t("proposalsHint")}</p>
            {proposals.map((p) => (
              <ProposalCard key={p.eventId} p={p} busy={busy} t={t} onAccept={(choice) => send(`${base}/proposals/${p.eventId}/accept`, choice)} onDecline={() => send(`${base}/proposals/${p.eventId}/decline`)} />
            ))}
          </section>
        )}

        {active.length === 0 && <p className="text-sm text-muted">{t("empty")}</p>}

        {KINDS.map((kind) => {
          const list = active.filter((i) => i.kind === kind);
          if (!list.length) return null;
          return (
            <section key={kind} className="space-y-2">
              <h2 className="text-xs font-semibold uppercase tracking-widest text-muted">{t(`sections.${kind}`)}</h2>
              {list.map((i) =>
                editing === i.id ? (
                  <EditCard key={i.id} item={i} busy={busy} t={t} onCancel={() => setEditing(null)} onSave={async (patch) => { if (await ops([{ op: "update", id: i.id, patch }])) setEditing(null); }} />
                ) : (
                  <article key={i.id} className="rounded-xl border border-border p-4 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm font-semibold text-text">{i.summary}</p>
                      <span className="shrink-0 text-[10px] uppercase tracking-wider text-muted">{t(`source.${i.source}` as never)}</span>
                    </div>
                    <p className="text-xs text-muted">
                      {[window_(i), i.severity !== null ? `severity ${i.severity}/10` : "", i.trend && i.trend !== "same" ? i.trend : "", ...i.effects.map(describeEffect)].filter(Boolean).join(" · ")}
                    </p>
                    {i.evidence && <p className="text-xs text-muted italic">{t("quote")}: “{i.evidence}”</p>}
                    <div className="flex gap-2 pt-1">
                      <button className={btn} disabled={busy} onClick={() => setEditing(i.id)}>{t("edit")}</button>
                      <button className={btn} disabled={busy} onClick={() => ops([{ op: "resolve", id: i.id }])}>{t("resolve")}</button>
                    </div>
                  </article>
                ),
              )}
            </section>
          );
        })}

        <AddForm busy={busy} t={t} onAdd={(item) => ops([{ op: "add", item: { ...item, source: "ui" } }])} />

        <div>
          <button className={btn} disabled={busy} onClick={() => send(`${base}/sync-calendar`)}>{busy ? t("refreshing") : t("refresh")}</button>
        </div>

        {cleared.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-xs font-semibold uppercase tracking-widest text-muted">{t("recentlyCleared")} ({cleared.length})</summary>
            <ul className="mt-2 space-y-1">
              {cleared.map((i) => (
                <li key={i.id} className="text-xs text-muted">{i.summary} <span className="opacity-70">({i.status}{i.resolvedAt ? ` ${i.resolvedAt.slice(0, 10)}` : ""})</span></li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}

type T = ReturnType<typeof useTranslations>;

function EditCard({ item, busy, t, onSave, onCancel }: { item: Item; busy: boolean; t: T; onSave: (patch: Record<string, unknown>) => void; onCancel: () => void }) {
  const [summary, setSummary] = useState(item.summary);
  const [startsOn, setStartsOn] = useState(item.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(item.endsOn ?? "");
  return (
    <article className="rounded-xl border border-teal p-4 space-y-2">
      <input className={inputCls} value={summary} maxLength={280} onChange={(e) => setSummary(e.target.value)} />
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-muted">{t("from")}<input type="date" className={inputCls} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></label>
        <label className="text-xs text-muted">{t("to")}<input type="date" className={inputCls} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></label>
      </div>
      <div className="flex gap-2">
        <button className={btn} disabled={busy || !summary.trim()} onClick={() => onSave({ summary: summary.trim(), startsOn: startsOn || null, endsOn: endsOn || null })}>{t("save")}</button>
        <button className={btn} disabled={busy} onClick={onCancel}>{t("cancel")}</button>
      </div>
    </article>
  );
}

function AddForm({ busy, t, onAdd }: { busy: boolean; t: T; onAdd: (item: Record<string, unknown>) => void }) {
  const [summary, setSummary] = useState("");
  const [kind, setKind] = useState<Item["kind"]>("constraint");
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  return (
    <section className="rounded-xl border border-border p-4 space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-widest text-muted">{t("addTitle")}</h2>
      <input className={inputCls} placeholder={t("summary")} value={summary} maxLength={280} onChange={(e) => setSummary(e.target.value)} />
      <div className="grid grid-cols-3 gap-2">
        <label className="text-xs text-muted">{t("kind")}
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as Item["kind"])}>
            {ADDABLE.map((k) => <option key={k} value={k}>{t(`sections.${k}`)}</option>)}
          </select>
        </label>
        <label className="text-xs text-muted">{t("from")}<input type="date" className={inputCls} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></label>
        <label className="text-xs text-muted">{t("to")}<input type="date" className={inputCls} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></label>
      </div>
      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={unavailable} onChange={(e) => setUnavailable(e.target.checked)} />{t("unavailable")}</label>
      <button
        className={btn}
        disabled={busy || !summary.trim()}
        onClick={() => {
          onAdd({ kind, summary: summary.trim(), startsOn: startsOn || null, endsOn: endsOn || null, effects: unavailable ? [{ type: "unavailable" }] : [] });
          setSummary(""); setStartsOn(""); setEndsOn(""); setUnavailable(false);
        }}
      >{t("add")}</button>
    </section>
  );
}

function ProposalCard({ p, busy, t, onAccept, onDecline }: { p: Proposal; busy: boolean; t: T; onAccept: (choice: Record<string, unknown>) => void; onDecline: () => void }) {
  const [kind, setKind] = useState<"event" | "constraint">("constraint");
  const [unavailable, setUnavailable] = useState(false);
  return (
    <div className="rounded-lg bg-bg p-3 space-y-2">
      <p className="text-sm font-semibold text-text">{p.name} <span className="text-xs font-normal text-muted">{p.startsOn === p.endsOn ? p.startsOn : `${p.startsOn} → ${p.endsOn}`}</span></p>
      <div className="flex flex-wrap items-center gap-3">
        <select className="rounded-lg border border-border bg-bg px-2 py-1 text-xs text-text" value={kind} onChange={(e) => setKind(e.target.value as "event" | "constraint")}>
          <option value="constraint">{t("sections.constraint")}</option>
          <option value="event">{t("sections.event")}</option>
        </select>
        <label className="flex items-center gap-1 text-xs text-muted"><input type="checkbox" checked={unavailable} onChange={(e) => setUnavailable(e.target.checked)} />{t("unavailable")}</label>
        <button className={btn} disabled={busy} onClick={() => onAccept({ kind, unavailable })}>{t("accept")}</button>
        <button className={btn} disabled={busy} onClick={onDecline}>{t("decline")}</button>
      </div>
    </div>
  );
}
