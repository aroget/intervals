// apps/backend/agents/review/reviewDeps.ts
// Glue: load everything buildWeekReview needs for one cycle week. READ-ONLY (no writes anywhere).
// Never logs notebook text; logs counts and error class names only.
import { db } from "../../db/client.js";
import { loadProfile } from "../../db/loaders.js";
import { cycleWeekBounds } from "../../data/processors/cycleTracker.js";
import { weekFunnel, type FunnelDay } from "../../data/processors/weekFunnel.js";
import { hrvStatus, sleepStatus, type DayValue } from "../../data/processors/wellnessWeek.js";
import { workMinutesAchieved } from "../../data/processors/sessionMatch.js";
import { estimateTss } from "../../data/processors/workoutAdapter.js";
import { loadAthleteSettings } from "../../settings/loadSettings.js";
import { thresholdValue, type ThresholdKey } from "../../settings/thresholds.js";
import { addDays } from "../../utils/dates.js";
import { excusedDates } from "../notebook/effects.js";
import { loadNotebook } from "../notebook/store.js";
import { INTERRUPTION_SUBTYPES, type NotebookItem } from "../notebook/types.js";
import { loadAdherenceBundle } from "../progression/progressData.js";
import { rxKey } from "../progression/progressLogic.js";
import { countEasyRpe, mergeIncomplete, priorWeekTss, prescribedWorkMin, shortfallCandidates, shortfallEvaluable, shortfallVerdict, sumTss, type TssRow } from "./reviewLogic.js";
import type { ReviewThresholds, Stressor, WeekReviewInput } from "./weekReview.js";

const PAGE = 1000;
const TSS_LOOKBACK_DAYS = 42;
const WELLNESS_LOOKBACK_DAYS = 60;
const errClass = (e: unknown) => (e instanceof Error ? e.name : "error");
const isBike = (sport: string | null | undefined) => /ride|bike|cycl/i.test(sport ?? "");
const isDone = (s: string) => s.startsWith("done_");
const min = (a: string, b: string) => (a < b ? a : b);

export interface WeekSpec { weekStart: string; weekEnd: string; weekNumber: 1 | 2 | 3 | 4 }
export interface LoadedWeek { input: WeekReviewInput; thresholds: ReviewThresholds; snapshot: Record<string, number> }

async function paged<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>, label: string): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await build(offset, offset + PAGE - 1);
    if (error) throw new Error(label);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

/** `{ incomplete }` means some input failed to load: nothing is derived from partial data (UNKNOWN, not a finding). */
export type WeekLoad = LoadedWeek | { incomplete: string[] };

