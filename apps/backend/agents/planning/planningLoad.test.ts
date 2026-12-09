// Guard: planning glue must load the notebook through loadPlanningNotebook (active + recently inactive), never active-only.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("planning glue loads recently resolved items (illness return ramp)", () => {
  it("athleteContext uses loadPlanningNotebook and never an active-only loadNotebook", () => {
    const s = src("agents/planning/athleteContext.ts");
    expect(s).toContain("loadPlanningNotebook(");
    expect(s).not.toMatch(/loadNotebook\(/);
  });
  it("recordAthleteFact computes conflicts from loadPlanningNotebook", () => {
    expect(src("agents/tools/recordAthleteFact.ts")).toContain("loadPlanningNotebook(");
  });
  it("daily runs physiological red flags before the recovery LLM and catches its failure", () => {
    const s = src("agents/daily.ts");
    expect(s.indexOf("runPhysioRedFlags(athleteId")).toBeLessThan(s.indexOf("await runRecoveryAgent("));
    expect(s).toContain("fallbackRecovery()");
  });
});
