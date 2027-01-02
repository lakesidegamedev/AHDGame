/** Commodity-level build toll for one company's orders, priced exactly as a player's build is. */
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { NppPlantsContext } from "@/lib/turn/npp/corpDecisionTypes";
import {
  sectorOutputCommodities,
  toDominanceSector,
} from "@/lib/corporations/commodityDominanceContext";
import {
  commodityDominanceRatio,
  memoSupplyMixOf,
  type CommodityDominanceSector,
} from "@/lib/corporations/rules/commodityDominance";

/**
 * This company's potential output (owned plus queued plus the order) of each
 * commodity a sector makes, over world demand (state demand for freight and
 * local services). 0 when demand is unknown.
 */
export function createBuildDominanceReader(args: {
  corp: Pick<Corporation, "_id" | "countryOwnerId">;
  sectors: readonly CorporateSector[];
  turn: number;
  plants: NppPlantsContext | undefined;
}): (sector: CorporateSector, extraUnits: number) => number {
  const { corp, sectors, turn, plants } = args;
  let owned: CommodityDominanceSector[] | undefined;
  // One mix per sector per decision (see memoSupplyMixOf).
  const supplyMixOf = memoSupplyMixOf(turn);
  return (sector, extraUnits) => {
    const demandOf = plants?.commodityDemandOf;
    if (!plants || !demandOf) return 0;
    owned ??=
      plants.groupDominanceSectorsOf?.(corp._id.toString()) ??
      sectors.map((s) => toDominanceSector(s, turn));
    return commodityDominanceRatio({
      sectors: owned,
      commodities: sectorOutputCommodities(sector, turn),
      demandOf,
      stateDemandOf: plants.commodityStateDemandOf,
      countryDemandOf: plants.commodityCountryDemandOf,
      targetSectorId: sector._id.toString(),
      targetStateId: sector.stateId,
      targetCountryId: sector.countryId,
      extraUnits,
      isNatcorp: !!corp.countryOwnerId,
      turn,
      currentYear: plants.year,
      commandEconomyEnabled: plants.commandEconomyEnabled === true,
      supplyMixOf,
    }).ratio;
  };
}
