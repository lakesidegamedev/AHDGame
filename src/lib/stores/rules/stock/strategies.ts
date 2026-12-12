/**
 * Retail formats. Local formats are cheap to run and serve their home state;
 * e-commerce reaches the whole country but needs many more inputs and pays
 * extra freight on every sale outside its home state.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import type { RetailStrategyId, StockedStore, StoreGood, StorePricing } from "./types";

type InputRates = Partial<Record<CommodityType, number>>;

export interface RetailStrategyRules {
  id: RetailStrategyId;
  name: string;
  reach: "state" | "country";
  /** Goods resold per shelf unit per turn. */
  throughputPerUnit: number;
  /** Inputs per shelf unit per turn, paid whether or not anything sells. */
  fixedInputs: InputRates;
  /** Inputs per unit of goods resold. */
  variableInputs: InputRates;
  /** Extra freight per unit sold outside the home state. */
  outsideStateFreight: number;
  /** Service multiplier on sales outside the home state. */
  outsideStateService: number;
  /** Most stock a shelf unit holds, in turns of its throughput. */
  shelfTurns: number;
  defaultCoverTurns: number;
  /** Multiplies each good's base spoilage rate. */
  spoilageMultiplier: number;
  service: Record<StoreGood, number>;
  defaultPricing: StorePricing;
}

/**
 * Retail shelf spoilage per turn. Climate-controlled retail shelves lose far
 * less than raw bulk commodity stockpiles (`COMMODITY_SPOILAGE_PER_TURN`),
 * while still punishing deep food hoarding and long-distance parcel shipping.
 */
export const RETAIL_SPOILAGE_PER_TURN: Readonly<Record<StoreGood, number>> = {
  food: 0.012,
  consumer_goods: 0.0015,
  electronics: 0.003,
};

export const RETAIL_STOCK_STRATEGIES: Readonly<Record<RetailStrategyId, RetailStrategyRules>> = {
  brick_mortar: {
    id: "brick_mortar",
    name: "Brick & Mortar",
    reach: "state",
    throughputPerUnit: 1,
    fixedInputs: { real_estate_services: 0.025, energy: 0.01 },
    variableInputs: { plastics: 0.008, freight: 0.01 },
    outsideStateFreight: 0,
    outsideStateService: 1,
    shelfTurns: 3,
    defaultCoverTurns: 2,
    spoilageMultiplier: 0.75,
    service: { food: 1.15, consumer_goods: 1, electronics: 0.95 },
    defaultPricing: { basis: "average_cost", blanketMarkup: 0.15 },
  },
  standard: {
    id: "standard",
    name: "Standard",
    reach: "state",
    throughputPerUnit: 1,
    fixedInputs: { real_estate_services: 0.02, energy: 0.012 },
    variableInputs: { freight: 0.025, advertising: 0.012, plastics: 0.01 },
    outsideStateFreight: 0,
    outsideStateService: 1,
    shelfTurns: 5,
    defaultCoverTurns: 3,
    spoilageMultiplier: 1,
    service: { food: 1, consumer_goods: 1, electronics: 1 },
    defaultPricing: { basis: "average_cost", blanketMarkup: 0.2 },
  },
  ecommerce: {
    id: "ecommerce",
    name: "E-Commerce",
    reach: "country",
    throughputPerUnit: 1,
    fixedInputs: {
      software: 0.012,
      network_services: 0.012,
      electronics: 0.008,
      real_estate_services: 0.012,
      energy: 0.012,
    },
    variableInputs: {
      freight: 0.11,
      advertising: 0.015,
      financial_services: 0.015,
      plastics: 0.015,
    },
    outsideStateFreight: 0.07,
    outsideStateService: 0.85,
    shelfTurns: 10,
    defaultCoverTurns: 6,
    spoilageMultiplier: 1.75,
    service: { food: 0.8, consumer_goods: 1.1, electronics: 1.1 },
    defaultPricing: { basis: "replacement_cost", blanketMarkup: 0.35 },
  },
  ecommerce_fulfillment: {
    id: "ecommerce_fulfillment",
    name: "E-Commerce Fulfillment",
    reach: "country",
    throughputPerUnit: 1.6,
    fixedInputs: {
      software: 0.016,
      network_services: 0.016,
      electronics: 0.012,
      real_estate_services: 0.02,
      energy: 0.016,
      construction_services: 0.008,
      vehicles: 0.012,
    },
    variableInputs: {
      freight: 0.1,
      advertising: 0.015,
      financial_services: 0.015,
      plastics: 0.015,
    },
    outsideStateFreight: 0.05,
    outsideStateService: 0.925,
    shelfTurns: 16,
    defaultCoverTurns: 10,
    spoilageMultiplier: 1.5,
    service: { food: 0.9, consumer_goods: 1.1, electronics: 1.1 },
    defaultPricing: { basis: "replacement_cost", blanketMarkup: 0.32 },
  },
};

