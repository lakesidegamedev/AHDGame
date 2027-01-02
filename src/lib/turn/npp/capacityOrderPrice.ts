/** Price of a capacity order at a site the company already runs, and the build order it becomes. */
import type { CorporateSector, SectorBuildOrder } from "@/lib/db/types";
import type { NppPlantsContext } from "@/lib/turn/npp/corpDecisionTypes";
import { CAPACITY_BUILD_TURNS, computeBuildCost } from "@/lib/constants/capacityEconomy";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import {
  materialBuildOrderFromCost,
  toMaterialBuildOrderFields,
} from "@/lib/corporations/rules/materialCapex";

export interface CapacityOrderPriceInput {
  plants: NppPlantsContext;
  sector: CorporateSector;
  countryId: string;
  units: number;
  marketSharePercent: number;
  nationalMarketSharePercent: number;
  commodityDominanceRatio: number;
  /** Business Acumen of the CEO; an NPP CEO has none and passes the neutral value. */
  acumen: number;
  techGrowthCostMultiplier?: number;
}

/** The same list price a player pays through `buildCapacity`: no founding discount at an existing site. */
export function priceCapacityOrder(input: CapacityOrderPriceInput) {
  const { plants, sector, units, countryId } = input;
  const price = computeBuildCost({
    sectorType: sector.sectorType,
    units,
    strategyId: sector.strategyId ?? null,
    year: plants.year,
    preset: plants.preset,
    eraUnitScale: plants.eraUnitScale,
    marketSharePercent: input.marketSharePercent,
    nationalMarketSharePercent: input.nationalMarketSharePercent,
    commodityDominanceRatio: input.commodityDominanceRatio,
    primeRate: plants.primeRateOf(countryId),
    acumen: input.acumen,
    hostCostOfLivingIndex: plants.costOfLivingOf(sector.stateId),
    founding: false,
    ...(input.techGrowthCostMultiplier !== undefined
      ? { techGrowthCostMultiplier: input.techGrowthCostMultiplier }
      : {}),
    buildPriceScale: plants.buildPriceScale,
    liveBomPriceIndex: plants.liveBomPriceIndexOf?.(sector.sectorType, countryId),
    liveBomShare: plants.capexLiveBomShare,
  });
  const materialOrder = (buildTurns: number) =>
    plants.materialCapexEnabled
      ? materialBuildOrderFromCost({
          sectorType: sector.sectorType,
          unitsOrdered: units,
          plantUnits: plantSizeForSector(sector),
          buildTurns,
          cost: price,
          livePrices: plants.livePricesOf?.(countryId),
          eraUnitScale: plants.eraUnitScale,
        })
      : null;
  const material = materialOrder(Math.max(1, CAPACITY_BUILD_TURNS(sector.sectorType)));
  return {
    price,
    costAnchor: material ? material.costPaidAnchor : price.totalAnchor,
    /** The queue entry for a cash-paid order delivered over `buildTurns`. */
    orderOver(turn: number, buildTurns: number): SectorBuildOrder {
      const paced = materialOrder(buildTurns);
      return {
        unitsOrdered: units,
        strategyId: sector.strategyId ?? null,
        costPaidAnchor: paced ? paced.costPaidAnchor : price.totalAnchor,
        materialBudgetAnchor: paced ? paced.materialBudgetAnchor : price.materialCostAnchor,
        startTurn: turn,
        onlineTurn: turn + buildTurns,
        smooth: true,
        deliveryBaseFraction: 0,
        ...(plants.wholePlants ? { plantUnits: plantSizeForSector(sector) } : {}),
        ...(paced ? toMaterialBuildOrderFields(paced) : {}),
      };
    },
  };
}
