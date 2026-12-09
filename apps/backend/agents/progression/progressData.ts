// apps/backend/agents/progression/progressData.ts
// Glue: load what the pure progression modules need, run them once per planning day, and render the coach sections.
// ADVISORY: every step is wrapped; a failure returns what was computed so far (or empty sections) and logs only the error class.
// Unlike the notebook limits (fail closed), progression must never break planning.
import { db } from "../../db/client.js";
import { loadAthleteToday, loadGoalMilestones, loadPrescribedWorkouts, loadProfile } from "../../db/loaders.js";
import { computeCurrentBlockBounds } from "../../data/processors/cycleTracker.js";
import {
  adherenceRates, classifyDay, commitProfile,
  type AdherenceAct, type AdherenceRx, type DayResult, type Reason,
} from "../../data/processors/adherence.js";
import { loadFtpTestSettings } from "../../settings/loadSettings.js";
import { isMissingTableError } from "../../settings/missingTable.js";
import { addDays, daysBetween } from "../../utils/dates.js";
import { excusedDates } from "../notebook/effects.js";
import { loadEffectThresholds, loadNotebook } from "../notebook/store.js";
import { thresholdValue } from "../../settings/thresholds.js";
import type { NotebookItem } from "../notebook/types.js";
import { evaluateFtpTrust, type FtpTrust } from "./ftpTrust.js";
import { evaluateGap, type GapResult } from "./gapCheck.js";
import { computeLadder, workMinutes, type KeySession, type LadderEntry } from "./progression.js";
import { renderProgressContext } from "./progressContext.js";
import { adherenceMemoKey, effectiveToday, forAdherence, interrupted, isAdherenceKeyOf, ladderWorkMinutes, MIN_ADHERENCE_EFFORT_SEC, MIN_LADDER_EFFORT_SEC, rxKey } from "./progressLogic.js";

const WINDOW_DAYS = 90;
const LADDER_DAYS = 28;
const INTERRUPTION_DAYS = 14;
const EFTP_DAYS = 60;
const EFFORT_DAYS = 56;
const MIN_FTP_EFFORT_MIN = 3.5;
const BLOCK_DAYS = 28;
const ID_BATCH = 10;
const PAGE = 1000; // PostgREST's default row cap
const CACHE_TTL_MS = 60_000;

const errClass = (e: unknown) => (e instanceof Error ? e.name : "error");
const isBike = (sport: string | null | undefined) => /ride|bike|cycl/i.test(sport ?? "");
const toFraction = (v: number | null) => (v === null || v === undefined ? null : v > 3 ? v / 100 : v);

export interface ActRow {
  id: string;
  activity_date: string;
  sport: string | null;
  name: string | null;
  duration_secs: number | null;
  tss: number | null;
  intensity_factor: number | null;
  paired_event_id: string | null;
  rpe: number | null;
  session_rpe: number | null;
}

export type Effort = { minutes: number; watts: number; seconds: number };
type RxWithSystem = AdherenceRx & { energySystem: string | null };

export interface ProgressInputs {
  results: DayResult[];
  ladder: LadderEntry[];
  ftp: FtpTrust | null;
  gap: GapResult | null;
  /** Reasons given in the last 14 days, for the coach's tone (not part of the contract's core shape). */
  recentReasons: { tired: number; busy: number; sick: number };
}

export type ProgressPart = "ladder" | "adherence" | "ftp" | "gap";
export interface ProgressOptions {
  /** Compute only these parts (the ladder implies the adherence work). Default: everything. */
  only?: ProgressPart[];
}

const EMPTY_REASONS = { tired: 0, busy: 0, sick: 0 };

/** Tiny per-process memo so a multi-day replan does not repeat the heavy queries for every planned day. */
const memo = new Map<string, { at: number; value: Promise<unknown> }>();
function memoised<T>(key: string, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [k, v] of memo) if (now - v.at > CACHE_TTL_MS) memo.delete(k);
  const hit = memo.get(key);
  if (hit) return hit.value as Promise<T>;
  const value = load();
  memo.set(key, { at: now, value });
  value.catch(() => memo.delete(key));
  return value;
}

