/**
 * Market-tier realization legs: clearing, throughput, and capital.
 *
 * Pure computation split out of processSector. Below plants these legs are
 * unchanged; under plants they feed the revenue governor and the P1 production
 * chain. No reads or writes here, only the turn inputs.
 */
import { capacityHaircutFactor } from "@/lib/extraction/capacityHaircut";
import { computePriceRealization } from "@/lib/market/priceRealization";
import { computeThroughput, inputAvailability } from "@/lib/market/throughput";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import {
  CAPITAL_SEED_HEADROOM,
  MARKET_REALIZATION_DEVIATION_CAP,
  advanceCapitalStock,
  capitalUtilizationFactor,
  impliedOutputUnits,
} from "@/lib/market/capital";
import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";
import type { CorporateSector } from "@/lib/db/types";
import { retoolOperatingCapacityRatio } from "@/lib/corporations/retooling/rules";
import type { SectorClearingResult } from "@/lib/market/clearing";
import type { MarketContext } from "@/lib/market/marketContext";
import type { CorporationLookups } from "../types";

export interface MarketTiersInput {
  sector: Pick<
    CorporateSector,
    | "_id"
    | "clearingStartTurn"
    | "throughputStartTurn"
    | "capitalStock"
    | "sectorType"
    | "strategyId"
    | "transitionFromStrategyId"
    | "transitionStartTurn"
    | "retoolRescaleApplied"
  >;
  market: MarketContext;
  sectorId?: string;
  priceRealization?: number;
  priceRatioByCommodity: CorporationLookups["priceRatioByCommodity"];
  stateInputAvailabilityByState: CorporationLookups["stateInputAvailabilityByState"];
  strategySupply: Partial<Record<CommodityType, number>> | undefined;
  strategyDemand: Partial<Record<CommodityType, number>> | undefined;
  wideCommodityBalances: CorporationLookups["globalCommodityBalances"];
  /** The sector's state's raw balances, for state-scoped input availability. */
  stateBalances?: ReadonlyMap<CommodityType, { supply: number; demand: number }>;
  stateId: string;
  currentTurn: number;
  preFlipNameplateRevenue: number;
  perTurnGrowthRate: number;
  eraUnitScale: CorporationLookups["eraUnitScale"];
  /** Funded plants valuation uses the settled capacity ledger. */
  skipLegacyCapital?: boolean;
  skipLegacyThroughput?: boolean;
}

export interface MarketTiersResult {
  clearing: SectorClearingResult | undefined;
  clearingStartTurn: number | undefined;
  clearingFactor: number;
  priceRealization: number;
  throughputRaw: { throughput: number; bindingInput: CommodityType | null };
  throughputStartTurn: number | undefined;
  throughputFactor: number;
  governorCap: number;
  nameplateUnits: number;
  impliedUnits: number;
  newCapitalStock: number;
  capitalFactor: number;
}

/** Check the same local, priority and state availability used by throughput. */
export function allInputsAvailable(
  demand: MarketTiersInput["strategyDemand"],
  wide: MarketTiersInput["wideCommodityBalances"],
  local: ReadonlyMap<CommodityType, number> | undefined,
  priority: ReadonlyMap<CommodityType, number> | undefined,
  state: MarketTiersInput["stateBalances"]
): boolean {
  if (!demand) return true;
  for (const rawCommodity in demand) {
    if (!Object.hasOwn(demand, rawCommodity)) continue;
    const commodity = rawCommodity as CommodityType;
    if ((demand[commodity] ?? 0) <= 0) continue;
    let value = local?.get(commodity);
    const coordinated = priority?.get(commodity);
    if (coordinated !== undefined)
      value = typeof value === "number" ? Math.max(value, coordinated) : coordinated;
    if (state && isStateScopedCommodity(commodity) && !local?.has(commodity)) {
      const balance = state.get(commodity);
      if (balance) {
        const stateValue = inputAvailability(balance);
        value = typeof value === "number" ? Math.max(value, stateValue) : stateValue;
      }
    }
    const available =
      typeof value === "number" && Number.isFinite(value)
        ? value
        : inputAvailability(wide.get(commodity));
    if (available < 1) return false;
  }
  return true;
}

