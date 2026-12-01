// apps/backend/settings/missingTable.test.ts
import { describe, it, expect } from "vitest";
import { isMissingTableError } from "./missingTable.js";

describe("isMissingTableError", () => {
  it("recognises Postgres and PostgREST missing-table codes", () => {
    expect(isMissingTableError({ code: "42P01", message: "x" })).toBe(true);
    expect(isMissingTableError({ code: "PGRST205", message: "x" })).toBe(true);
  });
  it("recognises the two exact messages about athlete_settings", () => {
    expect(isMissingTableError({ message: "Could not find the table 'public.athlete_settings' in the schema cache" })).toBe(true);
    expect(isMissingTableError({ message: 'relation "athlete_settings" does not exist' })).toBe(true);
    expect(isMissingTableError({ message: 'relation "public.athlete_settings" does not exist' })).toBe(true);
  });
  it("does not treat permission or other 'does not exist' errors as a missing table", () => {
    expect(isMissingTableError({ code: "42501", message: "permission denied for table athlete_settings" })).toBe(false);
    expect(isMissingTableError({ code: "42703", message: 'column "level" does not exist' })).toBe(false);
    expect(isMissingTableError({ message: "role \"x\" does not exist" })).toBe(false);
  });
  it("treats other errors as real failures", () => {
    expect(isMissingTableError({ code: "08006", message: "connection failure" })).toBe(false);
    expect(isMissingTableError({ message: "fetch failed" })).toBe(false);
    expect(isMissingTableError(null)).toBe(false);
  });
});