/** WORK intervals of at least `minSeconds` with power, per activity. Filters server-side; pages if a batch hits the row cap. */
async function loadEfforts(activityIds: string[], minSeconds: number): Promise<Map<string, Effort[]>> {
  const out = new Map<string, Effort[]>();
  for (let i = 0; i < activityIds.length; i += ID_BATCH) {
    const ids = activityIds.slice(i, i + ID_BATCH);
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await db
        .from("activity_intervals")
        .select("activity_id, moving_time, average_watts")
        .in("activity_id", ids)
        .eq("interval_type", "WORK")
        .gte("moving_time", minSeconds)
        .not("average_watts", "is", null)
        .order("activity_id")
        .order("id")
        .range(offset, offset + PAGE - 1);
      if (error) throw new Error("activity_intervals");
      const rows = (data ?? []) as { activity_id: string; moving_time: number | null; average_watts: number | null }[];
      for (const r of rows) {
        if (r.moving_time === null || r.average_watts === null) continue;
        out.set(r.activity_id, [...(out.get(r.activity_id) ?? []), { minutes: r.moving_time / 60, watts: r.average_watts, seconds: r.moving_time }]);
      }
      if (rows.length < PAGE) break;
      console.warn("[progress] activity_intervals page full, fetching next page:", rows.length);
    }
  }
  return out;
}

export interface AdherenceBundle {
  profileFtp: number | null;
  results: DayResult[];
  recentReasons: { tired: number; busy: number; sick: number };
  items: NotebookItem[];
  actById: Map<string, ActRow>;
  efforts: Map<string, Effort[]>;
  rxByKey: Map<string, RxWithSystem>;
  profileLoaded: boolean;
  cycleStartDate: string | null;
  /** Names of inputs that failed to load (e.g. "profile", "prescriptions"); non-empty means results must not be trusted as a finding. */
  incomplete: string[];
}

