import { describe, it, expect } from "vitest";
import { FIXTURES, KNEE, FLU, fixtureItems } from "./evalFixtures.js";
import { extractOps, type ExtractorMessage } from "./extractor.js";
import { scoreFixture } from "./evalScore.js";
import { planNotebookOps } from "./ops.js";
import type { NotebookItem } from "./types.js";
import { todayFor } from "../../utils/dates.js";

const THREAD = "99999999-9999-4999-8999-999999999999";

describe("extractor fixtures: the gold output survives parsing, ref mapping and every safety gate", () => {
  it("has at least 15 transcripts", () => expect(FIXTURES.length).toBeGreaterThanOrEqual(15));
  for (const f of FIXTURES) {
    it(f.name, async () => {
      const items = fixtureItems(f.items);
      const messages: ExtractorMessage[] = f.messages.map((m, i) => ({ seq: i + 1, role: m.role, content: m.content, createdAt: m.at }));
      const now = new Date(f.now);
      const { ops, athleteMessages } = await extractOps({ messages, items, timeZone: f.timeZone, threadId: THREAD, now }, async () => f.gold);
      const planned = planNotebookOps(items, ops, { today: todayFor(f.timeZone, now), actor: "llm", athleteMessages, evidenceMinSeverity: 4 });
      expect(planned.rejected).toEqual([]);
      const score = scoreFixture(f, planned.changes.map((c) => c.change));
      expect(score.failures).toEqual([]);
    });
  }
});

describe("extractor gates reject unsafe gold-looking ops", () => {
  const run = async (items: Partial<NotebookItem>[], messages: { role: "user" | "assistant"; content: string }[], gold: unknown) => {
    const msgs: ExtractorMessage[] = messages.map((m, i) => ({ seq: i + 1, role: m.role, content: m.content, createdAt: "2026-12-01T10:00:00Z" }));
    const now = new Date("2026-12-01T10:05:00Z");
    const its = fixtureItems(items);
    const { ops, athleteMessages } = await extractOps({ messages: msgs, items: its, timeZone: "Europe/Berlin", threadId: THREAD, now }, async () => gold as never);
    return planNotebookOps(its, ops, { today: "2026-12-01", actor: "llm", athleteMessages, evidenceMinSeverity: 4 });
  };
  it("a coach-only suggestion cannot resolve the knee", async () => {
    const r = await run([KNEE], [{ role: "assistant", content: "Your knee sounds fine now, let's drop the restriction." }, { role: "user", content: "ok" }],
      { ops: [{ op: "resolve", ref: "#aaaaaaaa", evidence: "Your knee sounds fine now" }] });
    expect(r.rejected.map((x) => x.reason)).toEqual(["evidence_required"]);
  });
  it("an off-item quote cannot resolve the knee", async () => {
    const r = await run([KNEE], [{ role: "user", content: "No pain in my shoulder today, all good." }], { ops: [{ op: "resolve", ref: "#aaaaaaaa", evidence: "No pain in my shoulder today" }] });
    expect(r.rejected.map((x) => x.reason)).toEqual(["evidence_required"]);
  });
  it("a downgrade without evidence is rejected", async () => {
    const r = await run([FLU], [{ role: "user", content: "Feeling a bit better." }], { ops: [{ op: "update", ref: "#dddddddd", patch: { severity: 1 } }] });
    expect(r.rejected.map((x) => x.reason)).toEqual(["evidence_required"]);
  });
});
