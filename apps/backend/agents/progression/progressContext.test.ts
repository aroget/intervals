import { describe, it, expect } from "vitest";
import { renderProgressContext, ftpTestSection } from "./progressContext.js";

const none = { ladder: [], ftp: null, gap: null, adherence: null, profile: [], recentReasons: { tired: 0, busy: 0, sick: 0 }, weekday: 3 };

describe("renderProgressContext", () => {
  it("is empty when there is nothing to say", () => {
    expect(renderProgressContext(none)).toEqual([]);
  });
  it("renders ladder targets as soft targets that never override limits", () => {
    const out = renderProgressContext({ ...none, ladder: [{ energySystem: "vo2max", state: "advance", targetWorkMin: 22, intensityBandPct: [109, 115], intensityHold: false, reason: "3 of 3 key sessions went as prescribed" }] }).join("\n");
    expect(out).toContain("KEY-SESSION PROGRESSION");
    expect(out).toContain("vo2max: advance");
    expect(out).toContain("22 min of work");
    expect(out).toContain("109-115% of FTP");
    expect(out).toMatch(/never override/i);
  });
  it("tells the coach to hold intensity when FTP is doubtful", () => {
    const out = renderProgressContext({ ...none, ladder: [{ energySystem: "vo2max", state: "advance", targetWorkMin: 22, intensityBandPct: [109, 115], intensityHold: true, reason: "r" }] }).join("\n");
    expect(out).toMatch(/hold intensity/i);
  });
  it("renders the FTP check and the gap with instructions to discuss it honestly with the athlete", () => {
    const out = renderProgressContext({
      ...none,
      ftp: { state: "consistent", supportedByEfforts: true, thresholdUnverified: true, testDue: true, eftpRecent: 216, gapPct: 0.104, reasons: ["Intervals' estimate (216 W) is 10% below your 241 W."] },
      gap: { verdict: "stretch", weeksLeft: 10.9, blocksLeft: 2.7, requiredPctPerBlock: 0.028, scenarios: [], message: "Goal: 260 W by 2027-02-15." },
    }).join("\n");
    expect(out).toContain("FTP CHECK");
    expect(out).toContain("test");
    expect(out).toContain("GOAL REALISM");
    expect(out).toMatch(/honest/i);
    expect(out).toMatch(/proposeMilestones|confirm/i);
  });
  it("renders adherence, the weekday pattern and tiredness signals", () => {
    const out = renderProgressContext({
      ...none,
      adherence: { prescribed: 20, done: 12, adherence: 0.6, excused: 2, missed: 6, estimated: 3, pending: 0, unverified: 0 },
      profile: [{ weekday: 3, prescribed: 4, done: 1, rate: 0.25, medianMin: 50, p80Min: 60 }, { weekday: 6, prescribed: 4, done: 4, rate: 1, medianMin: 150, p80Min: 170 }],
      recentReasons: { tired: 3, busy: 0, sick: 0 },
      weekday: 3,
    }).join("\n");
    expect(out).toContain("ADHERENCE");
    expect(out).toContain("60%");
    expect(out).toContain("Wed");
    expect(out).toMatch(/tired/i);
    expect(out).toMatch(/today is a wednesday/i);
  });
});

describe("ftpTestSection", () => {
  it("does not promise a ladder reset", () => {
    expect(ftpTestSection({ testToday: true, testTomorrow: false, yesterdayWasTest: false }).join(" ")).not.toMatch(/reset/i);
  });
  it("is empty when no test is near", () => {
    expect(ftpTestSection({ testToday: false, testTomorrow: false, yesterdayWasTest: false })).toEqual([]);
  });
  it("on test day: suspends the recovery-week hard-session rule for this one session, keeps safety limits, lets the athlete choose the protocol", () => {
    const out = ftpTestSection({ testToday: true, testTomorrow: false, yesterdayWasTest: false }).join("\n");
    expect(out).toContain("FTP TEST DAY");
    expect(out).toMatch(/recovery week/i);
    expect(out).toMatch(/hard limits|readiness/i);
    expect(out).toMatch(/protocol/i);
    expect(out).toMatch(/do not (set|change)|never write/i);
  });
  it("the day before: easy or rest; the day after: easy recovery", () => {
    expect(ftpTestSection({ testToday: false, testTomorrow: true, yesterdayWasTest: false }).join(" ")).toMatch(/day before.*easy|easy.*day before/i);
    expect(ftpTestSection({ testToday: false, testTomorrow: false, yesterdayWasTest: true }).join(" ")).toMatch(/after.*easy|easy.*after/i);
  });
});