async function computeAdherence(athleteId: string, opts: { asOf: string; from?: string }): Promise<AdherenceBundle> {
  const { asOf } = opts;
  const bundle: AdherenceBundle = {
    profileFtp: null, results: [], recentReasons: { ...EMPTY_REASONS }, items: [], actById: new Map(), efforts: new Map(), rxByKey: new Map(),
    profileLoaded: false, cycleStartDate: null, incomplete: [],
  };
  const from = opts.from ?? addDays(asOf, -WINDOW_DAYS);

  try {
    const profile = await loadProfile(athleteId);
    bundle.profileFtp = profile.ftp ?? null;
    bundle.cycleStartDate = profile.cycleStartDate ?? null;
    bundle.profileLoaded = true;
  } catch (e) {
    console.warn("[progress] profile unavailable:", errClass(e));
    bundle.incomplete.push("profile");
    return bundle;
  }

  let acts: ActRow[] = [];
  let efforts = new Map<string, Effort[]>();
  let rxRows: Awaited<ReturnType<typeof loadPrescribedWorkouts>> = [];
  let stage = "prescriptions";
  try {
    rxRows = (await loadPrescribedWorkouts(athleteId, { from, to: addDays(asOf, 7) })).filter((r) => r.intensity !== "rest");
    stage = "activities";
    const { data, error } = await db
      .from("activities")
      .select("id, activity_date, sport, name, duration_secs, tss, intensity_factor, paired_event_id, rpe, session_rpe")
      .eq("athlete_id", athleteId)
      .gte("activity_date", from);
    if (error) throw new Error("activities");
    acts = (data ?? []) as ActRow[];
    efforts = await loadEfforts(acts.map((a) => a.id), MIN_LADDER_EFFORT_SEC).catch((e) => {
      console.warn("[progress] intervals unavailable:", errClass(e));
      bundle.incomplete.push("intervals");
      return efforts;
    });
    stage = "notebook";
    bundle.items = await loadNotebook(athleteId, { includeInactiveSince: from }).catch((e) => {
      console.warn("[progress] notebook unavailable:", errClass(e));
      bundle.incomplete.push("notebook");
      return [] as NotebookItem[];
    });
  } catch (e) {
    console.warn("[progress] adherence inputs unavailable:", errClass(e));
    bundle.incomplete.push(stage);
  }
  bundle.efforts = efforts;

  // Reasons: the table may not exist until the owner applies the phase 3c migration; treat as empty.
  const reasons = new Map<string, { reason: Reason; activityId: string | null }>();
  try {
    const { data, error } = await db.from("day_reasons").select("day, reason, activity_id").eq("athlete_id", athleteId).gte("day", from);
    if (error) {
      // Only a missing table (migration not applied yet) is "no reasons"; any other failure makes excusals unknown.
      if (!isMissingTableError(error)) bundle.incomplete.push("day_reasons");
      throw new Error("day_reasons");
    }
    for (const r of (data ?? []) as { day: string; reason: Reason; activity_id: string | null }[]) reasons.set(r.day, { reason: r.reason, activityId: r.activity_id });
  } catch (e) {
    console.warn("[progress] day_reasons unavailable:", errClass(e));
    if (!bundle.incomplete.includes("day_reasons") && !(e instanceof Error && e.message === "day_reasons")) bundle.incomplete.push("day_reasons"); // a thrown network error
  }
  const recentFrom = addDays(asOf, -INTERRUPTION_DAYS);
  for (const [day, r] of reasons) {
    if (day < recentFrom || day > asOf) continue;
    if (r.reason === "tired" || r.reason === "busy" || r.reason === "sick") bundle.recentReasons[r.reason]++;
  }

  const byDate = new Map<string, AdherenceAct[]>();
  for (const a of acts) {
    bundle.actById.set(a.id, a);
    const list = byDate.get(a.activity_date) ?? [];
    list.push({
      id: a.id, name: a.name ?? "", pairedEventId: a.paired_event_id, sport: a.sport ?? "", durationSecs: a.duration_secs ?? 0, tss: a.tss,
      intensityFactor: toFraction(a.intensity_factor),
      efforts: forAdherence(efforts.get(a.id) ?? []).map((e) => ({ minutes: e.minutes, watts: e.watts })),
    });
    byDate.set(a.activity_date, list);
  }

  try {
    const excused = excusedDates(bundle.items, from, asOf);
    const sessionsPerDay = new Map<string, number>();
    for (const r of rxRows) sessionsPerDay.set(r.workoutDate, (sessionsPerDay.get(r.workoutDate) ?? 0) + 1);
    for (const r of rxRows) {
      if (!r.sport || !r.intensity || r.durationMin === null) continue;
      const phases = ((r.agentOutput as { phases?: AdherenceRx["phases"] } | null)?.phases ?? []) as AdherenceRx["phases"];
      const rx = {
        date: r.workoutDate, sport: r.sport, intensity: r.intensity, durationMin: r.durationMin, sessionType: r.sessionType, phases,
        providerEventId: r.providerEventId ?? null, committed: !!r.committedAt, energySystem: r.energySystem,
      };
      bundle.rxByKey.set(rxKey(r.workoutDate, r.sport), rx);
      bundle.results.push(classifyDay(rx, byDate.get(r.workoutDate) ?? [], { today: asOf, ftp: bundle.profileFtp, excusedByNotebook: excused.has(r.workoutDate), reason: reasons.get(r.workoutDate) ?? null, sessionsThatDay: sessionsPerDay.get(r.workoutDate) ?? 1 }));
    }
  } catch (e) {
    console.warn("[progress] classification failed:", errClass(e));
    bundle.incomplete.push("classification");
  }
  return bundle;
}

/** Lighter loader for callers that only need the per-day adherence results (no FTP, gap or ladder). */
export async function loadAdherenceResults(athleteId: string, asOf: string): Promise<DayResult[]> {
  return (await loadAdherenceBundle(athleteId, { asOf })).results;
}

/** The full adherence bundle for an explicit window (`from` defaults to asOf - 90 days). Memoised per (athlete, asOf, from); `fresh` bypasses the memo. */
export function loadAdherenceBundle(athleteId: string, opts: { asOf: string; from?: string; fresh?: boolean }): Promise<AdherenceBundle> {
  const from = opts.from ?? addDays(opts.asOf, -WINDOW_DAYS);
  const key = adherenceMemoKey(athleteId, opts.asOf, from);
  if (opts.fresh) memo.delete(key);
  return memoised(key, () => computeAdherence(athleteId, { asOf: opts.asOf, from }));
}

