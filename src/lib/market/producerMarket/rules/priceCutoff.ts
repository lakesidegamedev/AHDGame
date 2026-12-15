/** Trim less than one cutoff in total from the expensive end. Testing each
 * price separately can erase a qualifying sale when a seller breaks a tie. */
export function highestQualifyingPrice(
  live: readonly number[],
  groups: readonly { unitPrice: number }[],
  units: readonly number[],
  cutoff: number
): number {
  // The pooled path normally supplies ascending prices. Other callers can
  // group by preference or route, so preserve the original indices.
  let ordered = live;
  for (let i = 1; i < live.length; i++) {
    if (groups[live[i - 1]].unitPrice > groups[live[i]].unitPrice) {
      ordered = [...live].sort((a, b) => groups[a].unitPrice - groups[b].unitPrice);
      break;
    }
  }
  let tail = 0;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const index = ordered[i];
    tail += units[index];
    if (tail >= cutoff) return groups[index].unitPrice;
  }
  return -Infinity;
}
