// apps/backend/agents/progression/gapCheck.ts
// Pure: arithmetic for "is this goal realistic?" — facts for a conversation, never a decision.
import { daysBetween } from "../../utils/dates.js";

export interface GapInput {
  current: number;
  target: number;
  targetDate: string;
  today: string;
}
export interface GapResult {
  verdict: "achieved" | "past_due" | "on_track" | "stretch" | "unlikely";
  weeksLeft: number;
  blocksLeft: number;
  requiredPctPerBlock: number | null;
  scenarios: { label: string; pctPerBlock: number; ftp: number }[];
  message: string;
}

export const CONSERVATIVE_PCT = 0.01;
export const TYPICAL_PCT = 0.02;
export const CEILING_PCT = 0.04;
const BLOCK_WEEKS = 4;

export function evaluateGap(i: GapInput): GapResult {
  const days = daysBetween(i.today, i.targetDate);
  const weeksLeft = Math.round((days / 7) * 10) / 10;
  const blocksLeft = Math.round((days / 7 / BLOCK_WEEKS) * 10) / 10;
  const empty = { weeksLeft, blocksLeft, requiredPctPerBlock: null, scenarios: [] as GapResult["scenarios"] };
  if (i.current >= i.target) return { ...empty, verdict: "achieved", message: `Goal reached: ${i.current} W is at or above the ${i.target} W target.` };
  if (days <= 0) return { ...empty, verdict: "past_due", message: `The target date has passed and you are at ${i.current} W against a ${i.target} W goal; worth setting a new date.` };

  const exactBlocks = days / 7 / BLOCK_WEEKS;
  const required = Math.pow(i.target / i.current, 1 / exactBlocks) - 1;
  const scenarios = ([["conservative", CONSERVATIVE_PCT], ["typical", TYPICAL_PCT], ["ceiling", CEILING_PCT]] as const).map(([label, pct]) => ({
    label, pctPerBlock: pct, ftp: Math.round(i.current * Math.pow(1 + pct, exactBlocks)),
  }));
  const verdict: GapResult["verdict"] = required > CEILING_PCT ? "unlikely" : required > TYPICAL_PCT ? "stretch" : "on_track";
  const req = `${(required * 100).toFixed(1)}%`;
  const range = `${scenarios[0].ftp}-${scenarios[1].ftp} W at a conservative-to-typical ramp (${scenarios[2].ftp} W only at the safe ceiling)`;
  const message =
    verdict === "unlikely"
      ? `Goal: ${i.target} W by ${i.targetDate} (${weeksLeft} weeks). From ${i.current} W that needs about ${req} per 4-week block, above the safe ramp ceiling of ${CEILING_PCT * 100}% — not realistic by that date. Realistic by then: ${range}.`
      : `Goal: ${i.target} W by ${i.targetDate} (${weeksLeft} weeks, about ${blocksLeft} blocks). From ${i.current} W that needs about ${req} per block (${verdict === "stretch" ? "more than a typical ramp, a stretch" : "within a typical ramp"}). Realistic by then: ${range}.`;
  return { verdict, weeksLeft, blocksLeft, requiredPctPerBlock: required, scenarios, message };
}
