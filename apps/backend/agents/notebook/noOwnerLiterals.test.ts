// apps/backend/agents/notebook/noOwnerLiterals.test.ts
// Guard for spec principle 14: new Phase 1 code must not contain values derived from one athlete's profile or history.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const TARGETS = ["agents/notebook", "agents/safety", "settings", "data/processors/completion.ts", "data/processors/completion.test.ts", "scripts/completionReport.ts", "api/routes/notebook.ts", "api/routes/adherence.ts", "agents/chat/notebookContext.ts", "agents/tools/recordAthleteFact.ts", "data/intervals/calendarIngest.ts", "data/processors/sessionMatch.ts", "data/processors/adherence.ts", "agents/progression/progression.ts", "agents/progression/ftpTrust.ts", "agents/progression/gapCheck.ts", "agents/progression/progressContext.ts", "agents/progression/progressData.ts", "agents/progression/progressLogic.ts", "agents/progression/progressLogic.test.ts", "agents/review/reviewDeps.ts", "agents/review/reviewLogic.ts", "scripts/weekReview.ts", "agents/review/weekBoundary.ts", "agents/review/weekBoundary.test.ts", "agents/review/weekBoundaryRunner.ts", "agents/review/reviewFromRow.ts", "api/routes/review.ts", "agents/review/weekReview.ts", "agents/review/weeksToReview.ts", "data/processors/weekFunnel.ts", "data/processors/wellnessWeek.ts", "agents/recovery/fallback.ts", "utils/sport.ts"];
const SELF = "agents/notebook/noOwnerLiterals.test.ts";

// Patterns that betray owner-specific values: Intervals athlete ids, place names, the owner's cycle start,
// and the owner's FTP numbers. Extend this list (never shrink it) when new owner-specific values are found.
const FORBIDDEN: [string, RegExp][] = [
  ["Intervals athlete id", /\bi\d{5,}\b/],
  ["owner's place name", /wolfratshausen/i],
  ["owner's cycle start date", /2026-05-04/],
  ["owner's FTP values", /\b(241|237|260)\b/],
  ["owner's email/name", /andres|roget|finanzchef/i],
];

function files(path: string): string[] {
  const abs = join(ROOT, path);
  if (statSync(abs).isFile()) return [abs];
  return readdirSync(abs).flatMap((f) => files(join(path, f)));
}

describe("no owner-specific literals in Phase 1 code", () => {
  const all = TARGETS.flatMap(files).filter((f) => relative(ROOT, f) !== SELF && f.endsWith(".ts"));
  it("scans at least the known Phase 1 files", () => {
    expect(all.length).toBeGreaterThan(8);
  });
  for (const file of all) {
    it(relative(ROOT, file), () => {
      const text = readFileSync(file, "utf8");
      for (const [label, re] of FORBIDDEN) expect({ file: relative(ROOT, file), label, hit: re.test(text) }).toMatchObject({ hit: false });
    });
  }
});
