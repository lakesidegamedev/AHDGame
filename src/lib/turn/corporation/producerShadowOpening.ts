import type { CommodityType } from "@/lib/constants/commodities";
import type { CorporateSector } from "@/lib/db/types";
import { emptyProducerSectorOpening } from "@/lib/market/producerMarket/openingState";
import { type ShadowPlantCarry } from "@/lib/market/producerMarket/shadowCarryRules";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";

/** Narrow sector view carrying only the fields read by plant preparation. */
function preparationView(
  sector: CorporateSector,
  opening: Pick<
    CorporateSector,
    "capacityBookAnchor" | "buildQueue" | "producerCapacity" | "producerInventory"
  > &
    Partial<Pick<CorporateSector, "producerSettlement">>
): CorporateSector {
  return {
    _id: sector._id,
    corporationId: sector.corporationId,
    countryId: sector.countryId,
    stateId: sector.stateId,
    sectorType: sector.sectorType,
    strategyId: sector.strategyId,
    transitionFromStrategyId: sector.transitionFromStrategyId,
    transitionStartTurn: sector.transitionStartTurn,
    retoolRescaleApplied: sector.retoolRescaleApplied,
    capitalStock: sector.capitalStock,
    capacityBookAnchor: opening.capacityBookAnchor,
    buildQueue: opening.buildQueue,
    mothballed: sector.mothballed,
    activeCapacityPercent: sector.activeCapacityPercent,
    producerCapacity: opening.producerCapacity,
    producerInventory: opening.producerInventory,
    producerQuotes: sector.producerQuotes,
    pricingPosture: sector.pricingPosture,
    pricingMode: sector.pricingMode,
    producerSettlement: opening.producerSettlement ?? sector.producerSettlement,
    labourStaffingFactor: sector.labourStaffingFactor,
    wageLevel: sector.wageLevel,
    unionization: sector.unionization,
    workerExpectationIndex: sector.workerExpectationIndex,
    representingUnionId: sector.representingUnionId,
    strikeStartedAtTurn: sector.strikeStartedAtTurn,
    strikeCooldownUntilTurn: sector.strikeCooldownUntilTurn,
    soeMandate: sector.soeMandate,
    nationalizedAtTurn: sector.nationalizedAtTurn,
    nationalizationTransitionMultiplier: sector.nationalizationTransitionMultiplier,
    productionPolicy: sector.productionPolicy,
    productionPolicyLevel: sector.productionPolicyLevel,
    cutoverTransition: sector.cutoverTransition,
    cutoverStruggling: sector.cutoverStruggling,
  } as CorporateSector;
}

export function shadowOpeningSector(
  sector: CorporateSector,
  worldEpoch: string,
  turn: number,
  carried?: ShadowPlantCarry
): CorporateSector {
  if (!carried && sector.producerCapacity && sector.producerInventory) return sector;
  const opening = emptyProducerSectorOpening(worldEpoch, Math.max(0, turn - 1));
  if (carried)
    return preparationView(sector, {
      capacityBookAnchor: sector.capacityBookAnchor ?? 0,
      buildQueue: Array.isArray(sector.buildQueue) ? sector.buildQueue : [],
      producerCapacity: opening.producerCapacity,
      producerInventory: {
        ...opening.producerInventory,
        inputStock: carried.inputStock,
        outputStock: carried.outputStock,
      },
      producerSettlement: {
        ...carried.receipt,
        turn: turn - 1,
      } as CorporateSector["producerSettlement"],
    });
  const outputStock = Object.entries(sector.inventoryUnits ?? {})
    .filter(([, units]) => typeof units === "number" && Number.isFinite(units) && units > 0)
    .map(([commodity, units]) => ({
      commodity,
      units: units as number,
      book: isStateScopedCommodity(commodity as CommodityType)
        ? `state:${sector.stateId}`
        : "world",
    }));
  return preparationView(sector, {
    capacityBookAnchor: sector.capacityBookAnchor ?? 0,
    buildQueue: Array.isArray(sector.buildQueue) ? sector.buildQueue : [],
    producerCapacity: opening.producerCapacity,
    producerInventory: { ...opening.producerInventory, outputStock },
  });
}
