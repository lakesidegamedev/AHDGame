import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { activeCapacityFraction } from "@/lib/corporations/investment/rules";
import { isWholePlantOrder, productiveCapacityUnits } from "@/lib/corporations/wholePlants/rules";
import { advanceCapitalStock, plantsRampShare } from "@/lib/market/capital";
import type { PlantsCapacityInput } from "../sectorTurn/plantsCapacity";

export const EMPTY_FUNDED_OUTPUT = {
  plantsExtractionHardMin: 1,
  producedUnits: 0,
  soldUnits: 0,
  contractAchievableUnits: 0,
  demandThrottleFactor: 1,
  demandFill: null,
  embargoExportExposure: 0,
  hourlyRevenue: 0,
  capacityBindingEvent: null,
};

/** An established funded plant needs an operating nameplate without advancing its paid basis. */
export function fundedPlantsCapacity(input: PlantsCapacityInput) {
  const { sector, plantsMixPriceYield, landedBuildUnits, currentTurn, recessionCapacityFactor } =
    input;
  const stock = sector.capitalStock;
  if (
    !input.plantsEnabled ||
    !input.skipSettlementOwnedCapacity ||
    input.isFlipTurn ||
    sector.transitionFromStrategyId ||
    stock === undefined ||
    !Number.isFinite(stock) ||
    stock <= 0 ||
    !Number.isFinite(stock + landedBuildUnits) ||
    plantsMixPriceYield === undefined
  )
    return undefined;
  const openingUnits = stock + landedBuildUnits;
  const recession =
    typeof recessionCapacityFactor === "number" &&
    recessionCapacityFactor > 0 &&
    recessionCapacityFactor <= 1
      ? recessionCapacityFactor
      : 1;
  const continuousUnits =
    advanceCapitalStock({ prevStock: openingUnits, currentGrowthRate: 0 }) * recession;
  let plantsOwnedCapacity = continuousUnits;
  let creditUnits: number | undefined;
  if (input.wholePlants) {
    const plantSize = plantSizeForSector(sector);
    const boundary = plantSize * (1 - 1e-9);
    if (
      !isWholePlantOrder(openingUnits, plantSize) ||
      !((sector.plantUnitRemainder ?? 0) < boundary) ||
      !((sector.plantWearUnits ?? 0) + Math.max(0, openingUnits - continuousUnits) < boundary)
    )
      return undefined;
    plantsOwnedCapacity = openingUnits;
    creditUnits = sector.plantUnitRemainder;
  }
  const plantsCapacity = productiveCapacityUnits(plantsOwnedCapacity, creditUnits);
  const plantsMixPrice = plantsMixPriceYield > 0 ? 1 / plantsMixPriceYield : 0;
  const plantsStartTurn = sector.plantsStartTurn ?? currentTurn;
  return {
    mothballed: sector.mothballed === true,
    activeFraction: activeCapacityFraction({
      mothballed: sector.mothballed,
      activeCapacityPercent: input.activeCapacityPercent ?? sector.activeCapacityPercent,
    }),
    plantLedger: null,
    plantWearUnits: null,
    plantsOwnedCapacity,
    capacityBookAnchor: 0,
    plantsMixPrice,
    storedOtherOpexAnchor: null,
    healedOpex: null,
    retoolCapacityRatio: 1,
    priorProductionUnitRatio: 1,
    plantsCapacity,
    plantsNameplateRevenue: plantsMixPrice > 0 ? plantsCapacity * plantsMixPrice : input.newRevenue,
    plantsStartTurn,
    plantsRampLambda: plantsRampShare(plantsStartTurn, currentTurn, input),
  };
}
