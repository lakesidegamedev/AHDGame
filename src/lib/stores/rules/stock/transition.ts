/**
 * Smooth 48-96 turn phase-in from legacy pass-through retail to stock-holding
 * stores. Splits each state's routed budget between the retiring legacy slice
 * and the growing stocked-shelf slice, holds idle fixed costs at zero for the
 * first quarter so overbuilt corporations can mothball, and lets legacy cash
 * flow fund initial shelf restocking without minting money or goods.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import { allocateByWeight, storeCoverage, wholesaleBudget } from "../storeRules";
import { storeInputAvailability, strategyRules } from "./strategies";
import {
  STORE_GOODS,
  type GoodMap,
  type StateBudgets,
  type StockedStore,
  type StoreGood,
} from "./types";

export const RETAIL_TRANSITION_MIN_TURNS = 48;
export const RETAIL_TRANSITION_DEFAULT_TURNS = 72;
export const RETAIL_TRANSITION_MAX_TURNS = 96;
/** Share of the transition window during which idle capacity pays no extra fixed cost. */
export const FIXED_COST_GRACE_SHARE = 0.25;
/** Legacy pass-through markup on the retiring slice. */
export const LEGACY_MARKUP_DEFAULT = 0.4;
/** Turns ahead of `stockShare` that restock floors peek so shelves are ready before demand lands. */
export const RESTOCK_LEAD_TURNS = 3;

export interface RetailTransitionConfig {
  startTurn: number;
  /** Length of the rollout in turns (48-96 recommended; 1 models a cold switch). */
  durationTurns: number;
  legacyMarkup?: number;
}

