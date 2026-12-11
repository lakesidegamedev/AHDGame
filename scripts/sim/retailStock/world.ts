/**
 * A small country for trying the stock-holding retail rules: three states,
 * a handful of stores, scripted wholesale prices and supply, and a toy
 * wholesale market. The market is sim scaffolding; the game clears restock
 * orders in its producer market.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import type { SupplyContract, WholesaleSupplier } from "@/lib/stores/rules/stock/contracts";
import type { LogisticsMarketConfig } from "@/lib/stores/rules/stock/logistics";
import type { RetailTransitionConfig } from "@/lib/stores/rules/stock/transition";
import type { RestockOrder } from "@/lib/stores/rules/stock/turn";
import {
  DEFAULT_RETAIL_PARAMS,
  STORE_GOODS,
  type RetailParams,
  type RetailStrategyId,
  type StateBudgets,
  type StoreGood,
  type StorePricing,
} from "@/lib/stores/rules/stock/types";

export interface StoreSpec {
  id: string;
  name: string;
  ownerId: string;
  homeStateId: string;
  strategyId: RetailStrategyId;
  capacityUnits: number;
  range?: StoreGood[];
  pricing?: Partial<StorePricing>;
  targetCoverTurns?: number;
  opportunisticBuying?: boolean;
  /** Let the NPP pricing rule set the blanket markup each turn. */
  nppPricing?: boolean;
  /** Featured items of one good sold at this markup from a given turn. */
  lossLeader?: { good: StoreGood; markup: number; fromTurn: number; featuredShare?: number };
  /** Start with empty shelves instead of pre-seeded steady-state stock. */
  emptyStart?: boolean;
  /** Distinct sector types operated by the store's owner corporation (1 = pure specialist, 2 = neutral, 3+ = conglomerate surcharge). */
  ownerDistinctSectorTypes?: number;
  serviceBonus?: number;
}

export type GoodValues = Record<StoreGood, number>;

export interface ScenarioSpec {
  id: string;
  title: string;
  description: string;
  turns: number;
  stateIds: string[];
  stateNames: Record<string, string>;
  /** Store-routed household budget per state per good, per turn. */
  budgets: (turn: number) => StateBudgets;
  wholesale: (turn: number) => GoodValues;
  /** Wholesale supply as a multiple of what the whole routed budget buys at a price of 1. */
  supplyFactor: (turn: number) => GoodValues;
  inputAvailability: (turn: number) => Partial<Record<CommodityType, number>>;
  /** Share of a store's capacity still standing this turn. */
  capacityFactor?: (turn: number, storeId: string) => number;
  /** Own production a store owner can send to its own stores at market value. */
  captiveSupply?: (turn: number) => { ownerId: string; good: StoreGood; units: number }[];
  /** Restock deliveries that fail this turn. */
  restockBlocked?: (turn: number, storeId: string) => boolean;
  /** Optional named wholesale suppliers (enables per-factory sell-through, DTC toggles, and routed supply contracts). */
  suppliers?: (turn: number) => WholesaleSupplier[];
  /** Optional bilateral supply contracts routed ahead of the open wholesale pool. */
  contracts?: (turn: number) => SupplyContract[];
  /** Optional dynamic freight market that responds to retail + non-retail freight demand. */
  logistics?: { initialCapacity: number; config: LogisticsMarketConfig };
  /** Optional 48-96 turn phase-in from legacy pass-through retail to stocked shelves. */
  transition?: RetailTransitionConfig;
  stores: StoreSpec[];
  params?: Partial<RetailParams>;
  /** What the viewer opens on. */
  focus: { good: StoreGood; stateId: string; storeId?: string };
}

export const INPUT_PRICES: Partial<Record<CommodityType, number>> = {
  real_estate_services: 1,
  energy: 1,
  freight: 1,
  advertising: 1,
  plastics: 1,
  software: 1,
  network_services: 1,
  electronics: 1,
  financial_services: 1,
  construction_services: 1,
  vehicles: 1,
};

export const STATE_IDS = ["riverland", "hillshire", "dustvale"];
export const STATE_NAMES: Record<string, string> = {
  riverland: "Riverland",
  hillshire: "Hillshire",
  dustvale: "Dustvale (no local shops)",
};