/** Drop this athlete's memoised adherence (after a reason tap). Per process only: other serverless instances expire within the TTL. */
export function invalidateAdherence(athleteId: string): number {
  let n = 0;
  for (const k of [...memo.keys()]) if (isAdherenceKeyOf(k, athleteId)) { memo.delete(k); n++; }
  return n;
}

/** FTP evidence: Intervals' rolling eFTP of recent bike activities (a JSON-path field, not the whole raw_data) and their hard efforts. */
async function loadFtpEvidence(athleteId: string, asOf: string): Promise<{ eftp: { date: string; value: number }[]; bikeEfforts: { date: string; minutes: number; watts: number }[] }> {
  const eftpFrom = addDays(asOf, -EFTP_DAYS);
  const effortFrom = addDays(asOf, -EFFORT_DAYS);
  const { data, error } = await db
    .from("activities")
    .select("id, activity_date, sport, ftp:raw_data->icu_rolling_ftp")
    .eq("athlete_id", athleteId)
    .gte("activity_date", eftpFrom);
  if (error) throw new Error("activities");
  const bike = ((data ?? []) as { id: string; activity_date: string; sport: string | null; ftp: unknown }[]).filter((a) => isBike(a.sport));
  const eftp: { date: string; value: number }[] = [];
  for (const a of bike) {
    const v = Number(a.ftp);
    if (Number.isFinite(v) && v > 0) eftp.push({ date: a.activity_date, value: v });
  }
  const effortActs = bike.filter((a) => a.activity_date >= effortFrom);
  const efforts = await loadEfforts(effortActs.map((a) => a.id), MIN_ADHERENCE_EFFORT_SEC).catch((e) => {
    console.warn("[progress] intervals unavailable:", errClass(e));
    return new Map<string, Effort[]>();
  });
  const bikeEfforts: { date: string; minutes: number; watts: number }[] = [];
  for (const a of effortActs) {
    for (const e of efforts.get(a.id) ?? []) if (e.minutes >= MIN_FTP_EFFORT_MIN) bikeEfforts.push({ date: a.activity_date, minutes: e.minutes, watts: e.watts });
  }
  return { eftp, bikeEfforts };
}

