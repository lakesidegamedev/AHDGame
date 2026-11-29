/** Allocate a frozen pool without discarding sub-cent cash or creating rounded payouts. */
export function conservedAllocation(
  pool: number,
  weights: readonly number[],
  scale = 100
): number[] {
  if (!Number.isFinite(pool) || pool < 0 || !Number.isSafeInteger(scale) || scale < 1)
    throw new Error("Invalid settlement pool");
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0))
    throw new Error("Invalid settlement weight");
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!Number.isFinite(total)) throw new Error("Settlement weights overflow");
  if (total === 0) {
    if (pool > 0) throw new Error("Settlement has no recipient");
    return weights.map(() => 0);
  }
  const units = Math.floor(pool * scale);
  if (!Number.isSafeInteger(units)) throw new Error("Settlement pool exceeds supported precision");
  const exact = weights.map((weight) => (weight / total) * units);
  const allocated = exact.map(Math.floor);
  const order = weights
    .map((_, index) => index)
    .filter((index) => weights[index] > 0)
    .sort((a, b) => exact[b] - allocated[b] - (exact[a] - allocated[a]) || a - b);
  const remaining = units - allocated.reduce((sum, value) => sum + value, 0);
  if (remaining < 0 || remaining > order.length) throw new Error("Invalid settlement residual");
  for (let index = 0; index < remaining; index++) allocated[order[index]]++;
  const result = allocated.map((value) => value / scale);
  const last = allocated.findLastIndex((amount) => amount > 0);
  const residualRecipient = last < 0 ? order[0] : last;
  result[residualRecipient] =
    pool -
    result.reduce((sum, value, index) => (index === residualRecipient ? sum : sum + value), 0);
  if (result[residualRecipient] < 0) throw new Error("Invalid settlement residual");
  return result;
}
