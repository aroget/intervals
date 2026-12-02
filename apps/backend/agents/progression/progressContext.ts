// apps/backend/agents/progression/progressContext.ts
// Pure: turn progression, FTP trust, gap check and adherence into context sections for the coach. Soft guidance only.
import type { adherenceRates, commitProfile } from "../../data/processors/adherence.js";
import type { FtpTrust } from "./ftpTrust.js";
import type { GapResult } from "./gapCheck.js";
import type { LadderEntry } from "./progression.js";

export interface ProgressRenderInput {
  ladder: LadderEntry[];
  ftp: FtpTrust | null;
  gap: GapResult | null;
  adherence: ReturnType<typeof adherenceRates> | null;
  profile: ReturnType<typeof commitProfile>;
  recentReasons: { tired: number; busy: number; sick: number };
  /** 1=Mon..7=Sun for the day being planned. */
  weekday: number;
}

const DAY = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_LONG = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function renderProgressContext(i: ProgressRenderInput): string[] {
  const out: string[] = [];

  if (i.ladder.length) {
    const lines = i.ladder.map((l) => {
      const target = l.targetWorkMin !== null ? `target about ${l.targetWorkMin} min of work` : "no target yet";
      const band = l.intensityBandPct ? `, ${l.intensityBandPct[0]}-${l.intensityBandPct[1]}% of FTP` : "";
      const hold = l.intensityHold ? " (hold intensity at the current level until the FTP check is settled; progress volume only)" : "";
      return `- ${l.energySystem}: ${l.state} — ${target}${band}${hold}. Why: ${l.reason}.`;
    });
    out.push(`KEY-SESSION PROGRESSION (soft targets for the next key session of each type; they never override the hard limits, readiness or red flags):\n${lines.join("\n")}`);
  }

  if (i.ftp && (i.ftp.reasons.length || i.ftp.testDue)) {
    out.push(`FTP CHECK (the athlete's tested FTP is the working number; do not change it yourself):\n${i.ftp.reasons.map((r) => `- ${r}`).join("\n")}${i.ftp.testDue ? "\n- A test is due: suggest scheduling it in the next recovery week and explain why, in plain words." : ""}`);
  }

  if (i.gap && i.gap.verdict !== "achieved") {
    out.push(
      `GOAL REALISM (facts, not a decision): ${i.gap.message}\nBe honest with the athlete about this when it comes up or when asked, and work out a plan together: present the options (keep going and retest, raise volume or intensity within safe limits, move the date, adjust the target). If they decide to change the goal, record it through proposeMilestones and the usual confirmation flow. Do not change the goal on your own and do not be alarmist.`,
    );
  }

  const a = i.adherence;
  if (a && a.adherence !== null) {
    const lines = [`- ${Math.round(a.adherence * 100)}% of the sessions that were due in the last 90 days were done (${a.done} of ${a.done + a.missed}; ${a.estimated} identified by comparing the workout with the plan; ${a.excused} excused).`];
    if (i.recentReasons.tired >= 2) lines.push(`- The athlete reported being tired for ${i.recentReasons.tired} recent missed sessions: favour recovery and do not stack hard days.`);
    if (i.recentReasons.sick > 0) lines.push("- Recent illness is on record: respect any return-to-training limits.");
    out.push(`ADHERENCE:\n${lines.join("\n")}`);
  }

  const today = i.profile.find((p) => p.weekday === i.weekday);
  if (i.profile.length) {
    const rows = i.profile.map((p) => `${DAY[p.weekday]} ${p.rate === null ? "-" : `${Math.round(p.rate * 100)}%`} done${p.medianMin !== null ? `, usually ${p.medianMin} min` : ""}`).join("; ");
    const hint = today && today.rate !== null && today.rate < 0.5 && today.medianMin !== null ? ` Today is a ${DAY_LONG[i.weekday]}, which the athlete often skips: size today's session near ${today.medianMin} min.` : ` Today is a ${DAY_LONG[i.weekday]}.`;
    out.push(`WEEKDAY PATTERN (last 90 days; place key sessions on reliable days and size sessions near the usual duration on weak days): ${rows}.${hint}`);
  }
  return out;
}

/** Context for a test the athlete scheduled (notebook intent tagged `ftp_test`). Pure; advisory text only. */
export function ftpTestSection(i: { testToday: boolean; testTomorrow: boolean; yesterdayWasTest: boolean }): string[] {
  if (i.testToday) {
    return [
      "FTP TEST DAY: the athlete scheduled an FTP test for today. For this one session the rule against hard sessions in a recovery week is suspended, but the HARD LIMITS and readiness still win (if readiness is low or rest, say so and suggest moving the test). Propose a standard protocol and let the athlete choose it (for example a 20-minute test with FTP about 95% of the average power, or a ramp test), with a proper warm-up and a cool-down. Do not set or change the athlete's FTP yourself: they update it in Intervals after the test. Tell them the result will also reset the key-session progression.",
    ];
  }
  if (i.testTomorrow) return ["FTP TEST TOMORROW: the day before the test keep today easy or rest so the athlete arrives fresh."];
  if (i.yesterdayWasTest) return ["FTP TEST YESTERDAY: the day after the test keep today easy recovery; do not stack another hard session."];
  return [];
}