export async function loadWeekInput(athleteId: string, week: WeekSpec, today: string): Promise<WeekLoad | null> {
  let profile: Awaited<ReturnType<typeof loadProfile>>;
  try {
    profile = await loadProfile(athleteId);
  } catch (e) {
    console.warn("[review] profile unavailable:", errClass(e));
    return null;
  }
  const cycleStart = profile.cycleStartDate ?? null;
  if (!cycleStart) {
    console.warn("[review] no cycle start date; cannot review weeks");
    return null;
  }
  const { weekStart, weekEnd } = week;

  // Thresholds (resolved once; snapshot keeps the numbers for later storage).
  const settings = await loadAthleteSettings(athleteId);
  const t = (k: ThresholdKey) => thresholdValue(k, settings);
  const thresholds: ReviewThresholds = {
    loadWeekRatio: t("review.load_week_ratio"), loadMinPriorWeeks: t("review.load_min_prior_weeks"),
    rpeHigh: t("review.rpe_high"), rpeEasySessions: t("review.rpe_easy_sessions"),
    shortfallCount: t("review.shortfall_count"), minUsableFlags: t("review.min_usable_flags"),
    adherenceMissedCommitted: t("review.adherence_missed_committed"), adherenceMinCommitted: t("review.adherence_min_committed"),
    adherenceDoneGivenCommit: t("review.adherence_done_given_commit"),
  };
  const baselineDays = t("review.hrv_baseline_days");
  const minBaseline = t("review.hrv_min_baseline"); // no sleep-specific key: sleep reuses the HRV minimum baseline
  const minWeekDaysHrv = t("review.hrv_min_week_days");
  const sleepMinNights = t("review.sleep_min_nights");
  const swcSd = t("review.hrv_swc_sd");
  const daysBelow = t("review.hrv_days_below");
  const sleepSd = t("review.sleep_sd");
  const shortfallRatio = t("review.shortfall_ratio");
  const minRepSec = t("review.shortfall_min_rep_sec");
  const snapshot: Record<string, number> = {
    ...thresholds, hrvBaselineDays: baselineDays, minBaseline, hrvMinWeekDays: minWeekDaysHrv, sleepMinNights,
    hrvSwcSd: swcSd, hrvDaysBelow: daysBelow, sleepSd, shortfallRatio, shortfallMinRepSec: minRepSec,
  };

  // Notebook: stressors for the week, illness weeks for the prior-load baseline.
  const failed: string[] = [];
  const fail = (part: string, e?: unknown) => {
    failed.push(part);
    console.warn("[review] load failed:", part, e === undefined ? "" : errClass(e));
  };
  let items: NotebookItem[] = [];
  try {
    items = await loadNotebook(athleteId, { includeInactiveSince: addDays(weekStart, -TSS_LOOKBACK_DAYS) });
  } catch (e) {
    fail("notebook", e);
  }
  const stressorItems = items.filter(
    (i) => (i.kind === "constraint" || i.kind === "health") && i.subtype !== null && INTERRUPTION_SUBTYPES.includes(i.subtype),
  );
  const overlaps = (i: NotebookItem, from: string, to: string) => excusedDates([i], from, to).size > 0; // cycle tracking is excluded there
  const stressors: Stressor[] = stressorItems.filter((i) => overlaps(i, weekStart, weekEnd)).map((i) => ({ id: i.id, kind: i.kind, subtype: i.subtype }));
  const hadIllness = (from: string, to: string) => stressorItems.some((i) => i.subtype === "illness" && overlaps(i, from, to));
  const ftpTestDays = new Set(items.filter((i) => i.tags?.includes("ftp_test") && i.startsOn).map((i) => i.startsOn as string));

  // Adherence and funnel.
  const bundle = await loadAdherenceBundle(athleteId, { asOf: min(today, addDays(weekEnd, 1)), from: weekStart });
  const bundleFailed = mergeIncomplete(bundle.incomplete, bundle.profileLoaded ? [] : ["profile"]);
  const results = bundle.results.filter((r) => r.date >= weekStart && r.date <= weekEnd);
  const days: FunnelDay[] = [];
  const weekRx: NonNullable<ReturnType<typeof bundle.rxByKey.get>>[] = [];
  for (const r of results) {
    const rx = bundle.rxByKey.get(rxKey(r.date, r.sport));
    if (rx) weekRx.push(rx);
    days.push({
      date: r.date, state: r.state, key: rx?.sessionType === "key",
      committed: (!!rx?.committed && !!rx.providerEventId) || r.state === "done_named",
    });
  }
  const funnel = weekFunnel(days);

  // Wellness.
  const wFrom = addDays(weekStart, -WELLNESS_LOOKBACK_DAYS);
  let wRows: { log_date: string; hrv: number | null; sleep_hours: number | null }[] = [];
  try {
    wRows = await paged<{ log_date: string; hrv: number | null; sleep_hours: number | null }>(
      (a, b) => db.from("wellness_logs").select("log_date, hrv, sleep_hours").eq("athlete_id", athleteId).gte("log_date", wFrom).lte("log_date", weekEnd).order("log_date").range(a, b),
      "wellness_logs",
    );
  } catch (e) {
    fail("wellness", e);
  }
  const hrvPts: DayValue[] = wRows.map((r) => ({ date: r.log_date, value: r.hrv }));
  const sleepPts: DayValue[] = wRows.map((r) => ({ date: r.log_date, value: r.sleep_hours }));
  const hrv = hrvStatus(hrvPts, weekStart, weekEnd, { baselineDays, minBaseline, minWeekDays: minWeekDaysHrv, swcSd, daysBelow });
  const sleep = sleepStatus(sleepPts, weekStart, weekEnd, { baselineDays, minBaseline, minWeekDays: sleepMinNights, sd: sleepSd });

  // Load.
  const tssFrom = addDays(weekStart, -TSS_LOOKBACK_DAYS);
  let tssRows: TssRow[] = [];
  try {
    tssRows = (await paged<{ activity_date: string; tss: number | null }>(
      (a, b) => db.from("activities").select("activity_date, tss").eq("athlete_id", athleteId).gte("activity_date", tssFrom).lte("activity_date", weekEnd).order("activity_date").range(a, b),
      "activities",
    )).map((r) => ({ date: r.activity_date, tss: r.tss }));
  } catch (e) {
    fail("load", e);
  }
  const weekTss = sumTss(tssRows, weekStart, weekEnd);
  const priorTss = priorWeekTss(weekStart, tssRows, (ws) => cycleWeekBounds(cycleStart, ws).weekNumber, hadIllness);
  const suggestedTss = weekRx.length ? weekRx.reduce((a, r) => a + estimateTss(r.sport, r.intensity, r.durationMin), 0) : null;

  // RPE (easy done sessions) and shortfall (done + committed key bike sessions with power).
  const doneResults = results.filter((r) => isDone(r.state));
  const rpeSessions = doneResults.flatMap((r) => {
    const rx = bundle.rxByKey.get(rxKey(r.date, r.sport));
    const act = r.activityId ? bundle.actById.get(r.activityId) : undefined;
    return rx && act ? [{ intensity: rx.intensity, rpe: act.rpe, sessionRpe: act.session_rpe }] : [];
  });
  const rpe = countEasyRpe(rpeSessions, thresholds.rpeHigh);

  const candidates = shortfallCandidates(
    results.map((r, i) => ({ date: r.date, state: r.state, sport: r.sport, activityId: r.activityId, committed: days[i].committed, key: days[i].key })),
    ftpTestDays, isBike,
  );
  const actFtp = new Map<string, number | null>();
  const ids = candidates.map((r) => r.activityId as string);
  if (ids.length) {
    const { data, error } = await db.from("activities").select("id, ftp:raw_data->icu_ftp").in("id", ids);
    if (error) {
      console.warn("[review] activity ftp unavailable:", (error as { code?: string }).code ?? "error");
      failed.push("shortfall");
    }
    for (const a of (data ?? []) as { id: string; ftp: unknown }[]) {
      const v = Number(a.ftp);
      actFtp.set(a.id, Number.isFinite(v) && v > 0 ? v : null);
    }
  }
  const incomplete = mergeIncomplete(bundleFailed, failed);
  if (incomplete.length) {
    console.warn("[review] week incomplete, not reviewed:", incomplete.join(","));
    return { incomplete };
  }
  let evaluated = 0;
  let count = 0;
  for (const r of candidates) {
    const rx = bundle.rxByKey.get(rxKey(r.date, r.sport));
    const ftp = actFtp.get(r.activityId as string) ?? null;
    const efforts = (bundle.efforts.get(r.activityId as string) ?? []).map((e) => ({ minutes: e.minutes, watts: e.watts }));
    if (!rx || ftp === null || efforts.length === 0 || !shortfallEvaluable(rx.phases, minRepSec)) continue; // no power data or FTP: not evaluated
    const verdict = shortfallVerdict(workMinutesAchieved(rx.phases, efforts, ftp), prescribedWorkMin(rx.phases), shortfallRatio);
    if (verdict === null) continue;
    evaluated++;
    if (verdict) count++;
  }

  return { input: { funnel, hrv, sleep, load: { weekTss, priorTss, suggestedTss }, rpe, shortfalls: { evaluated, count }, stressors }, thresholds, snapshot };
}