export function strategyRules(id: RetailStrategyId): RetailStrategyRules {
  return RETAIL_STOCK_STRATEGIES[id];
}

/** Max auto stock cover for perishable food inside deep warehouse formats so fresh food does not rot. */
export const PERISHABLE_AUTO_COVER_CAP = 2.5;

/** Effective stock cover target for one good, capping perishable food automatically unless explicitly set. */
export function targetCoverForGood(
  store: Pick<StockedStore, "strategyId" | "targetCoverTurns" | "targetCoverByGood">,
  good: StoreGood
): number {
  const rules = strategyRules(store.strategyId);
  const explicitGood = store.targetCoverByGood?.[good];
  if (typeof explicitGood === "number" && Number.isFinite(explicitGood) && explicitGood > 0) {
    return Math.min(rules.shelfTurns, explicitGood);
  }
  const hasExplicit =
    typeof store.targetCoverTurns === "number" &&
    Number.isFinite(store.targetCoverTurns) &&
    store.targetCoverTurns > 0;
  const base = hasExplicit
    ? Math.min(rules.shelfTurns, store.targetCoverTurns!)
    : rules.defaultCoverTurns;
  if (good === "food" && !hasExplicit) {
    return Math.min(base, PERISHABLE_AUTO_COVER_CAP);
  }
  return base;
}

/** Every input the format uses, fixed and variable. */
export function strategyInputs(rules: RetailStrategyRules): CommodityType[] {
  const keys = new Set<CommodityType>();
  for (const key of Object.keys(rules.fixedInputs)) keys.add(key as CommodityType);
  for (const key of Object.keys(rules.variableInputs)) keys.add(key as CommodityType);
  return [...keys].sort();
}

/** The binding input sets how much of the store can run; absent inputs read as fully available. */
export function storeInputAvailability(
  rules: RetailStrategyRules,
  availability: Readonly<Partial<Record<CommodityType, number>>>
): number {
  let least = 1;
  for (const input of strategyInputs(rules)) {
    const share = availability[input];
    if (typeof share === "number" && Number.isFinite(share)) least = Math.min(least, share);
  }
  return Math.max(0, least);
}

const costOf = (rates: InputRates, prices: Readonly<Partial<Record<CommodityType, number>>>) => {
  let total = 0;
  for (const [input, rate] of Object.entries(rates)) {
    const price = prices[input as CommodityType];
    total += (rate ?? 0) * (typeof price === "number" && price > 0 ? price : 1);
  }
  return total;
};

export interface RunningCosts {
  fixed: number;
  variable: number;
  outsideFreight: number;
  /** Multi-category merchandising complexity cost for generalist assortments. */
  complexity: number;
  /** Signed conglomerate scope adjustment: negative for single-sector specialists, positive for 3+ distinct sectors. */
  scopeAdjustment: number;
  total: number;
}