export interface RetailTransitionPhase {
  turn: number;
  /** Overall rollout progress in [0, 1]. */
  progress: number;
  /** Share of household routed budget settled through stocked shelves. */
  stockShare: number;
  /** Share of household routed budget still settled through legacy pass-through. */
  legacyShare: number;
  /** Share of idle installed capacity billed for fixed inputs, in [0, 1]. */
  idleFixedCostShare: number;
  /** Share of target sales for pre-ordering initial shelf stock ahead of incoming demand. */
  restockLeadShare: number;
  legacyMarkup: number;
  active: boolean;
  complete: boolean;
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

export function retailTransitionPhase(
  config: RetailTransitionConfig | null | undefined,
  turn: number
): RetailTransitionPhase {
  if (!config || !Number.isFinite(config.startTurn)) {
    return {
      turn,
      progress: 1,
      stockShare: 1,
      legacyShare: 0,
      idleFixedCostShare: 1,
      restockLeadShare: 0,
      legacyMarkup: LEGACY_MARKUP_DEFAULT,
      active: false,
      complete: true,
    };
  }
  const duration = Math.max(1, Math.floor(config.durationTurns));
  const legacyMarkup =
    typeof config.legacyMarkup === "number" &&
    Number.isFinite(config.legacyMarkup) &&
    config.legacyMarkup >= 0
      ? config.legacyMarkup
      : LEGACY_MARKUP_DEFAULT;

  if (turn < config.startTurn) {
    return {
      turn,
      progress: 0,
      stockShare: 0,
      legacyShare: 1,
      idleFixedCostShare: 0,
      restockLeadShare: 0,
      legacyMarkup,
      active: false,
      complete: false,
    };
  }
  const elapsed = turn - config.startTurn;
  if (elapsed >= duration) {
    return {
      turn,
      progress: 1,
      stockShare: 1,
      legacyShare: 0,
      idleFixedCostShare: 1,
      restockLeadShare: 0,
      legacyMarkup,
      active: false,
      complete: true,
    };
  }
  const progress = clamp01(elapsed / duration);
  const idleFixedCostShare =
    progress <= FIXED_COST_GRACE_SHARE
      ? 0
      : clamp01((progress - FIXED_COST_GRACE_SHARE) / (1 - FIXED_COST_GRACE_SHARE));
  const restockLeadShare = clamp01((elapsed + RESTOCK_LEAD_TURNS) / duration);
  return {
    turn,
    progress,
    stockShare: progress,
    legacyShare: 1 - progress,
    idleFixedCostShare,
    restockLeadShare,
    legacyMarkup,
    active: true,
    complete: false,
  };
}

/** Splits every state's routed budget into legacy pass-through and stocked-shelf buckets. */
export function splitBudgetsForTransition(
  budgets: StateBudgets,
  stockShare: number
): { legacyBudgets: StateBudgets; stockedBudgets: StateBudgets } {
  const s = clamp01(stockShare);
  const l = 1 - s;
  const legacyBudgets: StateBudgets = {};
  const stockedBudgets: StateBudgets = {};
  for (const [stateId, byGood] of Object.entries(budgets)) {
    const leg: GoodMap<number> = {};
    const stk: GoodMap<number> = {};
    for (const g of STORE_GOODS) {
      const b = Math.max(0, byGood[g] ?? 0);
      leg[g] = b * l;
      stk[g] = b * s;
    }
    legacyBudgets[stateId] = leg;
    stockedBudgets[stateId] = stk;
  }
  return { legacyBudgets, stockedBudgets };
}

export interface LegacyChannelSlice {
  stateId: string;
  good: StoreGood;
  budget: number;
  /** Wholesale spend routed through legacy stores (before market fill). */
  storeWholesaleWanted: number;
  /** Markup paid to legacy stores if wholesale fills 100%. */
  storeMarkupWanted: number;
  /** Direct spend when local capacity cannot cover legacy routed demand (no friction). */
  directSpendWanted: number;
  /** Per-store share of this (state, good) legacy markup. */
  markupByStore: Record<string, number>;
  /** Per-store units resold in this legacy slice (at 100% fill). */
  unitsByStore: Record<string, number>;
}

export interface LegacySliceResult {
  channels: LegacyChannelSlice[];
  markupByStore: Record<string, number>;
  unitsByStore: Record<string, number>;
  usedCapacityByStore: Record<string, number>;
}

/**
 * Settles the retiring pass-through slice using input-adjusted physical
 * throughput in each store's home state, converting legacy budgets into
 * physical wholesale units so combined legacy + stocked volume stays within
 * each store's physical throughput limit at any wholesale price.
 */
export function settleLegacyPassThroughSlice(input: {
  stores: readonly StockedStore[];
  stateIds: readonly string[];
  legacyBudgets: StateBudgets;
  wholesale: Readonly<Record<StoreGood, number>>;
  legacyMarkup: number;
  inputAvailability?: Readonly<Partial<Record<CommodityType, number>>>;
}): LegacySliceResult {
  const availability = input.inputAvailability ?? {};
  const storesByState = new Map<string, { id: string; weight: number; throughput: number }[]>();
  const throughputByStore = new Map<string, number>();
  for (const s of input.stores) {
    const rules = strategyRules(s.strategyId);
    const effectiveThroughput =
      rules.throughputPerUnit * storeInputAvailability(rules, availability);
    const weight = Math.max(0, s.capacityUnits) * effectiveThroughput;
    throughputByStore.set(s.id, rules.throughputPerUnit);
    if (!(weight > 0)) continue;
    const list = storesByState.get(s.homeStateId) ?? [];
    list.push({ id: s.id, weight, throughput: rules.throughputPerUnit });
    storesByState.set(s.homeStateId, list);
  }

  const channels: LegacyChannelSlice[] = [];
  const markupByStore: Record<string, number> = {};
  const unitsByStore: Record<string, number> = {};
  for (const stateId of [...input.stateIds].sort()) {
    const local = storesByState.get(stateId) ?? [];
    const stateCapUnits = local.reduce((n, x) => n + x.weight, 0);
    const totalLegacyUnitsWanted = STORE_GOODS.reduce((n, g) => {
      const b = Math.max(0, input.legacyBudgets[stateId]?.[g] ?? 0);
      const price = Math.max(1e-9, input.wholesale[g]);
      return n + wholesaleBudget(b, input.legacyMarkup) / price;
    }, 0);
    const cov = storeCoverage(stateCapUnits, totalLegacyUnitsWanted);
    for (const good of STORE_GOODS) {
      const budget = Math.max(0, input.legacyBudgets[stateId]?.[good] ?? 0);
      const viaStore = budget * cov;
      const directSpendWanted = budget - viaStore;
      const storeWholesaleWanted = wholesaleBudget(viaStore, input.legacyMarkup);
      const storeMarkupWanted = viaStore - storeWholesaleWanted;
      const price = Math.max(1e-9, input.wholesale[good]);
      const allocMarkup = allocateByWeight(local, storeMarkupWanted);
      const allocUnits = allocateByWeight(local, storeWholesaleWanted / price);
      const rowMarkup: Record<string, number> = {};
      const rowUnits: Record<string, number> = {};
      for (const [id, m] of allocMarkup) {
        rowMarkup[id] = m;
        markupByStore[id] = (markupByStore[id] ?? 0) + m;
      }
      for (const [id, u] of allocUnits) {
        rowUnits[id] = u;
        unitsByStore[id] = (unitsByStore[id] ?? 0) + u;
      }
      channels.push({
        stateId,
        good,
        budget,
        storeWholesaleWanted,
        storeMarkupWanted,
        directSpendWanted,
        markupByStore: rowMarkup,
        unitsByStore: rowUnits,
      });
    }
  }
  const usedCapacityByStore: Record<string, number> = {};
  for (const [id, units] of Object.entries(unitsByStore)) {
    const tp = throughputByStore.get(id) ?? 1;
    usedCapacityByStore[id] = tp > 0 ? units / tp : units;
  }
  return { channels, markupByStore, unitsByStore, usedCapacityByStore };
}

/**
 * Estimates gentle per-store restock floors while shelves ramp up from empty,
 * so stores order a few turns ahead of incoming `stockShare` instead of running
 * out on turn 1 or spiking wholesale orders all at once.
 */
export function transitionRestockFloors(input: {
  stores: readonly StockedStore[];
  stateIds: readonly string[];
  budgets: StateBudgets;
  wholesale: Readonly<Record<StoreGood, number>>;
  restockLeadShare: number;
}): Record<string, GoodMap<number>> {
  const lead = clamp01(input.restockLeadShare);
  if (!(lead > 0)) return {};
  const floors: Record<string, GoodMap<number>> = {};
  // Split each state's incoming demand across eligible stores with enough cushion for cheap formats.
  for (const good of STORE_GOODS) {
    const price = Math.max(1e-9, input.wholesale[good]);
    for (const stateId of input.stateIds) {
      const incomingUnits = ((input.budgets[stateId]?.[good] ?? 0) * lead) / price;
      if (!(incomingUnits > 0)) continue;
      const eligible = input.stores.filter((s) => {
        if (!s.range.includes(good) || !(s.capacityUnits > 0)) return false;
        const rules = strategyRules(s.strategyId);
        return rules.reach === "country" || s.homeStateId === stateId;
      });
      if (eligible.length === 0) continue;
      const share = incomingUnits / eligible.length;
      for (const s of eligible) {
        const map = floors[s.id] ?? {};
        map[good] = (map[good] ?? 0) + share;
        floors[s.id] = map;
      }
    }
  }
  return floors;
}
