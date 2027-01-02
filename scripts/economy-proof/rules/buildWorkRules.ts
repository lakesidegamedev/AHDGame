/**
 * Building work still to come from orders already placed. An order is paid when it is placed
 * and buys steel, machines and so on as it progresses, so when big orders finish and nobody
 * places new ones, that demand goes away on a date known in advance. Pure.
 */
import { shareInPlace, type BuildOrderRow } from "./pathRules";

/** What building in one industry buys, as shares of the money spent. */
export type BasketOf = (industry: string) => Readonly<Record<string, number>> | undefined;
/** Money spent on building work in one turn, by country and good. */
type Work = ReadonlyMap<string, number>;

const keyOf = (country: string, good: string) => `${country}|${good}`;

function workOn(
  orders: readonly BuildOrderRow[],
  turn: number,
  readAt: number,
  basketOf: BasketOf
): Work {
  const work = new Map<string, number>();
  for (const order of orders) {
    const { cost, country, industry } = order;
    // Orders paced by materials ask for units of their own instead of spending money.
    if (!cost || !country || !industry || order.delivered !== null) continue;
    const done = shareInPlace(order, turn, readAt) - shareInPlace(order, turn - 1, readAt);
    if (!(done > 0)) continue;
    for (const [good, weight] of Object.entries(basketOf(industry) ?? {}))
      work.set(keyOf(country, good), (work.get(keyOf(country, good)) ?? 0) + cost * done * weight);
  }
  return work;
}

interface OutsideOrder {
  accountId: string;
  commodity: string;
  countryId?: string;
  units: number;
  maximumSpend?: number;
}

const isBuilder = (account: string) =>
  account.startsWith("[") && (JSON.parse(account) as unknown[])[1] === "investmentBuyer";

/** The next turn's building purchases, and the money set aside for them. */
export function nextBuildingOrders<O extends OutsideOrder, A extends { id: string; cash: number }>(
  orders: readonly O[],
  accounts: readonly A[],
  builds: readonly BuildOrderRow[],
  turn: number,
  readAt: number,
  basketOf: BasketOf
): { orders: O[]; accounts: A[] } {
  const [now, next] = [turn, turn + 1].map((at) => workOn(builds, at, readAt, basketOf));
  const spent = new Map<string, { before: number; after: number }>();
  const scaled = orders.map((order) => {
    if (!isBuilder(order.accountId)) return order;
    const key = keyOf(order.countryId ?? "", order.commodity);
    const was = now.get(key) ?? 0;
    // Nothing on file explains this purchase, so it stays as it is.
    const by = was > 0 ? (next.get(key) ?? 0) / was : 1;
    const spend = order.maximumSpend ?? 0;
    const sum = spent.get(order.accountId) ?? { before: 0, after: 0 };
    spent.set(order.accountId, { before: sum.before + spend, after: sum.after + spend * by });
    return { ...order, units: order.units * by, maximumSpend: spend * by };
  });
  return {
    orders: scaled,
    accounts: accounts.map((account) => {
      const sum = spent.get(account.id);
      return sum && sum.before > 0
        ? { ...account, cash: (account.cash * sum.after) / sum.before }
        : account;
    }),
  };
}
