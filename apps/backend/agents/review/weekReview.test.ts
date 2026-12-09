import { describe, it, expect } from "vitest";
import { buildWeekReview, explainReview, type ReviewThresholds, type WeekReviewInput } from "./weekReview.js";
import type { WeekFunnel } from "../../data/processors/weekFunnel.js";
import type { WeekStatus } from "../../data/processors/wellnessWeek.js";

const th: ReviewThresholds = {
  loadWeekRatio: 1.25, loadMinPriorWeeks: 2, rpeHigh: 7, rpeEasySessions: 3, shortfallCount: 2,
  minUsableFlags: 3, adherenceMissedCommitted: 2, adherenceMinCommitted: 3, adherenceDoneGivenCommit: 0.6,
};
const funnel = (o: Partial<WeekFunnel> = {}): WeekFunnel => ({
  prescribed: 7, excused: 0, pending: 0, unverified: 0, committed: 3, commitRate: 3 / 7, doneCommitted: 3, missedCommitted: 0,
  doneGivenCommit: 1, doneUncommitted: 3, keyPrescribed: 2, keyDone: 2, ...o,
});
const st = (flag: boolean | null): WeekStatus => ({ flag, weekN: 7, baselineN: 30 });
const base = (o: Partial<WeekReviewInput> = {}): WeekReviewInput => ({
  funnel: funnel(), hrv: st(null), sleep: st(null),
  load: { weekTss: null, priorTss: [], suggestedTss: null },
  rpe: { easyHighCount: 0, easyRatedSessions: 0 },
  shortfalls: { evaluated: 0, count: 0 },
  stressors: [],
  ...o,
});
const LOAD_HIGH = { weekTss: 400, priorTss: [300, 300, 300], suggestedTss: 350 };

