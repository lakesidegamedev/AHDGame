/**
 * How households split a state's store-routed budget between stores and
 * buying direct. Store choice is a smooth logit on price, service, goodwill
 * and trip appeal; each store is then capped by the stock and throughput it
 * has, and whatever no store can take is bought direct.
 */
import type { StoreGood } from "./types";

/**
 * Shopping frequency times basket share (food 0.14, consumer goods 0.11,
 * electronics 0.05). Goods bought often decide where households shop.
 */
export const TRIP_WEIGHTS: Readonly<Record<StoreGood, number>> = {
  food: 3 * 0.14,
  consumer_goods: 1 * 0.11,
  electronics: 0.5 * 0.05,
};
/** A store carrying one rarely bought good keeps this much of its trip appeal. */
export const TRIP_RANGE_FLOOR = 0.4;
/** Shelf price that reads as neutral trip appeal, as a multiple of wholesale. */
export const TRIP_REFERENCE_MARKUP = 1.2;
/** Share of trust a store keeps through a complete stock-out. */
export const LOYALTY_FLOOR = 0.2;
/** Share of the gap households close each turn, in goodwill and in trip appeal. */
export const MEMORY_RECOVERY = 1 / 3;

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** What a household pays per unit it actually receives when it buys without a store. */
export function directPrice(wholesale: number, friction: number): number {
  return wholesale / Math.max(1e-9, 1 - clamp01(friction));
}

/**
 * Trip appeal of a store: its range (one-stop shopping) and its price level on
 * the goods it has on the shelf, weighted by how often households buy them.
 */
export function tripAppeal(input: {
  stocked: readonly StoreGood[];
  /** Shelf price over wholesale, per stocked good. */
  priceOverWholesale: Readonly<Partial<Record<StoreGood, number>>>;
  priceElasticity: number;
}): number {
  const allWeight = Object.values(TRIP_WEIGHTS).reduce((n, w) => n + w, 0);
  let weight = 0;
  let index = 0;
  for (const good of input.stocked) {
    const ratio = input.priceOverWholesale[good];
    if (typeof ratio !== "number" || !(ratio > 0)) continue;
    weight += TRIP_WEIGHTS[good];
    index += TRIP_WEIGHTS[good] * (ratio / TRIP_REFERENCE_MARKUP);
  }
  if (!(weight > 0)) return 0;
  const range = weight / allWeight;
  const priceLevel = index / weight;
  return (TRIP_RANGE_FLOOR + (1 - TRIP_RANGE_FLOOR) * range) * priceLevel ** -input.priceElasticity;
}

/** A stock-out drops trust in proportion to the shortfall; it then recovers a third of the gap a turn. */
export function goodwillAfter(previous: number, fillRate: number): number {
  const dropped = clamp01(previous) * (LOYALTY_FLOOR + (1 - LOYALTY_FLOOR) * clamp01(fillRate));
  return dropped + (1 - dropped) * MEMORY_RECOVERY;
}

export function smoothTowards(previous: number, current: number): number {
  return previous + (current - previous) * MEMORY_RECOVERY;
}

export function storeChoiceWeight(
  appeal: number,
  price: number,
  wholesale: number,
  elasticity: number
): number {
  if (!(appeal > 0) || !(price > 0) || !(wholesale > 0)) return 0;
  return appeal * (price / wholesale) ** -elasticity;
}

export function directChoiceWeight(friction: number, elasticity: number): number {
  return (1 / Math.max(1e-9, 1 - clamp01(friction))) ** -elasticity;
}

export interface ShelfOffer {
  storeId: string;
  stateId: string;
  good: StoreGood;
  price: number;
  /** Service, goodwill and trip appeal combined; price is applied by the choice. */
  appeal: number;
  /** Optional per-offer price elasticity (lower for specialists so shoppers accept higher markups). */
  priceElasticity?: number;
  /** Optional combined sales/VAT + excise tax rate as decimal (e.g. 0.08 = 8%), paid by shopper at checkout. */
  taxRate?: number;
}

export interface ShelfSale {
  storeId: string;
  stateId: string;
  good: StoreGood;
  units: number;
  revenue: number;
  /** Checkout sales/VAT + excise tax collected on this sale when taxRate > 0. */
  taxCollected?: number;
  /** Units households wanted from this store before any store ran short. */
  wantedUnits: number;
}

export interface ShelfChannel {
  stateId: string;
  good: StoreGood;
  budget: number;
  storeSpend: number;
  /** Checkout tax paid by households in this state/good channel when taxes are active. */
  taxPaid?: number;
  /** Budget left for buying direct, before friction. */
  directBudget: number;
}

const offerKey = (o: ShelfOffer) => `${o.storeId}|${o.stateId}`;

