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

export const stopNotice = (result: OpsResult | null): string => (pauseRecorded(result) ? SYMPTOM_NOTICE : SYMPTOM_NOTICE_NO_PAUSE);
