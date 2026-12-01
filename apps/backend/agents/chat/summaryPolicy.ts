/** Max messages fed to the summariser (bounds cost for very long threads). */
export const MAX_SUMMARY_MESSAGES = 200;

/**
 * Cross-thread chat_summary: written once the thread reaches `firstAt` messages,
 * then refreshed every `step` messages. `lastSummarizedCount` is null when no summary exists yet.
 */
export function shouldRefreshThreadSummary(
  messageCount: number,
  lastSummarizedCount: number | null,
  firstAt = 20,
  step = 20,
): boolean {
  return lastSummarizedCount == null
    ? messageCount >= firstAt
    : messageCount >= lastSummarizedCount + step;
}
