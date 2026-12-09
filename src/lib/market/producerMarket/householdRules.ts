/** Household orders spend a named cash wallet, using the shared consumption basket. */
import type { CommodityType } from "@/lib/constants/commodities";
import type { PurchaseOrder } from "./rules";
import { laneKeyOf } from "./laneKey";
import {
  demandElasticity,
  demandSteps,
  incomeAdjustedWeights,
} from "@/lib/market/rules/demandCurve";
import { storeRoutedShare, wholesaleBudget } from "@/lib/stores/rules/storeRules";
import { commodityExpectationElasticity } from "@/lib/budget/rules/inflationExpectations";

export const HOUSEHOLD_CONSUMER_BASKET: Partial<Record<CommodityType, number>> = {
  food: 0.14,
  natural_gas: 0.02,
  real_estate_services: 0.13,
  healthcare_services: 0.07,
  pharmaceuticals: 0.04,
  energy: 0.06,
  vehicles: 0.06,
  electronics: 0.05,
  consumer_goods: 0.11,
  advertising: 0.04,
  network_services: 0.05,
  financial_services: 0.05,
  software: 0.03,
  construction_services: 0.02,
  freight: 0.03,
  consulting_services: 0.02,
  building_materials: 0.02,
  plastics: 0.01,
  chemicals: 0.01,
};

export function householdPurchaseOrders(input: {
  accountId: string;
  /** Historical replay override only; ordinary household orders always share fairly. */
  fairShare?: boolean;
  /** Country the spending wallet belongs to; the funded book places demand here. */
  countryId?: string;
  /** State the spending wallet belongs to; a freight order takes local sellers first. */
  stateId?: string;
  /** Opening wallet plus wages already paid into it. No imputed GDP or bank deposits. */
  cash: number;
  spendFraction: number;
  products: readonly {
    commodity: string;
    book: string;
    maximumUnitPrice: number;
    /** Optional higher bid ceiling (keeps baseUnits anchored at maximumUnitPrice while budget caps spend). */
    ceilingUnitPrice?: number;
    /** Relative basket weights, after any income or demographic adjustment. */
    weight: number;
    eligibleOfferIds?: readonly string[];
  }[];
  /**
   * Stores resell some goods to households at cost plus a markup. `coverage` is
   * the share of the state's store-routed demand its stores can serve; the rest
   * is bought direct at the producer price. Absent: every good is bought direct.
   */
  stores?: { markup: number; coverage: number };
  /**
   * Absent: one order per good. Present: basket weights shift with `incomeIndex` and each good becomes a price ladder; see market/rules/demandCurve.
   */
  demandCurve?: { incomeIndex?: number; durableElasticityScale?: number };
  /** Opt-in: settle whole purchases per commodity across all of this household’s orders. */
  wholeUnits?: boolean;
  /** Freight orders defer their state-first pass until higher-priority orders clear (see PurchaseOrder). */
  stateFirstAfterHigherPriority?: boolean;
}): PurchaseOrder[] {
  if (
    !input.accountId ||
    !Number.isFinite(input.cash) ||
    input.cash < 0 ||
    !Number.isFinite(input.spendFraction) ||
    input.spendFraction < 0 ||
    input.spendFraction > 1
  )
    throw new Error("Invalid household spending wallet");
  let totalWeight = 0;
  const seen = new Set<string>();
  for (const p of input.products) {
    const key = laneKeyOf(p.commodity, p.book);
    if (
      !p.commodity ||
      !p.book ||
      seen.has(key) ||
      !Number.isFinite(p.weight) ||
      p.weight < 0 ||
      !Number.isFinite(p.maximumUnitPrice) ||
      p.maximumUnitPrice <= 0
    )
      throw new Error("Invalid household basket");
    seen.add(key);
    totalWeight += p.weight;
  }
  if (!Number.isFinite(totalWeight)) throw new Error("Invalid household basket total");
  if (totalWeight === 0) return [];
  const items = withStoreItems(input.products, input.stores);
  if (input.demandCurve) return demandCurveOrders(input, items, input.demandCurve);
  return [...items]
    .sort((a, b) =>
      a.commodity < b.commodity
        ? -1
        : a.commodity > b.commodity
          ? 1
          : a.book < b.book
            ? -1
            : a.book > b.book
              ? 1
              : 0
    )
    .map((p) => {
      const maximumSpend =
        input.cash * input.spendFraction * (p.weight / totalWeight) * p.budgetScale;
      const ceiling =
        typeof p.ceilingUnitPrice === "number" &&
        Number.isFinite(p.ceilingUnitPrice) &&
        p.ceilingUnitPrice > p.maximumUnitPrice
          ? p.ceilingUnitPrice
          : p.maximumUnitPrice;
      return {
        id: JSON.stringify(
          p.viaStore
            ? [input.accountId, "consumption-store", p.commodity, p.book]
            : [input.accountId, "consumption", p.commodity, p.book]
        ),
        ...(p.viaStore ? { storeRouted: true as const } : {}),
        ...(input.wholeUnits ? { wholeUnits: true as const } : {}),
        // The matcher applies each order's route, price and cash limits before
        // committing the household's combined purchases.
        fairShare: input.fairShare === false ? undefined : true,
        accountId: input.accountId,
        commodity: p.commodity,
        book: p.book,
        units: maximumSpend / p.maximumUnitPrice,
        maximumUnitPrice: ceiling,
        maximumSpend,
        eligibleOfferIds: p.eligibleOfferIds,
        ...(input.countryId ? { countryId: input.countryId } : {}),
        ...(input.stateId ? { stateId: input.stateId } : {}),
        ...stateFreightDeferral(input, p.commodity),
      };
    });
}

export const FUNDED_BUYER_PRICE_HEADROOM = 3;

