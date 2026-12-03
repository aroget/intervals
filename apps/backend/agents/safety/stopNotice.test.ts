import { describe, it, expect } from "vitest";
import { pauseRecorded, stopNotice, SYMPTOM_NOTICE, SYMPTOM_NOTICE_NO_PAUSE } from "./stopNotice.js";

describe("stopNotice", () => {
  it("claims a pause only when one was applied or already active", () => {
    expect(stopNotice({ applied: [{}], rejected: [] })).toBe(SYMPTOM_NOTICE);
    expect(stopNotice({ applied: [], rejected: [{ reason: "duplicate" }] })).toBe(SYMPTOM_NOTICE);
  });
  it("drops the pause claim when nothing was recorded or the write threw", () => {
    expect(pauseRecorded({ applied: [], rejected: [{ reason: "bad_dates" }] })).toBe(false);
    expect(stopNotice({ applied: [], rejected: [] })).toBe(SYMPTOM_NOTICE_NO_PAUSE);
    expect(stopNotice(null)).toBe(SYMPTOM_NOTICE_NO_PAUSE);
    expect(SYMPTOM_NOTICE_NO_PAUSE).not.toMatch(/I have paused/);
    expect(SYMPTOM_NOTICE_NO_PAUSE).toContain("I could not record a pause on my side");
  });
  it("says exactly what happened to today's workout", () => {
    const ok = { applied: [{}], rejected: [] };
    expect(stopNotice(ok, "replaced")).toMatch(/today's workout is now rest/);
    expect(stopNotice(ok, "replaced")).toMatch(/easy at most/);
    expect(stopNotice(ok, "replaced")).not.toMatch(/no training|stays rest/i);
    expect(stopNotice(ok, "replaced_sync_pending")).toMatch(/Intervals calendar will update/);
    expect(stopNotice(ok, "failed")).toMatch(/could not change today's workout/);
    expect(stopNotice(ok, "done_already")).toMatch(/already done, so I did not change it/);
    expect(stopNotice(ok, "done_already")).not.toMatch(/now rest/);
    expect(stopNotice(ok, "none")).toBe(SYMPTOM_NOTICE);
    expect(stopNotice(null, "replaced")).toMatch(/I could not record a pause/);
  });
  it("never diagnoses", () => {
    for (const t of [SYMPTOM_NOTICE, SYMPTOM_NOTICE_NO_PAUSE]) expect(t).not.toMatch(/heart attack|infarct|you have (a|an) |diagnos/i);
  });
});