const BASE_BUDGETS: StateBudgets = {
  riverland: { food: 1200, consumer_goods: 900, electronics: 400 },
  hillshire: { food: 600, consumer_goods: 450, electronics: 200 },
  dustvale: { food: 300, consumer_goods: 225, electronics: 100 },
};

export const baseBudgets = (): StateBudgets => BASE_BUDGETS;
export const flat = (value: number): GoodValues => ({
  food: value,
  consumer_goods: value,
  electronics: value,
});

export const BASE_STORES: StoreSpec[] = [
  {
    id: "grocer",
    name: "Corner Grocer",
    ownerId: "owner-grocer",
    homeStateId: "riverland",
    strategyId: "brick_mortar",
    capacityUnits: 650,
    range: ["food", "consumer_goods"],
  },
  {
    id: "megamart",
    name: "MegaMart",
    ownerId: "owner-megamart",
    homeStateId: "riverland",
    strategyId: "standard",
    capacityUnits: 800,
  },
  {
    id: "hillshops",
    name: "Hill Shops",
    ownerId: "owner-hill",
    homeStateId: "hillshire",
    strategyId: "brick_mortar",
    capacityUnits: 620,
  },
  {
    id: "shopnet",
    name: "ShopNet",
    ownerId: "owner-shopnet",
    homeStateId: "riverland",
    strategyId: "ecommerce",
    capacityUnits: 420,
    range: ["consumer_goods", "electronics"],
  },
];

export const BASE_PARAMS: RetailParams = DEFAULT_RETAIL_PARAMS;

export function baseScenario(
  overrides: Partial<ScenarioSpec> & Pick<ScenarioSpec, "id" | "title" | "description">
): ScenarioSpec {
  return {
    turns: 60,
    stateIds: STATE_IDS,
    stateNames: STATE_NAMES,
    budgets: baseBudgets,
    wholesale: () => flat(1),
    supplyFactor: () => flat(1.2),
    inputAvailability: () => ({}),
    stores: BASE_STORES,
    focus: { good: "food", stateId: "riverland" },
    ...overrides,
  };
}

/** Units the whole routed budget buys at a price of 1, per good. */
export function normalUnits(budgets: StateBudgets): GoodValues {
  const out = flat(0);
  for (const byGood of Object.values(budgets))
    for (const g of STORE_GOODS) out[g] += byGood[g] ?? 0;
  return out;
}

export interface WholesaleFill {
  storeId: string;
  good: StoreGood;
  units: number;
  unitCost: number;
  captive: boolean;
}

/**
 * Captive deliveries come out of the country's supply first, then what is left
 * is split pro rata over direct household orders and every restock order bid
 * at or above the price.
 */
export function clearWholesale(input: {
  good: StoreGood;
  price: number;
  supplyUnits: number;
  directUnits: Readonly<Record<string, number>>;
  orders: readonly RestockOrder[];
  captive: Map<string, number>;
  blocked: (storeId: string) => boolean;
}): { fills: WholesaleFill[]; directFill: Record<string, number>; marketFill: number } {
  const fills: WholesaleFill[] = [];
  const open: { order: RestockOrder; units: number }[] = [];
  let supplyLeft = Math.max(0, input.supplyUnits);
  for (const order of input.orders) {
    if (order.good !== input.good || input.blocked(order.storeId)) continue;
    const own = input.captive.get(order.ownerId) ?? 0;
    const fromOwn = Math.min(own, order.units, supplyLeft);
    if (fromOwn > 0) {
      input.captive.set(order.ownerId, own - fromOwn);
      supplyLeft -= fromOwn;
      fills.push({
        storeId: order.storeId,
        good: input.good,
        units: fromOwn,
        unitCost: input.price,
        captive: true,
      });
    }
    const rest = order.units - fromOwn;
    if (rest > 0 && order.bidCeiling >= input.price) open.push({ order, units: rest });
  }
  const directTotal = Object.values(input.directUnits).reduce((n, u) => n + u, 0);
  const demand = directTotal + open.reduce((n, o) => n + o.units, 0);
  const marketFill = demand > 0 ? Math.min(1, supplyLeft / demand) : 1;
  for (const o of open)
    fills.push({
      storeId: o.order.storeId,
      good: input.good,
      units: o.units * marketFill,
      unitCost: input.price,
      captive: false,
    });
  const directFill: Record<string, number> = {};
  for (const key of Object.keys(input.directUnits)) directFill[key] = marketFill;
  return { fills, directFill, marketFill };
}
