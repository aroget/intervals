// apps/backend/settings/missingTable.test.ts
import { describe, it, expect } from "vitest";
import { isMissingTableError } from "./missingTable.js";

describe("isMissingTableError", () => {
  it("recognises Postgres and PostgREST missing-table codes", () => {
    expect(isMissingTableError({ code: "42P01", message: "x" })).toBe(true);
    expect(isMissingTableError({ code: "PGRST205", message: "x" })).toBe(true);
  });
  it("recognises messages naming the table or 'does not exist'", () => {
    expect(isMissingTableError({ message: "Could not find the table 'public.athlete_settings' in the schema cache" })).toBe(true);
    expect(isMissingTableError({ message: 'relation "athlete_settings" does not exist' })).toBe(true);
  });
  it("treats other errors as real failures", () => {
    expect(isMissingTableError({ code: "08006", message: "connection failure" })).toBe(false);
    expect(isMissingTableError({ message: "fetch failed" })).toBe(false);
    expect(isMissingTableError(null)).toBe(false);
  });
});