export function allocateShelfSales(input: {
  good: StoreGood;
  /** Store-routed budget per state for this good. */
  budgets: Readonly<Record<string, number>>;
  wholesale: number;
  friction: number;
  elasticity: number;
  offers: readonly ShelfOffer[];
  /** Units each store can sell of this good this turn. */
  available: Readonly<Record<string, number>>;
}): { sales: ShelfSale[]; channels: ShelfChannel[] } {
  const states = Object.keys(input.budgets).sort();
  const direct = directChoiceWeight(input.friction, input.elasticity);
  const weights = new Map<string, number>();
  const byState = new Map<string, ShelfOffer[]>();
  const sorted = [...input.offers]
    .filter((o) => o.good === input.good && o.price > 0)
    .sort((a, b) => (offerKey(a) < offerKey(b) ? -1 : offerKey(a) > offerKey(b) ? 1 : 0));
  const checkoutPriceOf = (o: ShelfOffer) => {
    const t =
      typeof o.taxRate === "number" && Number.isFinite(o.taxRate) && o.taxRate > 0 ? o.taxRate : 0;
    return o.price * (1 + t);
  };
  for (const o of sorted) {
    const w = storeChoiceWeight(
      o.appeal,
      checkoutPriceOf(o),
      input.wholesale,
      o.priceElasticity ?? input.elasticity
    );
    if (!(w > 0)) continue;
    weights.set(offerKey(o), w);
    const list = byState.get(o.stateId) ?? [];
    list.push(o);
    byState.set(o.stateId, list);
  }

  const fixedMoney = new Map<string, number>();
  const saturated = new Set<string>();
  const wanted = new Map<string, number>();
  let tentative = new Map<string, number>();
  for (let round = 0; round <= sorted.length + 1; round++) {
    tentative = new Map();
    for (const stateId of states) {
      const list = byState.get(stateId) ?? [];
      const budget = Math.max(0, input.budgets[stateId] ?? 0);
      let fixedInState = 0;
      for (const o of list) fixedInState += fixedMoney.get(offerKey(o)) ?? 0;
      const remaining = Math.max(0, budget - fixedInState);
      const open = list.filter((o) => !saturated.has(o.storeId));
      const total = direct + open.reduce((n, o) => n + (weights.get(offerKey(o)) ?? 0), 0);
      for (const o of open)
        tentative.set(offerKey(o), (remaining * (weights.get(offerKey(o)) ?? 0)) / total);
    }
    if (round === 0)
      for (const o of sorted)
        wanted.set(offerKey(o), (tentative.get(offerKey(o)) ?? 0) / checkoutPriceOf(o));

    const unitsByStore = new Map<string, number>();
    for (const o of sorted) {
      const money = tentative.get(offerKey(o));
      if (money == null) continue;
      unitsByStore.set(o.storeId, (unitsByStore.get(o.storeId) ?? 0) + money / checkoutPriceOf(o));
    }
    let newlySaturated = false;
    for (const [storeId, units] of [...unitsByStore].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const cap = Math.max(0, input.available[storeId] ?? 0);
      if (units <= cap * (1 + 1e-9)) continue;
      const scale = cap > 0 ? cap / units : 0;
      for (const o of sorted)
        if (o.storeId === storeId && tentative.has(offerKey(o)))
          fixedMoney.set(offerKey(o), (tentative.get(offerKey(o)) ?? 0) * scale);
      saturated.add(storeId);
      newlySaturated = true;
    }
    if (!newlySaturated) break;
  }

  const sales: ShelfSale[] = [];
  const netSpendByState = new Map<string, number>();
  const taxByState = new Map<string, number>();
  for (const o of sorted) {
    const k = offerKey(o);
    const grossMoney = fixedMoney.get(k) ?? tentative.get(k) ?? 0;
    const checkoutPrice = checkoutPriceOf(o);
    const units = grossMoney / checkoutPrice;
    const netRevenue = units * o.price;
    const taxCollected = Math.max(0, grossMoney - netRevenue);
    sales.push({
      storeId: o.storeId,
      stateId: o.stateId,
      good: input.good,
      units,
      revenue: netRevenue,
      ...(taxCollected > 0 ? { taxCollected } : {}),
      wantedUnits: wanted.get(k) ?? 0,
    });
    netSpendByState.set(o.stateId, (netSpendByState.get(o.stateId) ?? 0) + netRevenue);
    if (taxCollected > 0)
      taxByState.set(o.stateId, (taxByState.get(o.stateId) ?? 0) + taxCollected);
  }
  const channels = states.map((stateId) => {
    const budget = Math.max(0, input.budgets[stateId] ?? 0);
    const rawTax = taxByState.get(stateId) ?? 0;
    const rawNet = netSpendByState.get(stateId) ?? 0;
    const grossSpend = Math.min(budget, rawNet + rawTax);
    const taxPaid = rawNet + rawTax > 0 ? grossSpend * (rawTax / (rawNet + rawTax)) : 0;
    const storeSpend = grossSpend - taxPaid;
    return {
      stateId,
      good: input.good,
      budget,
      storeSpend,
      ...(taxPaid > 0 ? { taxPaid } : {}),
      directBudget: Math.max(0, budget - grossSpend),
    };
  });
  return { sales, channels };
}
