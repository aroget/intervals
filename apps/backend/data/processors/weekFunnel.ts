import type { DayState } from "./adherence.js";

export interface FunnelDay { date: string; state: DayState; committed: boolean; key: boolean }
export interface WeekFunnel {
  prescribed: number;
  excused: number;
  pending: number;
  unverified: number;
  committed: number;
  commitRate: number | null;
  doneCommitted: number;
  missedCommitted: number;
  doneGivenCommit: number | null;
  doneUncommitted: number;
  keyPrescribed: number;
  keyDone: number;
}

const isDone = (s: DayState) => s.startsWith("done_");

export function weekFunnel(days: FunnelDay[]): WeekFunnel {
  const prescribed = days.length;
  const excused = days.filter((d) => d.state === "excused").length;
  const pending = days.filter((d) => d.state === "pending").length;
  const unverified = days.filter((d) => d.state === "unverified").length;
  const live = days.filter((d) => d.state !== "excused" && d.state !== "pending" && d.state !== "unverified");
  const committed = live.filter((d) => d.committed).length;
  const denom = prescribed - excused - pending - unverified;
  const doneCommitted = live.filter((d) => d.committed && isDone(d.state)).length;
  const missedCommitted = live.filter((d) => d.committed && d.state === "missed").length;
  const given = doneCommitted + missedCommitted;
  return {
    prescribed,
    excused,
    pending,
    unverified,
    committed,
    commitRate: denom > 0 ? committed / denom : null,
    doneCommitted,
    missedCommitted,
    doneGivenCommit: given > 0 ? doneCommitted / given : null,
    doneUncommitted: live.filter((d) => !d.committed && isDone(d.state)).length,
    keyPrescribed: days.filter((d) => d.key).length,
    keyDone: days.filter((d) => d.key && isDone(d.state)).length,
  };
}
