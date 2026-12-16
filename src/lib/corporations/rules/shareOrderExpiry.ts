/** Resting character share limit orders expire after 7 real days (168 hourly turns). */
export const SHARE_ORDER_TTL_MS = 168 * 60 * 60 * 1000;

/** Returns true when a resting character share order is older than SHARE_ORDER_TTL_MS. */
export function isShareOrderExpired(
  createdAt: Date | string | null | undefined,
  now: Date
): boolean {
  if (!createdAt) return false;
  const ts = createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  if (!Number.isFinite(ts)) return false;
  return now.getTime() - ts >= SHARE_ORDER_TTL_MS;
}