export interface FreightUnits {
  /** Inbound + local delivery freight, cleared in the store's home state first. */
  localUnits: number;
  /** Extra interstate linehaul freight for out-of-state deliveries. */
  interstateUnits: number;
  totalUnits: number;
}

/** Physical freight units a store pulls from the logistics sector this turn. */
export function storeFreightUnits(input: {
  rules: RetailStrategyRules;
  unitsSold: number;
  unitsSoldOutsideHome: number;
}): FreightUnits {
  const localUnits = Math.max(0, input.unitsSold) * (input.rules.variableInputs.freight ?? 0);
  const interstateUnits = Math.max(0, input.unitsSoldOutsideHome) * input.rules.outsideStateFreight;
  return { localUnits, interstateUnits, totalUnits: localUnits + interstateUnits };
}

/** Running cost of reselling one unit, outside-state freight excluded. */
export function variableCostPerUnit(
  rules: RetailStrategyRules,
  inputPrices: Readonly<Partial<Record<CommodityType, number>>>
): number {
  return costOf(rules.variableInputs, inputPrices);
}

export function storeRunningCosts(input: {
  rules: RetailStrategyRules;
  capacityUnits: number;
  unitsSold: number;
  unitsSoldOutsideHome: number;
  inputPrices: Readonly<Partial<Record<CommodityType, number>>>;
  /**
   * Share of idle capacity billed for fixed inputs, in [0, 1]. 1 is full new
   * rules; during a phase-in it ramps from 0 (legacy utilization-billed) to 1.
   */
  idleFixedCostShare?: number;
  /** Capacity units currently used by sales (including any legacy slice). */
  usedCapacityUnits?: number;
  /** Per-unit complexity cost from carrying multiple store categories. */
  complexityCostPerUnit?: number;
  /** Multiplier on fixed running inputs from national chain standardization (1.0 for 1 state, down to 0.85). */
  fixedCostMultiplier?: number;
  /** Multiplier from conglomerate scope (0.88 for 1-sector specialist, 1.0 for 2, up to 1.45 for 12+). */
  scopeCostMultiplier?: number;
}): RunningCosts {
  const cap = Math.max(0, input.capacityUnits);
  const idleShare =
    typeof input.idleFixedCostShare === "number" && Number.isFinite(input.idleFixedCostShare)
      ? Math.min(1, Math.max(0, input.idleFixedCostShare))
      : 1;
  const used =
    typeof input.usedCapacityUnits === "number" && Number.isFinite(input.usedCapacityUnits)
      ? Math.min(cap, Math.max(0, input.usedCapacityUnits))
      : cap;
  const billedCapacity = used + idleShare * Math.max(0, cap - used);
  const fixedMult =
    typeof input.fixedCostMultiplier === "number" && Number.isFinite(input.fixedCostMultiplier)
      ? Math.max(0, input.fixedCostMultiplier)
      : 1;
  const fixed = billedCapacity * costOf(input.rules.fixedInputs, input.inputPrices) * fixedMult;
  const variable =
    Math.max(0, input.unitsSold) * costOf(input.rules.variableInputs, input.inputPrices);
  const freightPrice = input.inputPrices.freight;
  const outsideFreight =
    Math.max(0, input.unitsSoldOutsideHome) *
    input.rules.outsideStateFreight *
    (typeof freightPrice === "number" && freightPrice > 0 ? freightPrice : 1);
  const complexity = Math.max(0, input.unitsSold) * Math.max(0, input.complexityCostPerUnit ?? 0);
  const baseTotal = fixed + variable + outsideFreight + complexity;
  const scopeMult =
    typeof input.scopeCostMultiplier === "number" && Number.isFinite(input.scopeCostMultiplier)
      ? Math.max(0, input.scopeCostMultiplier)
      : 1;
  const scopeAdjustment = baseTotal * (scopeMult - 1);
  return {
    fixed,
    variable,
    outsideFreight,
    complexity,
    scopeAdjustment,
    total: baseTotal + scopeAdjustment,
  };
}
