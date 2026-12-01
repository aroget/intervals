export const DEFAULT_PENDING_TTL_MIN = 30;

export function computeExpiry(now: Date, ttlMinutes: number = DEFAULT_PENDING_TTL_MIN): string {
  return new Date(now.getTime() + ttlMinutes * 60_000).toISOString();
}
