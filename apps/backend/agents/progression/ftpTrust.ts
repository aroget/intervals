// apps/backend/agents/progression/ftpTrust.ts
// Pure: is the athlete's FTP number still credible? The profile (tested) FTP is the truth; Intervals' rolling eFTP is an early-warning
// signal that only rises with maximal efforts, so the athlete's own recent efforts can support the number even when eFTP is low.
import { addDays } from "../../utils/dates.js";

export interface FtpInput {
  profileFtp: number;
  eftp: { date: string; value: number }[];
  efforts: { date: string; minutes: number; watts: number }[];
  today: string;
  blocksSinceTest: number | null;
  testEveryBlocks: number;
}
export interface FtpTrust {
  state: "consistent" | "drifting" | "diverged";
  supportedByEfforts: boolean;
  thresholdUnverified: boolean;
  testDue: boolean;
  eftpRecent: number | null;
  gapPct: number | null;
  reasons: string[];
}

export const DRIFT_PCT = 0.03;
export const DIVERGE_PCT = 0.08;
export const SHORT_SUPPORT_RATIO = 1.07; // a 3.5-6.5 min effort at >=107% of FTP
export const LONG_SUPPORT_RATIO = 0.97; // an effort of >=18 min at >=97% of FTP
export const EVIDENCE_DAYS = 56;
export const EFTP_DAYS = 21;
const MIN_EFTP_POINTS = 3;

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function evaluateFtpTrust(i: FtpInput): FtpTrust {
  const recentE = i.eftp.filter((p) => p.date > addDays(i.today, -EFTP_DAYS) && p.date <= i.today).map((p) => p.value);
  const eftpRecent = recentE.length >= MIN_EFTP_POINTS ? Math.round(median(recentE)) : null;
  const gapPct = eftpRecent === null ? null : (i.profileFtp - eftpRecent) / i.profileFtp;

  const recent = i.efforts.filter((x) => x.date > addDays(i.today, -EVIDENCE_DAYS) && x.date <= i.today);
  const shortSupport = recent.some((x) => x.minutes >= 3.5 && x.minutes <= 6.5 && x.watts / i.profileFtp >= SHORT_SUPPORT_RATIO);
  const longSupport = recent.some((x) => x.minutes >= 18 && x.watts / i.profileFtp >= LONG_SUPPORT_RATIO);
  const supportedByEfforts = shortSupport || longSupport;
  const thresholdUnverified = !longSupport;

  const reasons: string[] = [];
  const abs = gapPct === null ? 0 : Math.abs(gapPct);
  let state: FtpTrust["state"] = "consistent";
  if (gapPct !== null && abs > DIVERGE_PCT && !supportedByEfforts) state = "diverged";
  else if (gapPct !== null && abs > DRIFT_PCT && !supportedByEfforts) state = "drifting";

  if (gapPct !== null && abs > DRIFT_PCT) {
    const pct = Math.round(abs * 100);
    reasons.push(`Intervals' estimate (${eftpRecent} W) is ${pct}% ${gapPct > 0 ? "below" : "above"} your ${i.profileFtp} W.`);
    if (supportedByEfforts) reasons.push("Your recent hard efforts support your number, so the estimate is probably running low.");
  }
  if (thresholdUnverified && gapPct !== null && abs > DIVERGE_PCT) reasons.push("I have not seen a threshold-length effort recently, so the number is not verified at threshold.");

  const cadenceDue = i.blocksSinceTest !== null && i.blocksSinceTest >= i.testEveryBlocks;
  const testDue = cadenceDue || state === "diverged" || (thresholdUnverified && gapPct !== null && abs > DIVERGE_PCT);
  if (testDue) reasons.push("A test in the next recovery week would settle it.");
  else if (state === "drifting") reasons.push("Keep an eye on it; a test would settle it.");
  return { state, supportedByEfforts, thresholdUnverified, testDue, eftpRecent, gapPct, reasons };
}
