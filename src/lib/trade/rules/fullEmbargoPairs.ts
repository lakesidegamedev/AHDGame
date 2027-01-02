import { hasComprehensiveBilateralBlock, type InvestmentSanctionLane } from "./investmentSanctions";

export interface FullEmbargoPair {
  countries: [string, string];
  /** Turn from which trade was blocked in both directions. */
  sinceTurn: number;
}

/** Every pair of countries with an active, total, two-way embargo between them. */
export function fullEmbargoPairs(
  lanes: readonly (InvestmentSanctionLane & { createdTurn?: number })[],
  currentTurn: number
): FullEmbargoPair[] {
  const byPair = new Map<string, (typeof lanes)[number][]>();
  for (const lane of lanes) {
    const key = [lane.sourceCountry, lane.targetCountry].sort().join("|");
    byPair.set(key, [...(byPair.get(key) ?? []), lane]);
  }
  const pairs: FullEmbargoPair[] = [];
  for (const pair of byPair.values()) {
    const { sourceCountry: a, targetCountry: b } = pair[0];
    if (!hasComprehensiveBilateralBlock(pair, a, b, currentTurn)) continue;
    // Oldest lane set that already closed both directions, so renewing or adding
    // a lane never restarts the notice period.
    const byAge = [...pair].sort((x, y) => (x.createdTurn ?? 0) - (y.createdTurn ?? 0));
    let count = 1;
    while (!hasComprehensiveBilateralBlock(byAge.slice(0, count), a, b, currentTurn)) count++;
    pairs.push({ countries: [a, b], sinceTurn: byAge[count - 1].createdTurn ?? 0 });
  }
  return pairs;
}
