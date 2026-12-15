/** Preferences can split one quote into several groups. Only trim small fills
 * above the highest qualifying price, so undercutting it keeps a seller eligible. */
export function highestQualifyingPrice(
  live: readonly number[],
  groups: readonly { unitPrice: number }[],
  units: readonly number[],
  cutoff: number
): number {
  let ceiling = -Infinity;
  let partial: Map<number, number> | undefined;
  for (const i of live) {
    const price = groups[i].unitPrice;
    if (price <= ceiling) continue;
    if (units[i] < cutoff) {
      partial ??= new Map();
      const total = (partial.get(price) ?? 0) + units[i];
      partial.set(price, total);
      if (total < cutoff) continue;
    }
    ceiling = price;
  }
  return ceiling;
}
