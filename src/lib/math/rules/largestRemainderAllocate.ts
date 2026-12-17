/**
 * Allocate `total` indivisible units across buckets in proportion to `weights`,
 * using the largest-remainder (Hare) method. Result is non-negative integers
 * summing exactly to `total`. Zero/empty weights spread as evenly as possible.
 */
export function largestRemainderAllocate(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (n === 0) return [];
  if (total <= 0) return new Array(n).fill(0);

  const sum = weights.reduce((a, b) => a + Math.max(0, b), 0);
  const even = sum <= 0;
  const exact = weights.map((w) => (even ? total / n : (total * Math.max(0, w)) / sum));
  const floors = exact.map((x) => Math.floor(x));
  const used = floors.reduce((a, b) => a + b, 0);
  let remaining = total - used;

  // Distribute leftover units to the largest fractional remainders (ties: lower index).
  const order = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);

  const result = [...floors];
  let k = 0;
  while (remaining > 0) {
    result[order[k % n].i] += 1;
    remaining -= 1;
    k += 1;
  }
  return result;
}
