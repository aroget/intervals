// apps/backend/agents/progression/progressData.ts
// Glue: load what the pure progression modules need, run them once per planning day, and render the coach sections.
// ADVISORY: every step is wrapped; a failure returns what was computed so far (or empty sections) and logs only the error class.
// Unlike the notebook limits (fail closed), progression must never break planning.
import { db } from "../../db/client.js";
import { loadGoalMilestones, loadPrescribedWorkouts, loadProfile } from "../../db/loaders.js";
import { computeCurrentBlockBounds } from "../../data/processors/cycleTracker.js";
import {
  adherenceRates, classifyDay, commitProfile,
  type AdherenceAct, type AdherenceRx, type DayResult, type Reason,
} from "../../data/processors/adherence.js";
import { workMinutesAchieved } from "../../data/processors/sessionMatch.js";
import { loadFtpTestSettings } from "../../settings/loadSettings.js";
import { addDays, daysBetween } from "../../utils/dates.js";
import { excusedDates } from "../notebook/effects.js";
import { loadNotebook } from "../notebook/store.js";
import type { NotebookItem } from "../notebook/types.js";
import { evaluateFtpTrust, type FtpTrust } from "./ftpTrust.js";
import { evaluateGap, type GapResult } from "./gapCheck.js";
import { computeLadder, workMinutes, type KeySession, type LadderEntry } from "./progression.js";
import { renderProgressContext } from "./progressContext.js";

const WINDOW_DAYS = 90;
const LADDER_DAYS = 28;
const INTERRUPTION_DAYS = 14;
const EFTP_DAYS = 60;
const EFFORT_DAYS = 56;
const MIN_ADHERENCE_EFFORT_SEC = 120;
const MIN_FTP_EFFORT_MIN = 3.5;
const BLOCK_DAYS = 28;
const ID_BATCH = 30;

const errClass = (e: unknown) => (e instanceof Error ? e.name : "error");
const isBike = (sport: string | null | undefined) => /ride|bike|cycl/i.test(sport ?? "");
const toFraction = (v: number | null) => (v === null || v === undefined ? null : v > 3 ? v / 100 : v);
const datePart = (s: string) => s.slice(0, 10);

interface ActRow {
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
  raw_data: Record<string, unknown> | null;
}

export interface ProgressInputs {
  results: DayResult[];
  ladder: LadderEntry[];
  ftp: FtpTrust | null;
  gap: GapResult | null;
  /** Reasons given in the last 14 days, for the coach's tone (not part of the contract's core shape). */
  recentReasons: { tired: number; busy: number; sick: number };
}

const EMPTY_REASONS = { tired: 0, busy: 0, sick: 0 };

function interrupted(items: NotebookItem[], today: string): boolean {
  const from = addDays(today, -INTERRUPTION_DAYS);
  return items.some((i) => {
    if (i.subtype !== "illness" && i.subtype !== "pain") return false;
    const start = i.startsOn ?? datePart(i.createdAt);
    const end = i.endsOn ?? (i.status === "resolved" && i.resolvedAt ? datePart(i.resolvedAt) : today);
    return start <= today && end >= from;
  });
}

async function loadEfforts(activityIds: string[]): Promise<Map<string, { minutes: number; watts: number; seconds: number }[]>> {
  const out = new Map<string, { minutes: number; watts: number; seconds: number }[]>();
  for (let i = 0; i < activityIds.length; i += ID_BATCH) {
    const { data, error } = await db
      .from("activity_intervals")
      .select("activity_id, interval_type, moving_time, average_watts")
      .in("activity_id", activityIds.slice(i, i + ID_BATCH));
    if (error) throw new Error("activity_intervals");
    for (const r of (data ?? []) as { activity_id: string; interval_type: string | null; moving_time: number | null; average_watts: number | null }[]) {
      if (r.interval_type !== "WORK" || r.moving_time === null || r.average_watts === null) continue;
      if (r.moving_time < MIN_ADHERENCE_EFFORT_SEC) continue;
      out.set(r.activity_id, [...(out.get(r.activity_id) ?? []), { minutes: r.moving_time / 60, watts: r.average_watts, seconds: r.moving_time }]);
    }
  }
  return out;
}

