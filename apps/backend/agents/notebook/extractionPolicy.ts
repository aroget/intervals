// apps/backend/agents/notebook/extractionPolicy.ts
// Pure: when the extraction watermark may move after a run. Never deletes messages; skipping only means "not extracted".
export const MAX_RETRY_AGE_MS = 48 * 3600_000;

export function watermarkAfter(o: { applied: number; failed: number; oldestMessageAt: string; now: Date; threw: boolean }): "advance" | "hold" {
  if (!o.threw && o.failed === 0) return "advance";
  // Any failure (partial or total) is retried so no fact is lost; the applied ops come back as duplicates. Bounded by age.
  return o.now.getTime() - Date.parse(o.oldestMessageAt) >= MAX_RETRY_AGE_MS ? "advance" : "hold";
}