describe("buildWeekReview", () => {
  it("all null flags -> insufficient, cause none", () => {
    const r = buildWeekReview(base(), th);
    expect(r.usable).toBe(0);
    expect(r.tier).toBe("insufficient");
    expect(r.cause).toBe("none");
  });
  it("2 usable, 1 true -> insufficient", () => {
    expect(buildWeekReview(base({ hrv: st(true), sleep: st(false) }), th).tier).toBe("insufficient");
  });
  it("2 usable, both true -> strained", () => {
    expect(buildWeekReview(base({ hrv: st(true), sleep: st(true) }), th).tier).toBe("strained");
  });
  it("3 usable, 0 true -> ok", () => {
    const r = buildWeekReview(base({ hrv: st(false), sleep: st(false), shortfalls: { evaluated: 3, count: 0 } }), th);
    expect(r.usable).toBe(3);
    expect(r.tier).toBe("ok");
  });
  it("3 usable, 1 true -> ok", () => {
    expect(buildWeekReview(base({ hrv: st(true), sleep: st(false), shortfalls: { evaluated: 3, count: 0 } }), th).tier).toBe("ok");
  });
  it("3 usable, 2 true, no stressor -> strained/unexplained", () => {
    const r = buildWeekReview(base({ hrv: st(true), sleep: st(true), shortfalls: { evaluated: 3, count: 0 } }), th);
    expect(r.tier).toBe("strained");
    expect(r.cause).toBe("unexplained");
  });
  it("stressor -> external", () => {
    const r = buildWeekReview(base({ hrv: st(true), sleep: st(true), shortfalls: { evaluated: 3, count: 0 }, stressors: [{ id: "abcd1234", kind: "illness", subtype: null }] }), th);
    expect(r.cause).toBe("external");
  });
  it("3 true -> debt", () => {
    const r = buildWeekReview(base({ hrv: st(true), sleep: st(true), shortfalls: { evaluated: 3, count: 2 } }), th);
    expect(r.tier).toBe("debt");
  });
  it("load_stress precedes unexplained -> training", () => {
    const r = buildWeekReview(base({ hrv: st(true), sleep: st(false), load: LOAD_HIGH }), th);
    expect(r.flags.load_stress).toBe(true);
    expect(r.tier).toBe("strained");
    expect(r.cause).toBe("training");
  });
  it("missedCommitted 2 with ok recovery -> adherence", () => {
    const r = buildWeekReview(base({ hrv: st(false), sleep: st(false), shortfalls: { evaluated: 3, count: 0 }, funnel: funnel({ missedCommitted: 2 }) }), th);
    expect(r.tier).toBe("ok");
    expect(r.cause).toBe("adherence");
  });
  it("adherence via low doneGivenCommit with enough committed", () => {
    const r = buildWeekReview(base({ funnel: funnel({ committed: 3, missedCommitted: 1, doneGivenCommit: 0.5 }) }), th);
    expect(r.cause).toBe("adherence");
  });
  it("owner-like funnel with ok recovery -> none", () => {
    const r = buildWeekReview(base({ hrv: st(false), sleep: st(false), shortfalls: { evaluated: 3, count: 0 }, funnel: funnel({ commitRate: 2 / 7, committed: 2, doneCommitted: 2, missedCommitted: 0, doneGivenCommit: 1, doneUncommitted: 4 }) }), th);
    expect(r.tier).toBe("ok");
    expect(r.cause).toBe("none");
  });
  it("external beats training when a stressor is present and load_stress is true", () => {
    const stressors = [{ id: "abcd1234", kind: "illness", subtype: null }];
    const r = buildWeekReview(base({ hrv: st(true), sleep: st(false), load: LOAD_HIGH, stressors }), th);
    expect(r.flags.load_stress).toBe(true);
    expect(r.tier).toBe("strained");
    expect(r.cause).toBe("external");
  });
  it("minUsableFlags 4: thin data never beats the full-data rule", () => {
    const th4 = { ...th, minUsableFlags: 4 };
    // 3 usable (hrv, sleep, shortfalls), all true
    expect(buildWeekReview(base({ hrv: st(true), sleep: st(true), shortfalls: { evaluated: 3, count: 2 } }), th4).tier).toBe("debt");
    // 3 usable, 1 true
    expect(buildWeekReview(base({ hrv: st(true), sleep: st(false), shortfalls: { evaluated: 3, count: 0 } }), th4).tier).toBe("insufficient");
    // 4 usable, 3 true
    const r = buildWeekReview(base({ hrv: st(true), sleep: st(true), load: LOAD_HIGH, shortfalls: { evaluated: 3, count: 0 } }), th4);
    expect(r.usable).toBe(4);
    expect(r.tier).toBe("debt");
  });
  it("load: 1 prior week -> null", () => {
    const r = buildWeekReview(base({ load: { weekTss: 400, priorTss: [300], suggestedTss: null } }), th);
    expect(r.flags.load_stress).toBeNull();
    expect(r.metrics.loadRatio).toBeNull();
  });
  it("load: null weekTss -> null; ratio exactly at threshold is false", () => {
    expect(buildWeekReview(base({ load: { weekTss: null, priorTss: [300, 300], suggestedTss: null } }), th).flags.load_stress).toBeNull();
    expect(buildWeekReview(base({ load: { weekTss: 375, priorTss: [300, 300], suggestedTss: null } }), th).flags.load_stress).toBe(false);
  });
  it("week after recovery judged against prior non-recovery mean does not fire", () => {
    const r = buildWeekReview(base({ load: { weekTss: 310, priorTss: [300, 310, 290], suggestedTss: null } }), th);
    expect(r.flags.load_stress).toBe(false);
    expect(r.metrics.loadRatio).toBeCloseTo(310 / 300);
  });
  it("subjective_strain: null when too few rated", () => {
    expect(buildWeekReview(base({ rpe: { easyHighCount: 2, easyRatedSessions: 2 } }), th).flags.subjective_strain).toBeNull();
  });
  it("subjective_strain true/false", () => {
    expect(buildWeekReview(base({ rpe: { easyHighCount: 3, easyRatedSessions: 4 } }), th).flags.subjective_strain).toBe(true);
    expect(buildWeekReview(base({ rpe: { easyHighCount: 2, easyRatedSessions: 4 } }), th).flags.subjective_strain).toBe(false);
  });
  it("easier_than_prescribed", () => {
    expect(buildWeekReview(base(), th).flags.easier_than_prescribed).toBeNull();
    expect(buildWeekReview(base({ shortfalls: { evaluated: 3, count: 2 } }), th).flags.easier_than_prescribed).toBe(true);
    expect(buildWeekReview(base({ shortfalls: { evaluated: 3, count: 1 } }), th).flags.easier_than_prescribed).toBe(false);
  });
});

