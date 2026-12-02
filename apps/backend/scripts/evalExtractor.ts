// apps/backend/scripts/evalExtractor.ts
// Runs the real extractor model against every fixture and prints the pass rate.
// Usage: pnpm eval:extractor   (needs LLM_* env; uses LLM_EXTRACT_MODEL, else LLM_MODEL)
// Exit code 1 when the pass rate is below EXTRACTOR_MIN_PASS (default 0.85).
import "dotenv/config";
import { z } from "zod";
import { structured } from "../agents/llm/adapter.js";
import { FIXTURES, fixtureItems } from "../agents/notebook/evalFixtures.js";
import { scoreFixture } from "../agents/notebook/evalScore.js";
import { extractOps, type ExtractorMessage } from "../agents/notebook/extractor.js";
import { planNotebookOps } from "../agents/notebook/ops.js";
import { todayFor } from "../utils/dates.js";

const Output = z.object({ ops: z.array(z.record(z.string(), z.unknown())).max(10) });
const min = Number(process.env.EXTRACTOR_MIN_PASS ?? "0.85");
console.log(`model: ${process.env.LLM_EXTRACT_MODEL || process.env.LLM_MODEL || "(default)"}`);

let passed = 0;
for (const f of FIXTURES) {
  const items = fixtureItems(f.items);
  const messages: ExtractorMessage[] = f.messages.map((m, i) => ({ seq: i + 1, role: m.role, content: m.content, createdAt: m.at }));
  const now = new Date(f.now);
  try {
    const { ops, athleteMessages } = await extractOps(
      { messages, items, timeZone: f.timeZone, threadId: "99999999-9999-4999-8999-999999999999", now },
      (m) => structured(m, Output, { model: process.env.LLM_EXTRACT_MODEL || undefined, label: "eval" }),
    );
    const planned = planNotebookOps(items, ops, { today: todayFor(f.timeZone, now), actor: "llm", athleteMessages, evidenceMinSeverity: 4 });
    const s = scoreFixture(f, planned.changes.map((c) => c.change));
    const failures = [...s.failures, ...planned.rejected.map((r) => `rejected: ${r.reason}${r.detail ? ` (${r.detail})` : ""}`)];
    if (!failures.length) passed++;
    console.log(`${failures.length ? "FAIL" : "ok  "} ${f.name}${failures.length ? ` — ${failures.join("; ")}` : ""}`);
  } catch (e) {
    console.log(`FAIL ${f.name} — ${String(e).split("\n")[0].slice(0, 160)}`);
  }
}
const rate = passed / FIXTURES.length;
console.log(`\n${passed}/${FIXTURES.length} passed (${(rate * 100).toFixed(0)}%), threshold ${(min * 100).toFixed(0)}%`);
process.exit(rate >= min ? 0 : 1);
