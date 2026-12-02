// apps/backend/scripts/weekReview.ts
// Dry run of the weekly review (default, read-only: nothing is stored).
// Usage: pnpm week-review --week <YYYY-MM-DD>   |   pnpm week-review --backtest [--weeks N]
//        pnpm week-review --write   (runs the real boundary step: upserts week_reviews; the cron does this daily unless --no-boundary)
import "dotenv/config";
import { loadProfile } from "../db/loaders.js";
import { cycleWeekBounds } from "../data/processors/cycleTracker.js";
import { weekLine } from "../agents/review/reviewLogic.js";
import { loadWeekInput } from "../agents/review/reviewDeps.js";
import { buildWeekReview, explainReview, type FlagName, type WeekReview } from "../agents/review/weekReview.js";
import { runWeekBoundary } from "../agents/review/weekBoundaryRunner.js";
import { addDays, todayFor } from "../utils/dates.js";

const athleteId = process.env.INTERVALS_ATHLETE_ID;
if (!athleteId) throw new Error("INTERVALS_ATHLETE_ID must be set");
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const FLAGS: FlagName[] = ["hrv_suppressed", "sleep_debt", "load_stress", "subjective_strain", "easier_than_prescribed"];
const sym = (v: boolean | null) => (v === null ? "-" : v ? "T" : "F");
const pct = (v: number | null) => (v === null ? "  - " : `${Math.round(v * 100)}%`.padStart(4));

if (process.argv.includes("--write")) {
  console.log("week boundary:", JSON.stringify(await runWeekBoundary(athleteId)));
  process.exit(0);
}

const profile = await loadProfile(athleteId);
const today = todayFor(profile.timezone ?? "UTC", new Date());
const cycleStart = profile.cycleStartDate;
if (!cycleStart) throw new Error("profile has no cycle start date");

async function review(date: string) {
  const w = cycleWeekBounds(cycleStart as string, date);
  const loaded = await loadWeekInput(athleteId as string, w, today);
  if (!loaded) return null;
  if ("incomplete" in loaded) return { w, incomplete: loaded.incomplete };
  return { w, incomplete: null, loaded, review: buildWeekReview(loaded.input, loaded.thresholds) };
}

if (process.argv.includes("--backtest")) {
  const n = Number(arg("--weeks") ?? 12);
  if (!Number.isInteger(n) || n < 1) throw new Error("--weeks must be a positive integer");
  const lastEnd = addDays(cycleWeekBounds(cycleStart, today).weekStart, -1);
  const tally: Record<FlagName, { t: number; f: number; n: number }> = Object.fromEntries(FLAGS.map((k) => [k, { t: 0, f: 0, n: 0 }])) as never;
  let incompleteWeeks = 0;
  console.log("weekStart  wk tier         cause       flags(hrv,sleep,load,rpe,easier)  commit  doneGivenCommit");
  for (let i = 0; i < n; i++) {
    const r = await review(addDays(lastEnd, -7 * i));
    if (!r) break;
    if (r.incomplete) {
      incompleteWeeks++;
      console.log(weekLine(r.w.weekStart, r.w.weekNumber, { incomplete: r.incomplete }));
      continue;
    }
    const f = r.review.metrics.funnel;
    const flags: WeekReview["flags"] = r.review.flags;
    for (const k of FLAGS) {
      if (flags[k] === true) tally[k].t++;
      else if (flags[k] === false) tally[k].f++;
      else tally[k].n++;
    }
    console.log(weekLine(r.w.weekStart, r.w.weekNumber, {
      tier: r.review.tier, cause: r.review.cause, flags: FLAGS.map((k) => sym(flags[k])).join(" "), commit: pct(f.commitRate), doneGivenCommit: pct(f.doneGivenCommit),
    }));
  }
  console.log("\nflag summary (weeks true / false / null):");
  for (const k of FLAGS) console.log(`  ${k.padEnd(24)} ${tally[k].t} / ${tally[k].f} / ${tally[k].n}`);
  console.log(`weeks incomplete (not counted above): ${incompleteWeeks}`);
} else {
  const date = arg("--week");
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("usage: --week <YYYY-MM-DD> | --backtest [--weeks N]");
  const r = await review(date);
  if (!r) throw new Error("could not load week input");
  if (r.incomplete) {
    console.log(weekLine(r.w.weekStart, r.w.weekNumber, { incomplete: r.incomplete }));
    process.exit(0);
  }
  console.log(`week ${r.w.weekStart}..${r.w.weekEnd} (week ${r.w.weekNumber})`);
  console.log(JSON.stringify({ flags: r.review.flags, tier: r.review.tier, cause: r.review.cause, usable: r.review.usable, metrics: r.review.metrics, stressors: r.review.stressors }, null, 2));
  console.log(explainReview(r.review).join("\n"));
  console.log("thresholds:", JSON.stringify(r.loaded.snapshot));
}
