// apps/backend/agents/notebook/extractionPolicy.ts
// Pure: when the extraction watermark may move after a run. Never deletes messages; skipping only means "not extracted".
export const MAX_RETRY_AGE_MS = 48 * 3600_000;

export function watermarkAfter(o: { applied: number; failed: number; oldestMessageAt: string; now: Date; threw: boolean }): "advance" | "hold" {
  if (!o.threw && o.failed === 0) return "advance";
  // Any failure (partial or total) is retried so no fact is lost; the applied ops come back as duplicates. Bounded by age.
  return o.now.getTime() - Date.parse(o.oldestMessageAt) >= MAX_RETRY_AGE_MS ? "advance" : "hold";
}

/**
 * The seq the watermark may move to (null = hold). Success: the last row. Failure: only past rows already
 * MAX_RETRY_AGE_MS old; newer rows in the batch are retried next run. Rows are in seq order.
 */
export function advanceSeqAfter(o: { rows: { seq: number; createdAt: string }[]; failed: number; threw: boolean; now: Date }): number | null {
  if (!o.rows.length) return null;
  if (!o.threw && o.failed === 0) return o.rows[o.rows.length - 1].seq;
  let to: number | null = null;
  for (const r of o.rows) {
    if (o.now.getTime() - Date.parse(r.createdAt) >= MAX_RETRY_AGE_MS) to = r.seq;
    else break;
  }
  return to;
}
