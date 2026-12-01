// apps/backend/agents/notebook/mapper.test.ts
import { describe, it, expect } from "vitest";
import { NewItemSchema } from "./types.js";
import { fromNotebookRow, toNotebookRow, toNotebookPatchRow } from "./mapper.js";

describe("notebook mapper", () => {
  const item = NewItemSchema.parse({
    kind: "health",
    summary: "Sore knee",
    subtype: "pain",
    severity: 5,
    sport: "run",
    startsOn: "2026-12-01",
    effects: [{ type: "no_intensity", levels: ["hard"] }],
    tags: ["knee"],
  });

  it("maps a new item to a snake_case row without id/timestamps", () => {
    const row = toNotebookRow("ath1", item);
    expect(row).toMatchObject({
      athlete_id: "ath1",
      kind: "health",
      summary: "Sore knee",
      subtype: "pain",
      severity: 5,
      sport: "run",
      starts_on: "2026-12-01",
      ends_on: null,
      status: "active",
      source: "chat",
      tags: ["knee"],
    });
    expect(row).not.toHaveProperty("id");
    expect(row).not.toHaveProperty("created_at");
  });

  it("round-trips a stored row to the camelCase item", () => {
    const stored = { ...toNotebookRow("ath1", item), id: "id1", created_at: "2026-12-01T08:00:00Z", updated_at: "2026-12-01T08:00:00Z", resolved_at: null };
    const back = fromNotebookRow(stored);
    expect(back).toMatchObject({ id: "id1", athleteId: "ath1", kind: "health", severity: 5, sport: "run", startsOn: "2026-12-01", endsOn: null, status: "active" });
    expect(back.effects).toEqual([{ type: "no_intensity", levels: ["hard"] }]);
  });

  it("tolerates nulls and missing arrays from the database", () => {
    const back = fromNotebookRow({ id: "x", athlete_id: "a", kind: "intent", summary: "s", status: "active", created_at: "t", updated_at: "t" });
    expect(back.effects).toEqual([]);
    expect(back.tags).toEqual([]);
    expect(back.severity).toBeNull();
  });

  it("maps only the provided patch fields", () => {
    expect(toNotebookPatchRow({ severity: 3, endsOn: "2026-12-10" })).toEqual({ severity: 3, ends_on: "2026-12-10" });
  });
});
