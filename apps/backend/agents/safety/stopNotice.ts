// apps/backend/agents/safety/stopNotice.ts
// The fixed notice for a chat symptom stop. It only claims a pause when one is really recorded. No diagnosis, no model text.
const BASE =
  "What you describe can be a sign of something that needs medical attention. Please stop training for now and talk to a doctor or emergency services, especially if it is happening now.";

export const SYMPTOM_NOTICE = `${BASE} I have paused all intense workouts until you tell me you are cleared. I am not a medical service.`;
export const SYMPTOM_NOTICE_NO_PAUSE = `${BASE} Please do not do hard efforts until you have been checked. I could not record a pause on my side. I am not a medical service.`;

interface OpsResult {
  applied: unknown[];
  rejected: { reason: string }[];
}

/** True when a pause exists: something was written, or an identical active item already was (duplicate). */
export function pauseRecorded(result: OpsResult | null): boolean {
  if (!result) return false;
  return result.applied.length > 0 || result.rejected.some((r) => r.reason === "duplicate");
}

export type StopReplace = "replaced" | "replaced_sync_pending" | "none" | "failed" | "done_already";
const PAUSED = " I have paused all intense workouts until you tell me you are cleared";
const END = " I am not a medical service.";

export function stopNotice(result: OpsResult | null, replace: StopReplace = "none"): string {
  if (!pauseRecorded(result)) return SYMPTOM_NOTICE_NO_PAUSE;
  // Only promise what stays true after the morning cron: it may turn an unlocked rest row into an EASY session, never harder.
  const NOW_REST = ": today's workout is now rest, and until then any plan will be easy at most.";
  if (replace === "replaced") return `${BASE}${PAUSED}${NOW_REST}${END}`;
  if (replace === "replaced_sync_pending") return `${BASE}${PAUSED}${NOW_REST} Your Intervals calendar will update at the next sync.${END}`;
  if (replace === "done_already") return `${BASE}${PAUSED} (any new plan will be easy at most). The workout planned for today was already done, so I did not change it.${END}`;
  if (replace === "failed") return `${BASE}${PAUSED} (any new plan will be easy at most), but I could not change today's workout: please do not do it.${END}`;
  return SYMPTOM_NOTICE;
}