export function computeMarketTiers(input: MarketTiersInput): MarketTiersResult {
  const {
    sector,
    market,
    priceRatioByCommodity,
    stateInputAvailabilityByState,
    strategySupply,
    strategyDemand,
    wideCommodityBalances,
    stateBalances,
    stateId,
    currentTurn,
    preFlipNameplateRevenue,
    perTurnGrowthRate,
    eraUnitScale,
  } = input;

  // Price realization (marketSystemMode >= "realization", audit t806 Fix 1):
  // realized revenue is scaled by the lagged market price of the sector's
  // output mix, so shortages finally reward producers and gluts bleed them.
  // Weighted by pre-clamp strategy supply rates (the mix the sector sells),
  // lagged one turn via lookups.priceRatioByCommodity, damped + clamped in
  // computePriceRealization. Exactly 1 when the mode is off.
  // Clearing (marketSystemMode >= "clearing", Fix 2): the pre-pass factor
  // (soldFraction × (1+posture) × price leg) SUBSUMES plain realization -
  // when clearing is on it replaces the Tier-1 multiplier, ramped in per
  // sector so posture/volume shocks fade in like every other constraint.
  const sectorId = input.sectorId ?? sector._id.toString();
  const clearingBook = market.clearingBySectorId;
  const clearing =
    market.clearingEnabled && clearingBook?.size ? clearingBook.get(sectorId) : undefined;
  const clearingStartTurn =
    market.clearingEnabled && clearing && clearing.factor < 1
      ? (sector.clearingStartTurn ?? currentTurn)
      : (sector.clearingStartTurn ?? undefined);
  // Ramp only softens sub-1 factors (capacityHaircutFactor returns 1 for
  // factor >= 1); premium upside applies immediately - upside needs no
  // bankruptcy protection.
  const clearingFactor = clearing
    ? clearing.factor >= 1
      ? clearing.factor
      : capacityHaircutFactor(clearing.factor, clearingStartTurn, currentTurn)
    : 1;
  const priceRealization =
    input.priceRealization ??
    (market.realizationEnabled && !market.clearingEnabled
      ? computePriceRealization(strategySupply ?? {}, priceRatioByCommodity)
      : 1);
  // Throughput coupling (marketSystemMode >= "clearing", audit t806 D1):
  // realized output is throttled by the scarcest available input (Leontief),
  // using lagged local delivery availability when freight settlement is active
  // and lagged global balances otherwise. A throttled sector therefore cannot
  // deepen the shortage that throttled it within the same turn. Ramped in per
  // sector over the same 240-turn window as the capacity haircut.
  const throughputRaw =
    market.throughputEnabled && !input.skipLegacyThroughput
      ? computeThroughput(
          strategyDemand ?? {},
          wideCommodityBalances,
          resolveInputAvailability(
            strategyDemand,
            stateInputAvailabilityByState.get(stateId),
            market.groupSupplyAvailabilityBySector?.get(sectorId) ??
              market.internalInputAvailabilityBySectorId?.get(sectorId),
            stateBalances
          )
        )
      : { throughput: 1, bindingInput: null };
  const throughputStartTurn =
    market.throughputEnabled && throughputRaw.throughput < 1
      ? (sector.throughputStartTurn ?? currentTurn)
      : (sector.throughputStartTurn ?? undefined);
  // capacityHaircutFactor already ramps throughput in from 1 (flip = no-op).
  // The launch-safety governor adds only the downside floor: an input-starved
  // sector's revenue can't be cut more than `cap` below the ledger baseline
  // (throughput's baseline is 1 - ledger has no input gate). No second ramp.
  const throughputRamped =
    throughputRaw.throughput >= 1
      ? 1
      : capacityHaircutFactor(throughputRaw.throughput, throughputStartTurn, currentTurn);
  const governorCap = market.governorCap ?? MARKET_REALIZATION_DEVIATION_CAP;
  const throughputFactor = market.throughputEnabled
    ? Math.max(throughputRamped, 1 - governorCap)
    : throughputRamped;
  // Capital tier (marketSystemMode >= "capital", Fix 4 v1): capacity is
  // seeded with headroom at first exposure (mode flip = no-op), advances
  // with the growth slider minus depreciation, and gates realized output
  // like geological capacity gates extraction. No ramp needed - the seed
  // headroom IS the grace period; only sustained non-investment bites.
  // Nameplate output units of the sector's (pre-realization) revenue base, on
  // the same DAILY basis as `newRevenue`. Computed unconditionally because the
  // P1 units telemetry below reports it in every mode; the capital tier still
  // only gates on it when capital mode is on (0 otherwise, as before).
  // `preFlipNameplateRevenue === newRevenue` in every mode below "plants", so
  // this whole block is byte-identical outside plants; under plants it computes
  // the pre-flip baseline the governor anchors on, and the authoritative plants
  // capacity is derived from it just below.
  const nameplateUnits = input.skipLegacyCapital
    ? 0
    : impliedOutputUnits(
        preFlipNameplateRevenue,
        strategySupply ?? {},
        COMMODITY_BASE_PRICES,
        eraUnitScale
      );
  const impliedUnits = market.capitalEnabled ? nameplateUnits : 0;
  const newCapitalStock = input.skipLegacyCapital
    ? 0
    : market.capitalEnabled
      ? advanceCapitalStock({
          prevStock:
            typeof sector.capitalStock === "number"
              ? sector.capitalStock
              : nameplateUnits * CAPITAL_SEED_HEADROOM,
          currentGrowthRate: perTurnGrowthRate,
        })
      : 0;
  // Ticket 1424: mid-retool, owned stock sits on the DESTINATION strategy's
  // units while `impliedUnits` is measured on the BLENDED recipe. Comparing
  // them raw read a standard to vehicle_assembly plant as ~2% utilized (2.26
  // vehicle units against 85 blended units) and the governor baseline, which
  // carries this factor, cut realized revenue to ~3% of nameplate while inputs
  // were still billed on the full operating capacity. Express the stock in the
  // same blended units the plants tier operates (1 off-transition and for any
  // stock not yet converted, so non-retool sectors are byte-identical).
  const capitalStockOnImpliedBasis =
    !input.skipLegacyCapital &&
    market.capitalEnabled &&
    market.plantsEnabled &&
    sector.retoolRescaleApplied === true
      ? newCapitalStock *
        retoolOperatingCapacityRatio({
          sectorType: sector.sectorType,
          strategyId: sector.strategyId,
          transitionFromStrategyId: sector.transitionFromStrategyId,
          transitionStartTurn: sector.transitionStartTurn,
          retoolRescaleApplied: sector.retoolRescaleApplied,
          currentTurn,
        })
      : newCapitalStock;
  const capitalFactor = input.skipLegacyCapital
    ? 1
    : market.capitalEnabled
      ? capitalUtilizationFactor(capitalStockOnImpliedBasis, impliedUnits)
      : 1;

  return {
    clearing,
    clearingStartTurn,
    clearingFactor,
    priceRealization,
    throughputRaw,
    throughputStartTurn,
    throughputFactor,
    governorCap,
    nameplateUnits,
    impliedUnits,
    newCapitalStock,
    capitalFactor,
  };
}

