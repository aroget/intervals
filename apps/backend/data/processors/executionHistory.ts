/**
 * Pairs completed activities with the prescriptions they were meant to
 * fulfill, filtered to "key" sessions, so the Coach Agent can see how
 * recent quality sessions actually went before prescribing another one of
 * the same type — closing the loop that daily.ts's execution_tag (a
 * deterministic pass/fail signal) and chat's saveWorkoutReflection tool
 * (the athlete's own qualitative account) both feed into.
 *
 * Deliberately NOT filtered to one specific sport+energySystem combo up
 * front: the Coach Agent decides today's sport/energySystem itself, so we
 * can't know in advance which history is relevant without a second LLM
 * pass. Instead this unconditionally returns the last few key sessions per
 * discipline — cheap (just DB reads), same unconditional-injection pattern
 * already used for recentActivities/recoveryPatterns/compliance in
 * coach/prompt.ts.
 */
import { loadActivities, loadPrescribedWorkouts } from "../../db/loaders.js";

export interface SessionExecutionSummary {
  date: string;
  sport: string;
  energySystem: string | null;
  intensity: string | null;
  prescribedDurationMin: number | null;
  actualDurationMin: number | null;
  tss: number | null;
  rpe: number | null;
  executionTag: string | null;
  reflectionNote: string | null;
  athleteComments: string | null;
}

/**
 * Returns the last `limitPerSport` key sessions for each sport, newest
 * first within each sport group, across the trailing `daysBack` window.
 */
export async function getRecentKeySessions(
  athleteId: string,
  daysBack = 60,
  limitPerSport = 2,
): Promise<SessionExecutionSummary[]> {
  const [prescriptions, activities] = await Promise.all([
    loadPrescribedWorkouts(athleteId, { daysBack }),
    loadActivities(athleteId, daysBack),
  ]);

  const keySessions = prescriptions.filter((p) => p.sessionType === "key");

  const bySport = new Map<string, SessionExecutionSummary[]>();
  for (const prescription of keySessions) {
    const activity = activities.find(
      (a) => a.activityDate === prescription.workoutDate,
    );
    const sport = prescription.sport ?? activity?.sport;
    if (!sport) continue;

    const summary: SessionExecutionSummary = {
      date: prescription.workoutDate,
      sport,
      energySystem: prescription.energySystem,
      intensity: prescription.intensity,
      prescribedDurationMin: prescription.durationMin,
      actualDurationMin:
        activity?.durationSecs != null
          ? Math.round(activity.durationSecs / 60)
          : null,
      tss: activity?.tss ?? null,
      rpe: activity?.rpe ?? null,
      executionTag: activity?.executionTag ?? null,
      reflectionNote: activity?.reflectionNote ?? null,
      athleteComments: activity?.athleteComments ?? null,
    };

    const existing = bySport.get(sport) ?? [];
    existing.push(summary);
    bySport.set(sport, existing);
  }

  const result: SessionExecutionSummary[] = [];
  for (const sessions of bySport.values()) {
    // Ascending from the loaders — reverse for newest-first, then cap.
    result.push(...sessions.reverse().slice(0, limitPerSport));
  }
  return result;
}
