import { describe, it, expect } from "vitest";
import { adherenceMemoKey, effectiveToday, interrupted, isAdherenceKeyOf, rxKey } from "./progressLogic.js";
import type { NotebookItem } from "../notebook/types.js";

const item = (o: Partial<NotebookItem>) => ({ subtype: "illness", status: "active", startsOn: null, endsOn: null, createdAt: "2027-01-01T08:00:00Z", resolvedAt: null, ...o }) as NotebookItem;

describe("effectiveToday", () => {
  it("never looks past the real today", () => {
    expect(effectiveToday("2027-03-10", "2027-03-07")).toBe("2027-03-07");
  });
  it("uses the planning date when it is in the past or today", () => {
    expect(effectiveToday("2027-03-05", "2027-03-07")).toBe("2027-03-05");
    expect(effectiveToday("2027-03-07", "2027-03-07")).toBe("2027-03-07");
  });
  it("falls back to the planning date without a real today", () => {
    expect(effectiveToday("2027-03-10", null)).toBe("2027-03-10");
  });
});

describe("rxKey", () => {
  it("separates two prescriptions on one date by sport", () => {
    expect(rxKey("2027-03-01", "Ride")).not.toBe(rxKey("2027-03-01", "Run"));
  });
});

describe("interrupted", () => {
  const today = "2027-03-20";
  it("counts illness overlapping the window", () => {
    expect(interrupted([item({ startsOn: "2027-03-15", endsOn: "2027-03-16" })], today)).toBe(true);
    expect(interrupted([item({ startsOn: "2027-02-01", endsOn: "2027-02-05" })], today)).toBe(false);
  });
  it("counts an open illness", () => {
    expect(interrupted([item({ startsOn: "2027-03-18" })], today)).toBe(true);
  });
  it("counts pain that started within the window", () => {
    expect(interrupted([item({ subtype: "pain", startsOn: "2027-03-12" })], today)).toBe(true);
    expect(interrupted([item({ subtype: "pain", startsOn: null, createdAt: "2027-03-19T10:00:00Z" })], today)).toBe(true);
  });
  it("does not count a chronic active pain item with no end date", () => {
    expect(interrupted([item({ subtype: "pain", startsOn: "2027-01-10" })], today)).toBe(false);
    expect(interrupted([item({ subtype: "pain", startsOn: null, createdAt: "2027-01-10T10:00:00Z" })], today)).toBe(false);
  });
  it("ignores other subtypes", () => {
    expect(interrupted([item({ subtype: null, startsOn: "2027-03-18" })], today)).toBe(false);
  });
});

describe("adherence memo keys", () => {
  it("are per athlete and recognisable for invalidation", () => {
    const k = adherenceMemoKey("ath-1", "2026-12-02", "2026-09-03");
    expect(isAdherenceKeyOf(k, "ath-1")).toBe(true);
    expect(isAdherenceKeyOf(k, "ath-12")).toBe(false);
    expect(isAdherenceKeyOf(`ftp|ath-1|2026-12-02`, "ath-1")).toBe(false);
  });
});
