import type { CommodityType } from "@/lib/constants/commodities";
import { COMMODITY_SPOILAGE_PER_TURN } from "@/lib/market/inventory";
import { DEMAND_CURVE_PRICE_SENSITIVITY } from "@/lib/market/producerMarket/demandCurveRules";
import { settleProducerMarket } from "@/lib/market/producerMarket/rules";

interface Supplier {
  site: string;
  company: string;
  price: number;
  offered: number;
  produced: number;
  internal: number;
}

/**
 * One regional product, with fresh buyer cash each round. Keep production,
 * own use and asking prices fixed unless varied explicitly for a round.
 * Carry only usable stock. Route availability is an input to the trial.
 */
export function replaySellerOrders(input: {
  commodity: CommodityType;
  suppliers: readonly Supplier[];
  orders: readonly {
    units: number;
    budget: number;
    changes?: ReadonlyMap<string, { produced?: number; price?: number; reachable?: boolean }>;
  }[];
  preferenceByAccount?: Readonly<Record<string, number>>;
}) {
  const { commodity, suppliers } = input;
  const buyer = "replay-buyer";
  const accounts = new Set(suppliers.map((s) => s.company));
  const retained = 1 - COMMODITY_SPOILAGE_PER_TURN[commodity];
  if (
    !Number.isFinite(retained) ||
    accounts.has(buyer) ||
    new Set(suppliers.map((s) => s.site)).size !== suppliers.length
  )
    throw new Error("Invalid replay market");
  const stock = suppliers.map((s) => {
    if (
      !(s.price > 0) ||
      ![s.offered, s.produced, s.internal, s.price].every((n) => Number.isFinite(n) && n >= 0) ||
      s.produced > s.offered
    )
      throw new Error("Invalid replay supply");
    return s.offered - s.produced;
  });
  const ids = new Set(suppliers.map((s) => s.site));
  const book = { commodity, book: "world" };
  return input.orders.map(({ units, budget, changes }, index) => {
    if (![units, budget].every((n) => Number.isFinite(n) && n >= 0))
      throw new Error("Invalid replay order");
    for (const [site, change] of changes ?? []) {
      if (
        !ids.has(site) ||
        (change.price !== undefined && (!Number.isFinite(change.price) || change.price <= 0)) ||
        (change.produced !== undefined &&
          (!Number.isFinite(change.produced) || change.produced < 0))
      )
        throw new Error("Invalid supplier change");
    }
    const available = suppliers.map((s, i) =>
      index === 0 && changes?.get(s.site)?.produced === undefined
        ? s.offered
        : stock[i] + (changes?.get(s.site)?.produced ?? s.produced)
    );
    const offers = suppliers.map((s, i) => ({
      ...book,
      id: s.site,
      accountId: s.company,
      units: Math.max(0, available[i] - s.internal),
      unitPrice: changes?.get(s.site)?.price ?? s.price,
    }));
    const maximumUnitPrice = offers.reduce((max, s) => Math.max(max, s.unitPrice), 0);
    const result = settleProducerMarket({
      turn: index + 1,
      accounts: [...Array.from(accounts, (id) => ({ id, cash: 0 })), { id: buyer, cash: budget }],
      offers: offers.filter((o) => o.units > 0 && changes?.get(o.id)?.reachable !== false),
      orders:
        units > 0
          ? [{ ...book, id: "order", accountId: buyer, maximumUnitPrice, units, fairShare: true }]
          : [],
      demandCurve: {
        priceSensitivity: DEMAND_CURVE_PRICE_SENSITIVITY,
        preferenceByAccount: input.preferenceByAccount ?? {},
      },
    });
    const sales = new Map(result.offers.map((o) => [o.id, o]));
    const outcomes = offers.map((offer, i) => {
      const sale = sales.get(offer.id);
      const sold = sale?.soldUnits ?? 0;
      const unsold = Math.max(0, offer.units - sold);
      stock[i] = unsold > available[i] * 1e-12 ? unsold * retained : 0;
      return {
        site: offer.id,
        sold,
        revenue: sale?.revenue ?? 0,
        carried: stock[i],
        internalShortfall: Math.max(0, suppliers[i].internal - available[i]),
      };
    });
    return { outcomes, spent: budget - result.accounts.find((a) => a.id === buyer)!.cash };
  });
}

/** One saved operating statement per participating site. Subtract the old
 * revenue of each replayed product so joint production costs count once. */
export function replayOperatingResults(
  sites: readonly { site: string; group: string; revenue: number; profit: number }[],
  markets: readonly {
    priorSales: ReadonlyMap<string, number>;
    rounds: ReturnType<typeof replaySellerOrders>;
  }[]
) {
  const count = markets[0]?.rounds.length ?? 0;
  const bySite = new Map(
    sites.map((s) => [s.site, { ...s, sales: 0, replaced: 0, active: false }])
  );
  if (bySite.size !== sites.length) throw new Error("Duplicate site statement");
  for (const { priorSales, rounds } of markets) {
    if (rounds.length !== count) throw new Error("Mismatched replay lengths");
    for (const [id, revenue] of priorSales) {
      const row = bySite.get(id);
      if (!row || !Number.isFinite(revenue) || revenue < 0) throw new Error("Invalid prior sale");
      row.replaced += revenue;
      row.active = true;
    }
    for (const turn of rounds) {
      if (turn.outcomes.length !== priorSales.size) throw new Error("Missing replay result");
      for (const o of turn.outcomes) {
        if (!priorSales.has(o.site)) throw new Error("Missing prior sale");
        bySite.get(o.site)!.sales += o.revenue;
      }
    }
  }
  const groups = new Map<string, { revenue: number; profit: number }>();
  for (const row of bySite.values()) {
    if (!row.active) continue;
    if (
      !Number.isFinite(row.profit) ||
      !Number.isFinite(row.revenue) ||
      row.replaced > row.revenue + Math.max(1e-6, row.revenue * 1e-10)
    )
      throw new Error("Invalid site statement");
    const result = groups.get(row.group) ?? { revenue: 0, profit: 0 };
    const delta = row.sales - count * row.replaced;
    result.revenue += count * row.revenue + delta;
    result.profit += count * row.profit + delta;
    groups.set(row.group, result);
  }
  return groups;
}
