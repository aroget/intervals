// apps/backend/agents/prescriptions/trace.ts
// Pure: a small structured record of why a prescription is what it is (facts, not model reasoning), and its plain-language explanation.
export interface TraceInput {
  at: string;
  source: string;
  intent: string;
  outcome: "inserted" | "updated" | "kept" | "skipped";
  committed: boolean;
  confirmed: boolean;
  readiness: string | null;
  limits: string[];
  applied: { ref: string; summary: string; effects: string[] }[];
  plannedSession: boolean;
  fallbackUsed: boolean;
  adaptedReason: string | null;
  redFlag: "none" | "soft" | "hard";
  model: string | null;
  /** Up to 3 short progression facts (ladder target, FTP check). */
  progress?: string[];
}

export interface DecisionTrace {
  v: 1;
  at: string;
  source: string;
  intent: string;
  outcome: TraceInput["outcome"];
  lock: "none" | "pushed" | "confirmed" | "both";
  readiness: string | null;
  limits: string[];
  notebook: { ref: string; summary: string; effects: string[] }[];
  plannedSession: boolean;
  fallbackUsed: boolean;
  adaptedReason: string | null;
  redFlag: TraceInput["redFlag"];
  model: string | null;
  progress: string[];
}

export function buildTrace(i: TraceInput): DecisionTrace {
  return {
    v: 1, at: i.at, source: i.source, intent: i.intent, outcome: i.outcome,
    lock: i.committed && i.confirmed ? "both" : i.committed ? "pushed" : i.confirmed ? "confirmed" : "none",
    readiness: i.readiness, limits: i.limits,
    notebook: i.applied.map((a) => ({ ref: a.ref, summary: a.summary.slice(0, 80), effects: a.effects })),
    plannedSession: i.plannedSession, fallbackUsed: i.fallbackUsed, adaptedReason: i.adaptedReason, redFlag: i.redFlag, model: i.model,
    progress: (i.progress ?? []).slice(0, 3).map((s) => s.slice(0, 120)),
  };
}

const SOURCE_TEXT: Record<string, string> = {
  daily: "Planned by the daily run.",
  force: "Re-planned by a forced daily run.",
  run: "Re-planned by a manual analysis run.",
  replan: "Planned when your week was re-planned.",
  regenerate: "Regenerated at your request.",
  push: "Saved when you pushed it to Intervals.",
  safety_stop: "Replaced after a symptom you reported in chat.",
};

export function explainTrace(t: DecisionTrace): string[] {
  const out: string[] = [];
  if (t.outcome === "kept" && t.lock === "none") {
    out.push("Kept the existing plan for this day.");
  } else if (t.outcome === "kept") {
    const why = t.lock === "both" ? "it is already pushed to Intervals and confirmed in chat" : t.lock === "confirmed" ? "it is confirmed in chat" : "it is already pushed to Intervals";
    out.push(`Kept your workout as it was: ${why} and today's readiness does not require a change.`);
  } else if (t.source === "safety_stop") {
    out.push(SOURCE_TEXT.safety_stop);
  } else if (t.intent === "safety" && t.adaptedReason) {
    out.push(`Replaced for safety: ${t.adaptedReason}.`);
  } else if (SOURCE_TEXT[t.source]) {
    out.push(SOURCE_TEXT[t.source]);
  }
  if (t.limits.length) out.push(`Limits applied: ${t.limits.join("; ")}.`);
  if (t.notebook.length) out.push(`Based on your notebook: ${t.notebook.map((n) => n.summary).join("; ")}.`);
  for (const line of t.progress ?? []) out.push(`Progression: ${line}.`);
  if (t.plannedSession) out.push("It uses the session you said you wanted.");
  if (t.fallbackUsed) out.push("The coach could not produce a workout within these limits, so a simple, safe session was used instead.");
  if (t.redFlag === "soft") out.push("Your recovery markers are off baseline, so intensity is paused for a couple of days.");
  if (t.redFlag === "hard") out.push("Your recovery markers have stayed off baseline, so intensity is paused until you clear it. Consider talking to a clinician.");
  if (!out.length) out.push("Planned from your readiness and training history.");
  return out;
}
