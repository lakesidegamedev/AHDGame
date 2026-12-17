/** Input demand uses the market ledger recipe, production utilization and era unit scale. */
import { plantUtilizationForInputs } from "@/lib/corporations/rules/energyProductivityRamp";
import { plantThroughputMultiplier } from "@/lib/corporations/rules/plantThroughput";
import {
  createStrategyRatesLookup,
  getEffectiveStrategyRates,
} from "@/lib/constants/sectorStrategies";
import { getInputMultiplier } from "@/lib/utils/productionPolicy";
import {
  COMMODITY_BASE_PRICES,
  NATCORP_COMMODITY_MULTIPLIER,
  dollarsToUnits,
  type CommodityType,
} from "@/lib/constants/commodities";
import {
  supplyAgreementRequiresState,
  supplyAgreementScopeKey,
} from "@/lib/market/commodityMarketScope";
import type { SupplyAgreementDemandSector } from "@/lib/turn/corporation/settleSupplyAgreementsAllocation";
/**
 * Input units one sector demands this turn, keyed by commodity.
 *
 * Per-sector form lets internal-supply and group-supply passes split an
 * agreement across each sector's plants without rebuilding a discarded
 * corporation-wide map. State-scope keys belong to the buyer aggregate.
 */
export function computeSupplyAgreementSectorDemand(args: {
  preset?: string;
  hardwareInputReliefStartTurn?: number;
  sector: SupplyAgreementDemandSector;
  ratesFor?: ReturnType<typeof createStrategyRatesLookup>;
  currentTurn: number;
  unitScale: number;
  plantsEnabled: boolean;
}): Map<CommodityType, number> {
  const units = new Map<CommodityType, number>();
  const sector = args.sector;
  if (args.plantsEnabled && sector.mothballed === true) return units;
  const unitScale = Number.isFinite(args.unitScale) && args.unitScale > 0 ? args.unitScale : 1;
  const rates =
    args.ratesFor?.(sector) ??
    getEffectiveStrategyRates(
      sector.sectorType,
      sector.strategyId ?? "standard",
      sector.transitionFromStrategyId,
      sector.transitionStartTurn,
      args.currentTurn,
      args.preset,
      args.hardwareInputReliefStartTurn
    );
  const utilization =
    args.plantsEnabled &&
    typeof sector.producedUnits === "number" &&
    typeof sector.capacityUnits === "number" &&
    sector.capacityUnits > 0
      ? plantUtilizationForInputs(
          sector.producedUnits,
          sector.capacityUnits,
          plantThroughputMultiplier(sector, args.currentTurn, args.preset)
        )
      : 1;
  const inputMultiplier = getInputMultiplier(sector.productionPolicyLevel ?? 0);
  const natcorpMultiplier = sector.isNatcorp ? NATCORP_COMMODITY_MULTIPLIER : 1;
  const demand = rates.demand ?? {};
  // Object.keys would allocate one array per sector; the table is plain data
  // and every key is a commodity, so iterate it directly.
  for (const commodity in demand) {
    const rate = demand[commodity as CommodityType];
    if (!(rate && rate > 0)) continue;
    const basePrice = COMMODITY_BASE_PRICES[commodity as CommodityType];
    if (!(basePrice > 0)) continue;
    const demanded =
      dollarsToUnits(Math.max(0, sector.revenueAnchor) * rate, basePrice) *
      unitScale *
      inputMultiplier *
      natcorpMultiplier *
      utilization;
    if (!(demanded > 0)) continue;
    units.set(commodity as CommodityType, demanded);
  }
  return units;
}

export function computeSupplyAgreementBuyerDemand(args: {
  preset?: string;
  hardwareInputReliefStartTurn?: number;
  sectors: readonly SupplyAgreementDemandSector[];
  currentTurn: number;
  unitScale: number;
  plantsEnabled: boolean;
}): Map<string, Map<string, number>> {
  const result = new Map<string, Map<string, number>>();

  const ratesFor = createStrategyRatesLookup(
    args.currentTurn,
    args.preset,
    args.hardwareInputReliefStartTurn
  );
  for (const sector of args.sectors) {
    const demand = computeSupplyAgreementSectorDemand({
      ratesFor,
      preset: args.preset,
      hardwareInputReliefStartTurn: args.hardwareInputReliefStartTurn,
      sector,
      currentTurn: args.currentTurn,
      unitScale: args.unitScale,
      plantsEnabled: args.plantsEnabled,
    });
    if (demand.size === 0) continue;
    const byKey = result.get(sector.corporationId) ?? new Map<string, number>();
    for (const [commodity, units] of demand) {
      byKey.set(commodity, (byKey.get(commodity) ?? 0) + units);
      if (sector.stateId && supplyAgreementRequiresState(commodity)) {
        const stateKey = supplyAgreementScopeKey(commodity, sector.stateId);
        byKey.set(stateKey, (byKey.get(stateKey) ?? 0) + units);
      }
    }
    result.set(sector.corporationId, byKey);
  }

  return result;
}