/** Project availability onto this recipe only when another book contributes. */
function resolveInputAvailability(
  demand: MarketTiersInput["strategyDemand"],
  local: ReadonlyMap<CommodityType, number> | undefined,
  priority: ReadonlyMap<CommodityType, number> | undefined,
  state: MarketTiersInput["stateBalances"]
): ReadonlyMap<CommodityType, number> | undefined {
  if (!demand || (!priority?.size && !state?.size)) return local;
  let overrides: Map<CommodityType, number> | undefined;
  for (const key in demand) {
    if (!Object.hasOwn(demand, key)) continue;
    const commodity = key as CommodityType;
    if ((demand[commodity] ?? 0) <= 0) continue;
    const coordinated = priority?.get(commodity);
    const balance =
      state && isStateScopedCommodity(commodity) && !local?.has(commodity)
        ? state.get(commodity)
        : undefined;
    if (coordinated === undefined && !balance) continue;
    let value = local?.get(commodity);
    if (coordinated !== undefined)
      value = typeof value === "number" ? Math.max(value, coordinated) : coordinated;
    if (balance) {
      const stateValue = inputAvailability(balance);
      value = typeof value === "number" ? Math.max(value, stateValue) : stateValue;
    }
    if (value !== undefined) (overrides ??= new Map()).set(commodity, value);
  }
  if (!overrides) return local;
  if (local?.size) {
    for (const key in demand) {
      if (!Object.hasOwn(demand, key)) continue;
      const commodity = key as CommodityType;
      if (overrides.has(commodity)) continue;
      const value = local.get(commodity);
      if (value !== undefined) overrides.set(commodity, value);
    }
  }
  return overrides;
}
