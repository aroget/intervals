import { describe, it, expect } from "vitest";
import { evaluateFtpTrust, type FtpInput } from "./ftpTrust.js";

const base: FtpInput = { profileFtp: 241, eftp: [], efforts: [], today: "2026-12-01", blocksSinceTest: 1, testEveryBlocks: 3 };
const e = (date: string, value: number) => ({ date, value });
const ef = (date: string, minutes: number, watts: number) => ({ date, minutes, watts });

describe("evaluateFtpTrust", () => {
  it("is consistent when the estimate is within 3%", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 236), e("2026-11-25", 238), e("2026-11-30", 237)] });
    expect(r).toMatchObject({ state: "consistent", gapPct: expect.closeTo(0.017, 2), testDue: false });
  });
  it("is drifting when the estimate is 3-8% off and the athlete's own efforts do not support the number", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 225), e("2026-11-25", 226), e("2026-11-30", 224)] });
    expect(r.state).toBe("drifting");
    expect(r.reasons.join(" ")).toContain("test");
  });
  it("is diverged when the estimate is >8% off and nothing supports the number; a test is due", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 216), e("2026-11-25", 217), e("2026-11-30", 216)], efforts: [ef("2026-11-28", 5, 240)] });
    expect(r).toMatchObject({ state: "diverged", supportedByEfforts: false, testDue: true });
  });
  it("stays consistent when strong recent efforts support the number, but flags that no threshold-length effort was seen", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 216), e("2026-11-25", 217), e("2026-11-30", 216)], efforts: [ef("2026-12-01", 4, 263), ef("2026-11-27", 4, 263)] });
    expect(r).toMatchObject({ state: "consistent", supportedByEfforts: true, thresholdUnverified: true, testDue: true });
    expect(r.reasons.join(" ")).toMatch(/threshold/i);
  });
  it("a long effort near FTP supports it and clears the threshold flag", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-11-20", 216), e("2026-11-25", 217), e("2026-11-30", 216)], efforts: [ef("2026-11-20", 25, 236)] });
    expect(r).toMatchObject({ supportedByEfforts: true, thresholdUnverified: false, testDue: false });
  });
  it("schedules a test by cadence and ignores too few estimate points", () => {
    expect(evaluateFtpTrust({ ...base, blocksSinceTest: 3 }).testDue).toBe(true);
    expect(evaluateFtpTrust({ ...base, eftp: [e("2026-11-30", 216)] }).gapPct).toBeNull();
  });
  it("ignores old evidence outside the windows", () => {
    const r = evaluateFtpTrust({ ...base, eftp: [e("2026-09-01", 216), e("2026-09-02", 216), e("2026-09-03", 216)], efforts: [ef("2026-06-18", 20, 234)] });
    expect(r.eftpRecent).toBeNull();
    expect(r.supportedByEfforts).toBe(false);
  });
});