export async function loadProgressInputs(athleteId: string, today: string): Promise<ProgressInputs> {
  const out: ProgressInputs = { results: [], ladder: [], ftp: null, gap: null, recentReasons: { ...EMPTY_REASONS } };
  const from = addDays(today, -WINDOW_DAYS);

  let profile: Awaited<ReturnType<typeof loadProfile>>;
  try {
    profile = await loadProfile(athleteId);
  } catch (e) {
    console.warn("[progress] profile unavailable:", errClass(e));
    return out;
  }
  const ftp = profile.ftp ?? null;

  // Adherence + ladder inputs.
  let acts: ActRow[] = [];
  let efforts = new Map<string, { minutes: number; watts: number; seconds: number }[]>();
  let rxRows: Awaited<ReturnType<typeof loadPrescribedWorkouts>> = [];
  let items: NotebookItem[] = [];
  try {
    rxRows = (await loadPrescribedWorkouts(athleteId, { from, to: addDays(today, 7) })).filter((r) => r.intensity !== "rest");
    const { data, error } = await db
      .from("activities")
      .select("id, activity_date, sport, name, duration_secs, tss, intensity_factor, paired_event_id, rpe, session_rpe, raw_data")
      .eq("athlete_id", athleteId)
      .gte("activity_date", from);
    if (error) throw new Error("activities");
    acts = (data ?? []) as ActRow[];
    efforts = await loadEfforts(acts.map((a) => a.id)).catch((e) => {
      console.warn("[progress] intervals unavailable:", errClass(e));
      return efforts;
    });
    items = await loadNotebook(athleteId, { includeInactiveSince: from }).catch((e) => {
      console.warn("[progress] notebook unavailable:", errClass(e));
      return [] as NotebookItem[];
    });
  } catch (e) {
    console.warn("[progress] adherence inputs unavailable:", errClass(e));
    // Fall through: the FTP and gap steps below can still run on what we have.
  }

  // Reasons: the table may not exist until the owner applies the phase 3c migration; treat as empty.
  const reasons = new Map<string, { reason: Reason; activityId: string | null }>();
  try {
    const { data, error } = await db.from("day_reasons").select("day, reason, activity_id").eq("athlete_id", athleteId).gte("day", from);
    if (error) throw new Error("day_reasons");
    for (const r of (data ?? []) as { day: string; reason: Reason; activity_id: string | null }[]) reasons.set(r.day, { reason: r.reason, activityId: r.activity_id });
  } catch (e) {
    console.warn("[progress] day_reasons unavailable:", errClass(e));
  }
  const recentFrom = addDays(today, -INTERRUPTION_DAYS);
  for (const [day, r] of reasons) {
    if (day < recentFrom || day > today) continue;
    if (r.reason === "tired" || r.reason === "busy" || r.reason === "sick") out.recentReasons[r.reason]++;
  }

  const actById = new Map<string, ActRow>();
  const byDate = new Map<string, AdherenceAct[]>();
  for (const a of acts) {
    actById.set(a.id, a);
    const list = byDate.get(a.activity_date) ?? [];
    list.push({
      id: a.id, name: a.name ?? "", pairedEventId: a.paired_event_id, sport: a.sport ?? "", durationSecs: a.duration_secs ?? 0, tss: a.tss,
      intensityFactor: toFraction(a.intensity_factor),
      efforts: (efforts.get(a.id) ?? []).map((e) => ({ minutes: e.minutes, watts: e.watts })),
    });
    byDate.set(a.activity_date, list);
  }

  const rxByDate = new Map<string, AdherenceRx & { energySystem: string | null }>();
  try {
    const excused = excusedDates(items, from, today);
    for (const r of rxRows) {
      if (!r.sport || !r.intensity || r.durationMin === null) continue;
      const phases = ((r.agentOutput as { phases?: AdherenceRx["phases"] } | null)?.phases ?? []) as AdherenceRx["phases"];
      const rx = {
        date: r.workoutDate, sport: r.sport, intensity: r.intensity, durationMin: r.durationMin, sessionType: r.sessionType, phases,
        providerEventId: r.providerEventId ?? null, committed: !!r.committedAt, energySystem: r.energySystem,
      };
      rxByDate.set(r.workoutDate, rx);
      out.results.push(classifyDay(rx, byDate.get(r.workoutDate) ?? [], { today, ftp, excusedByNotebook: excused.has(r.workoutDate), reason: reasons.get(r.workoutDate) ?? null }));
    }
  } catch (e) {
    console.warn("[progress] classification failed:", errClass(e));
  }

  // FTP trust (skipped when there is no profile FTP).
  let ftpDiverged = false;
  if (ftp !== null) {
    try {
      const settings = await loadFtpTestSettings(athleteId);
      const eftpFrom = addDays(today, -EFTP_DAYS);
      const effortFrom = addDays(today, -EFFORT_DAYS);
      const eftp: { date: string; value: number }[] = [];
      const bikeEfforts: { date: string; minutes: number; watts: number }[] = [];
      for (const a of acts) {
        if (!isBike(a.sport)) continue;
        const v = Number((a.raw_data as { icu_rolling_ftp?: unknown } | null)?.icu_rolling_ftp);
        if (a.activity_date >= eftpFrom && Number.isFinite(v) && v > 0) eftp.push({ date: a.activity_date, value: v });
        if (a.activity_date >= effortFrom) {
          for (const e of efforts.get(a.id) ?? []) if (e.minutes >= MIN_FTP_EFFORT_MIN) bikeEfforts.push({ date: a.activity_date, minutes: e.minutes, watts: e.watts });
        }
      }
      let blocksSinceTest: number | null = null;
      if (settings.lastTestOn) {
        blocksSinceTest = profile.cycleStartDate
          ? computeCurrentBlockBounds(profile.cycleStartDate, today).blockNumber - computeCurrentBlockBounds(profile.cycleStartDate, settings.lastTestOn).blockNumber
          : Math.floor(daysBetween(settings.lastTestOn, today) / BLOCK_DAYS);
      }
      out.ftp = evaluateFtpTrust({ profileFtp: ftp, eftp, efforts: bikeEfforts, today, blocksSinceTest, testEveryBlocks: settings.everyBlocks });
      ftpDiverged = out.ftp.state === "diverged";
    } catch (e) {
      console.warn("[progress] ftp check failed:", errClass(e));
    }
  }

  // Ladder from the last 28 days of key sessions.
  try {
    const ladderFrom = addDays(today, -LADDER_DAYS);
    const keys: KeySession[] = [];
    for (const r of out.results) {
      if (r.sessionType !== "key" || r.date < ladderFrom) continue;
      const rx = rxByDate.get(r.date);
      if (!rx?.energySystem) continue;
      const act = r.activityId ? actById.get(r.activityId) : undefined;
      const workPrescribed = workMinutes(rx.phases);
      const actualEfforts = act ? (efforts.get(act.id) ?? []).map((e) => ({ minutes: e.minutes, watts: e.watts })) : [];
      keys.push({
        date: r.date, energySystem: rx.energySystem, sport: r.sport, state: r.state,
        workMinPrescribed: workPrescribed > 0 ? workPrescribed : null,
        workMinActual: act ? (workMinutesAchieved(rx.phases, actualEfforts, ftp) ?? null) : null,
        rpe: act ? (act.rpe ?? act.session_rpe ?? null) : null,
      });
    }
    out.ladder = computeLadder(keys, { interrupted: interrupted(items, today), ftpDiverged });
  } catch (e) {
    console.warn("[progress] ladder failed:", errClass(e));
  }

  // Goal gap from the active FTP milestone.
  if (ftp !== null) {
    try {
      const m = (await loadGoalMilestones(athleteId, { status: "active" })).find((x) => x.metricKey === "ftp");
      if (m) out.gap = evaluateGap({ current: ftp, target: m.targetValue, targetDate: m.targetDate, today });
    } catch (e) {
      console.warn("[progress] gap check failed:", errClass(e));
    }
  }
  return out;
}

export async function buildProgressContext(athleteId: string, today: string): Promise<{ sections: string[]; traceLines: string[] }> {
  try {
    const i = await loadProgressInputs(athleteId, today);
    const weekday = ((new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7) + 1;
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
