import { describe, it, expect } from "vitest";
import { matchSession, workMinutesAchieved, type ActForMatch, type RxForMatch } from "./sessionMatch.js";

const phases = [{ label: "Warm Up", durationMin: 15, intensityPct: 62 }, { label: "Main Set", durationMin: 20, intensityPct: 112 }, { label: "Cool Down", durationMin: 15, intensityPct: 55 }];
const hardBike: RxForMatch = { sport: "bike", intensity: "hard", durationMin: 90, sessionType: "key", phases };
const eff = (minutes: number, watts: number) => ({ minutes, watts });

describe("matchSession", () => {
  it("matches a hard interval session that was ridden as planned (efforts clearly at target)", () => {
    const act: ActForMatch = { sport: "bike", durationSecs: 80 * 60, tss: 88, intensityFactor: 0.81, efforts: [eff(4, 263), eff(3.9, 263), eff(4, 261), eff(3.9, 257), eff(4, 246)] };
    const r = matchSession(hardBike, act, 241);
    expect(r.verdict).toBe("match");
    expect(r.score).toBeGreaterThan(0.9);
  });
  it("is unlikely for a different sport", () => {
    const r = matchSession(hardBike, { sport: "run", durationSecs: 5400, tss: 60, intensityFactor: 0.85, efforts: [] }, 241);
    expect(r).toMatchObject({ verdict: "unlikely", score: 0 });
    expect(r.reasons.join(" ")).toContain("different sport");
  });
  it("is unlikely when a hard interval session was ridden easy with no efforts", () => {
    const r = matchSession({ ...hardBike, durationMin: 60 }, { sport: "bike", durationSecs: 3600, tss: 40, intensityFactor: 0.55, efforts: [] }, 241);
    expect(r.verdict).toBe("unlikely");
    expect(r.score).toBeCloseTo(0.4, 1);
  });
  it("is probable when only the duration drifted (easy session, 30% longer)", () => {
    const easy: RxForMatch = { sport: "bike", intensity: "easy", durationMin: 60, sessionType: "endurance", phases: [{ label: "Main Set", durationMin: 60, intensityPct: 62 }] };
    const r = matchSession(easy, { sport: "bike", durationSecs: 78 * 60, tss: 55, intensityFactor: 0.6, efforts: [] }, 241);
    expect(r.verdict).toBe("probable");
  });
  it("matches a run on sport, duration and intensity alone (no FTP, no structure)", () => {
    const run: RxForMatch = { sport: "run", intensity: "easy", durationMin: 60, sessionType: "endurance", phases: [] };
    const r = matchSession(run, { sport: "Run", durationSecs: 58 * 60, tss: 50, intensityFactor: 0.7, efforts: [] }, null);
    expect(r.verdict).toBe("match");
  });
  it("treats a missing intensity factor as neutral, not as a mismatch", () => {
    const run: RxForMatch = { sport: "run", intensity: "easy", durationMin: 60, sessionType: "endurance", phases: [] };
    const r = matchSession(run, { sport: "run", durationSecs: 60 * 60, tss: null, intensityFactor: null, efforts: [] }, null);
    expect(r.verdict).not.toBe("unlikely");
  });
});

describe("workMinutesAchieved", () => {
  it("sums efforts at or above 92% of the lowest hard-phase power", () => {
    expect(workMinutesAchieved(phases, [eff(4, 263), eff(4, 150), eff(3, 250)], 241)).toBe(7);
  });
  it("is null without FTP or hard phases", () => {
    expect(workMinutesAchieved(phases, [eff(4, 263)], null)).toBeNull();
    expect(workMinutesAchieved([{ label: "Z2", durationMin: 60, intensityPct: 65 }], [eff(4, 263)], 241)).toBeNull();
  });
});

describe("matchSession: unknown intensity", () => {
  const rx = (intensity: string): RxForMatch => ({ sport: "run", intensity, durationMin: 60, sessionType: intensity === "easy" ? "endurance" : "key", phases: [] });
  const act: ActForMatch = { sport: "Run", durationSecs: 3600, tss: null, intensityFactor: null, efforts: [] };
  it.each([["hard", "probable"], ["moderate", "probable"], ["easy", "match"]])("%s prescription without IF → %s", (i, v) => {
    expect(matchSession(rx(i), act, null).verdict).toBe(v);
  });
  it("a known hard IF can still match", () => expect(matchSession(rx("hard"), { ...act, intensityFactor: 0.9 }, null).verdict).toBe("match"));
  it("flags unknown intensity", () => expect(matchSession(rx("hard"), act, null).intensityUnknown).toBe(true));
});

describe("matchSession: unpowered bike ride with an FTP set", () => {
  const rx: RxForMatch = { sport: "bike", intensity: "hard", durationMin: 60, sessionType: "key", phases: [{ label: "Warm Up", durationMin: 15, intensityPct: 60 }, { label: "Main Set", durationMin: 30, intensityPct: 95 }, { label: "Cool Down", durationMin: 15, intensityPct: 55 }] };
  const ride: ActForMatch = { sport: "Ride", durationSecs: 3600, tss: null, intensityFactor: null, efforts: [] };
  it("no efforts → intensity unknown", () => expect(matchSession(rx, ride, 250).intensityUnknown).toBe(true));
  it("HR-only efforts (0 W) → intensity unknown", () => expect(matchSession(rx, { ...ride, efforts: [{ minutes: 30, watts: 0 }] }, 250).intensityUnknown).toBe(true));
  it("a powered ride with real efforts is measured and matches as before", () => {
    const r = matchSession(rx, { ...ride, efforts: [{ minutes: 30, watts: 240 }] }, 250);
    expect(r.intensityUnknown).toBe(false);
    expect(r.verdict).toBe("match");
  });
});
