/** Money that moves between two markets: taxes, benefits, dividends, loans and the like. */

export interface Till {
  id: string;
  cash: number;
}
export interface PlayedMarket {
  /** Cash each account walked in with. */
  opening: readonly Till[];
  /** And what the market left it. */
  closing: readonly Till[];
}

/**
 * What each account gained or lost between markets, averaged over the turns that were
 * really played. The market pays wages and takes what is spent, so this is the rest.
 */
export function betweenMarkets(played: readonly PlayedMarket[]): Map<string, number> {
  const total = new Map<string, { sum: number; turns: number }>();
  for (let i = 1; i < played.length; i++) {
    const left = new Map(played[i - 1].closing.map((row) => [row.id, row.cash]));
    for (const { id, cash } of played[i].opening) {
      const before = left.get(id);
      if (before === undefined) continue;
      const one = total.get(id) ?? { sum: 0, turns: 0 };
      total.set(id, { sum: one.sum + cash - before, turns: one.turns + 1 });
    }
  }
  return new Map([...total].map(([id, { sum, turns }]) => [id, sum / turns]));
}

/** A trend seen in a few turns fades this fast, so it cannot run away over a long forecast. */
const TREND_KEPT = 0.95;

/**
 * How much bigger the flow of money into these accounts is, some turns after
 * the last one played, than it was on average. Household income climbs for the first days
 * of a world and with the economy after that, and spending follows it.
 */
export function incomeTrend(played: readonly PlayedMarket[]): (ahead: number) => number {
  const totals: number[] = [];
  for (let i = 1; i < played.length; i++) {
    const sum = (rows: readonly Till[]) => rows.reduce((total, row) => total + row.cash, 0);
    totals.push(sum(played[i].opening) - sum(played[i - 1].closing));
  }
  const steps = totals.length - 1;
  const average = totals.reduce((sum, value) => sum + value, 0) / totals.length;
  if (steps < 1 || !(average > 0)) return () => 1;
  const step = (totals[steps] - totals[0]) / steps;
  return (ahead) => {
    // From the middle of the turns played to the last one, then on with a fading step.
    const faded = (TREND_KEPT * (1 - TREND_KEPT ** ahead)) / (1 - TREND_KEPT);
    return Math.max(0, 1 + (step * (steps / 2 + faded)) / average);
  };
}

/** Cash for the next market: what this one left, plus what usually arrives in between. */
export function nextOpening<T extends Till>(
  opening: readonly T[],
  closing: readonly Till[],
  between: ReadonlyMap<string, number>,
  /** How much bigger than that average it is by now. */
  grown = 1
): T[] {
  const left = new Map(closing.map((row) => [row.id, row.cash]));
  return opening.map((row) => {
    const flow = between.get(row.id);
    const after = left.get(row.id);
    // With nothing to go by, holding cash steady follows the game better than draining it.
    if (flow === undefined || after === undefined) return row;
    return { ...row, cash: Math.max(0, after + flow * grown) };
  });
}