describe("explainReview", () => {
  it("lists null flags, funnel, unexplained, insufficient; no stressor text", () => {
    const stressors = [{ id: "abcd1234", kind: "illness", subtype: "flu" }];
    const r = buildWeekReview(base({ hrv: st(true), sleep: st(true), shortfalls: { evaluated: 3, count: 0 }, stressors }), th);
    const s = explainReview(r).join(" ");
    expect(s).toContain("Not enough data for: load, subjective strain");
    expect(s).toContain("Of 3 sessions you pushed, 3 were done; 3 more were done without being pushed.");
    expect(s).toContain("illness");
    expect(s).not.toContain("abcd1234");

    const u = buildWeekReview(base({ hrv: st(true), sleep: st(false), shortfalls: { evaluated: 3, count: 2 } }), th);
    expect(explainReview(u).join(" ")).toContain("Recovery was down (HRV below your baseline) and I can't see why — anything stressful, poor sleep, illness?");

    const i = explainReview(buildWeekReview(base(), th)).join(" ");
    expect(i).toContain("Not enough data for: HRV, sleep");
    expect(i.toLowerCase()).toContain("insufficient");
  });
  it("strain-only unexplained does not claim recovery was down", () => {
    const r = buildWeekReview(base({ rpe: { easyHighCount: 3, easyRatedSessions: 4 }, shortfalls: { evaluated: 3, count: 2 } }), th);
    expect(r.tier).toBe("strained");
    expect(r.cause).toBe("unexplained");
    const s = explainReview(r).join(" ");
    expect(s).not.toContain("Recovery was down");
    expect(s).toContain("Strain signals were up (easy sessions felt hard, key sessions fell short) and I can't see why — anything stressful, poor sleep, illness?");
  });
  it("prints the real missed count, singular and plural", () => {
    const mk = (n: number, o: Partial<WeekFunnel> = {}) =>
      explainReview(buildWeekReview(base({ hrv: st(false), sleep: st(false), shortfalls: { evaluated: 3, count: 0 }, funnel: funnel({ missedCommitted: n, ...o }) }), th)).join(" ");
    expect(mk(3)).toContain("3 committed sessions were missed.");
    // adherence via low done-given-commit, below the missed threshold
    const one = mk(1, { doneCommitted: 2, doneGivenCommit: 0.5 });
    expect(one).toContain("1 committed session was missed.");
    expect(one).not.toContain("Several");
  });
  it("committed 0 does not print 'Of 0 sessions'", () => {
    const f = funnel({ committed: 0, doneCommitted: 0, missedCommitted: 0, doneGivenCommit: null, doneUncommitted: 2 });
    const s = explainReview(buildWeekReview(base({ funnel: f }), th)).join(" ");
    expect(s).not.toContain("Of 0");
    expect(s).toContain("You didn't push any sessions this week; 2 were done without being pushed.");
    const z = explainReview(buildWeekReview(base({ funnel: { ...f, doneUncommitted: 0 } }), th)).join(" ");
    expect(z).toContain("You didn't push any sessions this week.");
    expect(z).not.toContain("without being pushed");
  });
  it("not-enough-data list uses display names", () => {
    const s = explainReview(buildWeekReview(base(), th)).join(" ");
    expect(s).toContain("Not enough data for: HRV, sleep, load, subjective strain, easier-than-prescribed");
  });
});
