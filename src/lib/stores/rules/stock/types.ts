/**
 * Shapes for stores that own the goods they sell. Plain data only, so the
 * rules can run in the turn, the headless sim and the browser viewer alike.
 */

export const STORE_GOODS = ["food", "consumer_goods", "electronics"] as const;
export type StoreGood = (typeof STORE_GOODS)[number];
export type GoodMap<T> = Partial<Record<StoreGood, T>>;

export type RetailStrategyId = "brick_mortar" | "standard" | "ecommerce" | "ecommerce_fulfillment";

/** Average cost prices off what the store paid; replacement cost prices off today's wholesale. */
export type PricingBasis = "average_cost" | "replacement_cost";

export interface ShelfLine {
  units: number;
  averageCost: number;
}

export interface StorePricing {
  basis: PricingBasis;
  blanketMarkup: number;
  /** Per-good markups that replace the blanket one; negative prices the whole good below cost. */
  overrides?: GoodMap<number>;
  /** Featured items of one good sold below cost to draw shoppers into the store. */
  lossLeader?: LossLeader;
}

export interface LossLeader {
  good: StoreGood;
  /** Markup on the featured items, usually negative. */
  markup: number;
  /** Share of the good's sales that are featured items. */
  featuredShare: number;
}

/** What households in one state remember about one store. */
export interface StateMemory {
  /** Smoothed shopping-trip appeal, so a sale keeps drawing shoppers for a few turns. */
  tripAppeal: number;
  /** 1 is full trust; a stock-out lowers it and it recovers over a few turns. */
  goodwill: GoodMap<number>;
}

export interface StockedStore {
  id: string;
  ownerId: string;
  homeStateId: string;
  strategyId: RetailStrategyId;
  /** Active installed capacity, in shelf units. */
  capacityUnits: number;
  /** Goods the store carries. Anything else gets no shelf and no restock. */
  range: readonly StoreGood[];
  pricing: StorePricing;
  /** Turns of expected sales to hold; the strategy default when absent. */
  targetCoverTurns?: number;
  /** Optional per-good stock cover overrides (takes precedence over targetCoverTurns). */
  targetCoverByGood?: GoodMap<number>;
  /** Buy past the target, up to shelf space, while wholesale sits below its reference. */
  opportunisticBuying?: boolean;
  /** Service multiplier from marketing and research; 1 when absent. */
  serviceBonus?: number;
  /** Distinct sector types operated inside the owner corporation; 2 is neutral, 1 gets a focus credit, 3+ pays a conglomerate surcharge. */
  ownerDistinctSectorTypes?: number;
  conglomerateScopeStage?: number;
  shelves: GoodMap<ShelfLine>;
  /** Smoothed units households wanted from this store per turn. */
  expectedSales: GoodMap<number>;
  /** Smoothed wholesale price the store judges current prices against. */
  referenceWholesale: GoodMap<number>;
  lastOrder: GoodMap<number>;
  /** Keyed by state id. */
  memory: Record<string, StateMemory>;
}

export interface RetailParams {
  /** Share of a direct purchase's budget households cannot spend without a store. */
  friction: Record<StoreGood, number>;
  /** Price sensitivity of store choice. */
  choiceElasticity: number;
  /** Exponent on trip appeal in store choice: how much one-stop shopping matters. */
  tripWeight: number;
  /** How strongly the store's price level moves its trip appeal. */
  tripPriceElasticity: number;
  /** Households remember stock-outs and sales for a few turns. */
  loyalty: boolean;
}

export const DEFAULT_RETAIL_PARAMS: RetailParams = {
  friction: { food: 0.4, consumer_goods: 0.4, electronics: 0.35 },
  choiceElasticity: 8,
  tripWeight: 0.65,
  tripPriceElasticity: 3.5,
  loyalty: true,
};

/** Money per state per good, per turn. */
export type StateBudgets = Record<string, GoodMap<number>>;
