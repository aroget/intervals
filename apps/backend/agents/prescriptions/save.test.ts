import { describe, it, expect } from "vitest";
import type { ExistingRx } from "./decide.js";
import { savePrescription, type PrescriptionContent, type PrescriptionDeps } from "./save.js";

const content: PrescriptionContent = { sport: "run", durationMin: 40, intensity: "easy", structure: "- 40m 70% Pace", rationale: "r", agentOutput: {} };
const NOW = new Date("2026-12-01T09:00:00.000Z");

function fake(existing: ExistingRx | null) {
  const calls: { kind: string; args: unknown[] }[] = [];
  const deps: PrescriptionDeps = {
    loadRow: async () => existing,
    insertRow: async (...args) => void calls.push({ kind: "insert", args }),
    updateRow: async (...args) => void calls.push({ kind: "update", args }),
    now: () => NOW,
  };
  return { deps, calls };
}
const row = (o: Partial<ExistingRx> = {}): ExistingRx => ({ committedAt: null, athleteConfirmedAt: null, providerEventId: null, sport: "bike", durationMin: 60, intensity: "hard", ...o });
const pushed = row({ committedAt: "2026-12-01T07:00:00Z", providerEventId: "e1" });

describe("savePrescription", () => {
  it("cron (system) inserts when there is no row", async () => {
    const { deps, calls } = fake(null);
    expect(await savePrescription(deps, "a", "2026-12-01", content, { intent: "system", source: "daily" })).toEqual({ result: "inserted", syncPending: false });
    expect(calls).toEqual([{ kind: "insert", args: ["a", "2026-12-01", content, { source: "daily", confirmedAt: null, adaptedReason: null }] }]);
  });
  it("cron (system) updates an unlocked row in place, keeping the confirmation", async () => {
    const { deps, calls } = fake(row());
    expect((await savePrescription(deps, "a", "2026-12-01", content, { intent: "system", source: "daily" })).result).toBe("updated");
    expect(calls[0]).toMatchObject({ kind: "update" });
    expect((calls[0].args[3] as { confirmedAt: unknown }).confirmedAt).toBeUndefined();
  });
  it("cron and replan never touch a pushed row", async () => {
    for (const source of ["daily", "replan"] as const) {
      const { deps, calls } = fake(pushed);
      expect(await savePrescription(deps, "a", "2026-12-01", content, { intent: "system", source })).toEqual({ result: "skipped", syncPending: false });
      expect(calls).toEqual([]);
    }
  });
  it("force/run (athlete) update a pushed row, clear the confirmation and flag the Intervals event for sync", async () => {
    const { deps, calls } = fake(pushed);
    expect(await savePrescription(deps, "a", "2026-12-01", content, { intent: "athlete", source: "force" })).toEqual({ result: "updated", syncPending: true });
    expect(calls[0].args[3]).toEqual({ source: "force", confirmedAt: null, adaptedReason: null, syncPending: true });
  });
  it("regenerate after confirm stamps athlete_confirmed_at with the injected clock", async () => {
    const { deps, calls } = fake(pushed);
    await savePrescription(deps, "a", "2026-12-01", content, { intent: "athlete", source: "regenerate", confirmed: true });
    expect((calls[0].args[3] as { confirmedAt: unknown }).confirmedAt).toBe(NOW.toISOString());
    const ins = fake(null);
    await savePrescription(ins.deps, "a", "2026-12-01", content, { intent: "athlete", source: "regenerate", confirmed: true });
    expect((ins.calls[0].args[3] as { confirmedAt: unknown }).confirmedAt).toBe(NOW.toISOString());
  });
  it("a safety write replaces a confirmed row and records why", async () => {
    const { deps, calls } = fake(row({ athleteConfirmedAt: "2026-12-01T08:00:00Z" }));
    await savePrescription(deps, "a", "2026-12-01", content, { intent: "safety", source: "daily", adaptedReason: "readiness is low" });
    expect(calls[0].args[3]).toEqual({ source: "daily", confirmedAt: null, adaptedReason: "readiness is low", syncPending: false });
  });
});