/** `asOf` is the day history is judged as of (see `effectiveToday`); it is never later than the athlete's real today. */
export async function loadProgressInputs(athleteId: string, asOf: string, opts: ProgressOptions = {}): Promise<ProgressInputs> {
  const want = (p: ProgressPart) => !opts.only || opts.only.includes(p) || (p === "adherence" && opts.only.includes("ladder"));
  const out: ProgressInputs = { results: [], ladder: [], ftp: null, gap: null, recentReasons: { ...EMPTY_REASONS } };

  let profile: Awaited<ReturnType<typeof loadProfile>>;
  try {
    profile = await loadProfile(athleteId);
  } catch (e) {
    console.warn("[progress] profile unavailable:", errClass(e));
    return out;
  }
  const ftp = profile.ftp ?? null;
  const needBundle = want("adherence") || want("ladder");
  const bundle = needBundle ? await loadAdherenceBundle(athleteId, { asOf }) : null;
  if (bundle && want("adherence")) {
    out.results = bundle.results;
    out.recentReasons = bundle.recentReasons;
  }

  // FTP trust (skipped when there is no profile FTP).
  let ftpDiverged = false;
  if (ftp !== null && (want("ftp") || want("ladder"))) {
    try {
      const settings = await loadFtpTestSettings(athleteId);
      const evidence = await memoised(`ftp|${athleteId}|${asOf}`, () => loadFtpEvidence(athleteId, asOf));
      let blocksSinceTest: number | null = null;
      if (settings.lastTestOn) {
        blocksSinceTest = profile.cycleStartDate
          ? computeCurrentBlockBounds(profile.cycleStartDate, asOf).blockNumber - computeCurrentBlockBounds(profile.cycleStartDate, settings.lastTestOn).blockNumber
          : Math.floor(daysBetween(settings.lastTestOn, asOf) / BLOCK_DAYS);
      }
      const trust = evaluateFtpTrust({ profileFtp: ftp, eftp: evidence.eftp, efforts: evidence.bikeEfforts, today: asOf, blocksSinceTest, testEveryBlocks: settings.everyBlocks });
      ftpDiverged = trust.state === "diverged";
      if (want("ftp")) out.ftp = trust;
    } catch (e) {
      console.warn("[progress] ftp check failed:", errClass(e));
    }
  }

  // Ladder from the last 28 days of key sessions.
  if (bundle && want("ladder")) {
    try {
      const ladderFrom = addDays(asOf, -LADDER_DAYS);
      const keys: KeySession[] = [];
      const painStopSeverity = await loadEffectThresholds(athleteId).then((t) => t.painStopSeverity).catch(() => thresholdValue("notebook.pain_stop_severity"));
      for (const r of bundle.results) {
        if (r.sessionType !== "key" || r.date < ladderFrom) continue;
        const rx = bundle.rxByKey.get(rxKey(r.date, r.sport));
        if (!rx?.energySystem) continue;
        const act = r.activityId ? bundle.actById.get(r.activityId) : undefined;
        const workPrescribed = workMinutes(rx.phases);
        // Clearly powered: a bike ride with an intensity factor. Only trusted when the intervals load succeeded.
        const hadPower = !!act && isBike(act.sport) && act.intensity_factor !== null && !bundle.incomplete.includes("intervals");
        const actualEfforts = act ? (bundle.efforts.get(act.id) ?? []).map((e) => ({ minutes: e.minutes, watts: e.watts })) : [];
        keys.push({
          date: r.date, energySystem: rx.energySystem, sport: r.sport, state: r.state,
          workMinPrescribed: workPrescribed > 0 ? workPrescribed : null,
          workMinActual: act ? ladderWorkMinutes(rx.phases, actualEfforts, ftp, hadPower) : null,
          rpe: act ? (act.rpe ?? act.session_rpe ?? null) : null,
          reason: r.reason,
        });
      }
      out.ladder = computeLadder(keys, { interrupted: interrupted(bundle.items, asOf, { windowDays: INTERRUPTION_DAYS, painStopSeverity }), ftpDiverged, asOf });
    } catch (e) {
      console.warn("[progress] ladder failed:", errClass(e));
    }
  }

  // Goal gap from the active FTP milestone.
  if (ftp !== null && want("gap")) {
    try {
      const m = (await loadGoalMilestones(athleteId, { status: "active" })).find((x) => x.metricKey === "ftp");
      if (m) out.gap = evaluateGap({ current: ftp, target: m.targetValue, targetDate: m.targetDate, today: asOf });
    } catch (e) {
      console.warn("[progress] gap check failed:", errClass(e));
    }
  }
  return out;
}

/** `date` is the day being planned (used for the weekday hint); history is judged as of min(date, the athlete's real today). */
export async function buildProgressContext(athleteId: string, date: string, opts: ProgressOptions = {}): Promise<{ sections: string[]; traceLines: string[] }> {
  try {
    const realToday = await loadAthleteToday(athleteId).catch(() => null);
    const asOf = effectiveToday(date, realToday);
    const i = await loadProgressInputs(athleteId, asOf, opts);
    const weekday = ((new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7) + 1;
    const rates = i.results.length ? adherenceRates(i.results) : null;
    const sections = renderProgressContext({
      ladder: i.ladder, ftp: i.ftp, gap: i.gap, adherence: rates, profile: commitProfile(i.results), recentReasons: i.recentReasons, weekday,
    });
    const traceLines: string[] = [];
    for (const l of i.ladder) {
      if (l.targetWorkMin !== null) traceLines.push(`${l.energySystem} key-session target ~${l.targetWorkMin} min (${l.state})`);
    }
    if (i.ftp?.testDue) traceLines.push("FTP check: test recommended");
    else if (i.ftp && i.ftp.state !== "consistent") traceLines.push(`FTP check: ${i.ftp.state}`);
    if (i.gap && (i.gap.verdict === "stretch" || i.gap.verdict === "unlikely" || i.gap.verdict === "past_due")) traceLines.push(`Goal gap: ${i.gap.verdict}`);
    return { sections, traceLines: traceLines.slice(0, 3) };
  } catch (e) {
    console.warn("[progress] context unavailable:", errClass(e));
    return { sections: [], traceLines: [] };
  }
}
