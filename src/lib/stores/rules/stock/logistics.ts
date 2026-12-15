/**
 * Retail's pull on the logistics sector. Local shops only need bulk pallet
 * freight; e-commerce pulls parcel delivery and interstate linehaul at 10x to
 * 18x the freight intensity per unit sold.
 */
import type { StoreFreightDemand } from "./turn";
import type { RetailStrategyId } from "./types";

export interface RetailFreightSummary {
  /** Inbound and home-state delivery freight units across all stores. */
  localUnits: number;
  /** Extra cross-state linehaul freight units (e-commerce formats). */
  interstateUnits: number;
  totalUnits: number;
  /** Split between state-bound formats and country-wide e-commerce formats. */
  localFormatsUnits: number;
  ecommerceFormatsUnits: number;
  byState: Record<string, number>;
}

const isEcommerce = (id: RetailStrategyId) => id === "ecommerce" || id === "ecommerce_fulfillment";

export function summarizeRetailFreight(rows: readonly StoreFreightDemand[]): RetailFreightSummary {
  let localUnits = 0;
  let interstateUnits = 0;
  let localFormatsUnits = 0;
  let ecommerceFormatsUnits = 0;
  const byState: Record<string, number> = {};
  for (const r of rows) {
    localUnits += r.localUnits;
    interstateUnits += r.interstateUnits;
    if (isEcommerce(r.strategyId)) ecommerceFormatsUnits += r.totalUnits;
    else localFormatsUnits += r.totalUnits;
    byState[r.homeStateId] = (byState[r.homeStateId] ?? 0) + r.totalUnits;
  }
  return {
    localUnits,
    interstateUnits,
    totalUnits: localUnits + interstateUnits,
    localFormatsUnits,
    ecommerceFormatsUnits,
    byState,
  };
}

export interface LogisticsMarketState {
  /** Available freight capacity in the country, units per turn. */
  capacityUnits: number;
  /** Current freight price (1.0 is baseline). */
  price: number;
}

export interface LogisticsMarketConfig {
  /** Non-retail freight demand per turn (factories, farms, construction, households). */
  nonRetailDemandUnits: number;
  basePrice?: number;
  /** Price responsiveness to demand/supply tightness. */
  priceExponent?: number;
  /** Per-turn smoothing toward the target price, in (0, 1]. */
  priceSmoothing?: number;
  /** Max fractional logistics capacity growth per turn when freight prices are elevated. */
  maxCapacityGrowthPerTurn?: number;
  /** Price threshold above which logistics companies expand capacity. */
  expansionPriceThreshold?: number;
  /** Optional infrastructure quality multiplier scaling effective freight capacity (default 1.0). */
  infrastructureMultiplier?: number;
}

export interface LogisticsMarketTurn {
  nonRetailDemand: number;
  retailDemand: number;
  totalDemand: number;
  supplyUnits: number;
  filledUnits: number;
  /** Share of freight orders filled, in [0, 1]; feeds store input availability. */
  availability: number;
  price: number;
  /** Total logistics sector revenue this turn (`filledUnits * price`). */
  logisticsRevenue: number;
  nextState: LogisticsMarketState;
}

const PRICE_FLOOR = 0.7;
const PRICE_CEILING = 2.5;

/**
 * Advances a country's freight market one turn against retail plus non-retail
 * demand. Smooth curves so freight prices and capacity adjust without cliffs.
 */
export function stepLogisticsMarket(input: {
  state: LogisticsMarketState;
  retailFreightUnits: number;
  config: LogisticsMarketConfig;
}): LogisticsMarketTurn {
  const basePrice = input.config.basePrice ?? 1;
  const exponent = input.config.priceExponent ?? 1.8;
  const smoothing = input.config.priceSmoothing ?? 0.25;
  const maxGrowth = input.config.maxCapacityGrowthPerTurn ?? 0.025;
  const threshold = input.config.expansionPriceThreshold ?? 1.15;

  const infraMult =
    typeof input.config.infrastructureMultiplier === "number" &&
    Number.isFinite(input.config.infrastructureMultiplier) &&
    input.config.infrastructureMultiplier > 0
      ? input.config.infrastructureMultiplier
      : 1;
  const nonRetailDemand = Math.max(0, input.config.nonRetailDemandUnits);
  const retailDemand = Math.max(0, input.retailFreightUnits);
  const totalDemand = nonRetailDemand + retailDemand;
  const supplyUnits = Math.max(1e-6, input.state.capacityUnits * infraMult);
  const availability = totalDemand > 0 ? Math.min(1, supplyUnits / totalDemand) : 1;
  const filledUnits = Math.min(totalDemand, supplyUnits);

  const tightness = totalDemand / supplyUnits;
  const targetPrice =
    basePrice * Math.min(PRICE_CEILING, Math.max(PRICE_FLOOR, tightness ** exponent));
  const price = input.state.price + (targetPrice - input.state.price) * smoothing;

  const incentive =
    price > threshold * basePrice
      ? Math.min(1, (price - threshold * basePrice) / (0.6 * basePrice))
      : 0;
  const nextCapacity = supplyUnits * (1 + maxGrowth * incentive);

  return {
    nonRetailDemand,
    retailDemand,
    totalDemand,
    supplyUnits,
    filledUnits,
    availability,
    price,
    logisticsRevenue: filledUnits * price,
    nextState: { capacityUnits: nextCapacity, price },
  };
}
