import { describe, it, expect } from "vitest";
import { FIXTURES, fixtureItems } from "./evalFixtures.js";
import { extractOps, type ExtractorMessage } from "./extractor.js";
import { scoreFixture } from "./evalScore.js";
import { planNotebookOps } from "./ops.js";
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