/**
 * Lifts each household product's bid ceiling by `multiplier` while keeping
 * `maximumUnitPrice` (and therefore base unit demand and lower ladder steps)
 * anchored to the reference headroom; `spendGroup.maximumSpend` still caps outlay.
 */
export function withHouseholdBidCeiling<
  T extends { products: readonly { maximumUnitPrice: number; ceilingUnitPrice?: number }[] },
>(specs: readonly T[], multiplier: number): T[] {
  if (!(Number.isFinite(multiplier) && multiplier > 1)) return [...specs];
  return specs.map((h) => ({
    ...h,
    products: h.products.map((p) => ({
      ...p,
      ceilingUnitPrice: Math.max(p.ceilingUnitPrice ?? 0, p.maximumUnitPrice * multiplier),
    })),
  }));
}

/** Only a freight order with a state has a state-first pass to defer. */
function stateFreightDeferral(
  input: { stateId?: string; stateFirstAfterHigherPriority?: boolean },
  commodity: string
): { stateFirstAfterHigherPriority?: true } {
  return input.stateFirstAfterHigherPriority && input.stateId && commodity === "freight"
    ? { stateFirstAfterHigherPriority: true }
    : {};
}

type BasketProduct = Parameters<typeof householdPurchaseOrders>[0]["products"][number];
type BasketItem = BasketProduct & {
  /** Bought through a store: the order buys at wholesale and the store adds its markup. */
  viaStore: boolean;
  /** Multiplies the good's budget: 1 direct, 1 / (1 + markup) through a store. */
  budgetScale: number;
};

/**
 * Splits each store good into a direct line and a store line. The store line
 * carries the served share of the good's weight; the unserved share stays
 * direct at the producer price. Total weight is unchanged.
 */
function withStoreItems(
  products: BasketProduct[] | readonly BasketProduct[],
  stores: { markup: number; coverage: number } | undefined
): BasketItem[] {
  const items: BasketItem[] = [];
  for (const p of products) {
    const served = stores ? storeRoutedShare(p.commodity) * clamp01(stores.coverage) : 0;
    const routed = p.weight * served;
    if (stores && routed > 0)
      items.push({
        ...p,
        weight: routed,
        viaStore: true,
        budgetScale: wholesaleBudget(1, stores.markup),
      });
    if (p.weight - routed > 0 || routed === 0)
      items.push({ ...p, weight: p.weight - routed, viaStore: false, budgetScale: 1 });
  }
  return items;
}

function clamp01(n: number): number {
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

/**
 * Ladder orders for one wallet. The top step of each good keeps the id, units
 * and ceiling the single order had, so turning the stage on only adds units at
 * lower prices; lower steps carry `demandStep` so the book counts them as
 * demand only for what they buy.
 */
function demandCurveOrders(
  input: Parameters<typeof householdPurchaseOrders>[0],
  items: readonly BasketItem[],
  curve: { incomeIndex?: number; durableElasticityScale?: number }
): PurchaseOrder[] {
  const products = incomeAdjustedWeights(items, curve.incomeIndex ?? 1);
  const totalWeight = products.reduce((n, p) => n + p.weight, 0);
  if (!(totalWeight > 0)) return [];
  const orders: PurchaseOrder[] = [];
  for (const p of [...products].sort((a, b) =>
    a.commodity < b.commodity
      ? -1
      : a.commodity > b.commodity
        ? 1
        : a.book < b.book
          ? -1
          : a.book > b.book
            ? 1
            : 0
  )) {
    const budget = input.cash * input.spendFraction * (p.weight / totalWeight) * p.budgetScale;
    // Every step of this good shares one budget in the matcher, so the steps
    // together never spend more than the good's share at any mix of prices.
    const spendGroup = {
      id: JSON.stringify([
        input.accountId,
        p.viaStore ? "consumption-store-budget" : "consumption-budget",
        p.commodity,
        p.book,
      ]),
      maximumSpend: budget,
    };
    const baseElasticity = demandElasticity(p.commodity).price;
    const expElast = commodityExpectationElasticity(p.commodity);
    const durableScale =
      typeof curve.durableElasticityScale === "number" &&
      Number.isFinite(curve.durableElasticityScale) &&
      curve.durableElasticityScale >= 0 &&
      curve.durableElasticityScale < 1 &&
      expElast > 0
        ? 1 - (1 - curve.durableElasticityScale) * expElast
        : 1;
    for (const step of demandSteps({
      budget,
      maximumUnitPrice: p.maximumUnitPrice,
      ceilingUnitPrice: p.ceilingUnitPrice,
      priceElasticity: baseElasticity * durableScale,
    })) {
      orders.push({
        fairShare: input.fairShare === false ? undefined : true,
        id: JSON.stringify(
          step.step === 0
            ? [
                input.accountId,
                p.viaStore ? "consumption-store" : "consumption",
                p.commodity,
                p.book,
              ]
            : [
                input.accountId,
                p.viaStore ? "consumption-store" : "consumption",
                p.commodity,
                p.book,
                step.step,
              ]
        ),
        ...(p.viaStore ? { storeRouted: true as const } : {}),
        ...(input.wholeUnits ? { wholeUnits: true as const } : {}),
        accountId: input.accountId,
        commodity: p.commodity,
        book: p.book,
        units: step.units,
        maximumUnitPrice: step.maximumUnitPrice,
        maximumSpend: step.maximumSpend,
        eligibleOfferIds: p.eligibleOfferIds,
        spendGroup,
        ...(step.step > 0 ? { demandStep: step.step } : {}),
        ...(input.countryId ? { countryId: input.countryId } : {}),
        ...(input.stateId ? { stateId: input.stateId } : {}),
        ...stateFreightDeferral(input, p.commodity),
      });
    }
  }
  return orders;
}
