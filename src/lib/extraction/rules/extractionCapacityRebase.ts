/**
 * Pure rules for the one-time extraction capacity rebase that converts
 * pre-rebalance stock onto the proportional 100% basis while keeping paid book
 * value intact. Plain data in, plain data out.
 */
import type { ExtractableResource } from "@/lib/constants/commoditiesCore";
import { rescaleBuildQueueForStrategyChange } from "@/lib/corporations/rules/capacityEconomy";
import {
  productiveCapacityUnits,
  snapToPlants,
  wholePlantsIn,
} from "@/lib/corporations/wholePlants/rules";
import type { SectorBuildOrder } from "@/lib/db/types/corporationSector";
import { extractionResourceSupplyScale, extractionSectorSupplyScale } from "./extractionRebalance";

export interface ExtractionCapacityRebaseConfigLike {
  producerExtractionCapacityRebasedTurn?: number | null;
}

export interface ExtractionCapacityRebaseSectorStampLike {
  extractionRebalanceBasisAppliedTurn?: number | null;
}

function finiteNonNegative(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function validTurn(value: number | null | undefined): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * True once the world's extraction capacity has been permanently rebased onto
 * the post-rebalance basis, or this individual sector already carries the stamp.
 */
export function extractionCapacityRebased(
  config?: ExtractionCapacityRebaseConfigLike | null,
  sector?: ExtractionCapacityRebaseSectorStampLike | null
): boolean {
  return (
    validTurn(config?.producerExtractionCapacityRebasedTurn) ||
    validTurn(sector?.extractionRebalanceBasisAppliedTurn)
  );
}

/**
 * True when the turn should execute the one-time extraction capacity rebase:
 * plants tier is active, the 24-turn extraction rebalance ramp is complete
 * (`share >= 1`), and the world has not yet completed the rebase.
 */
export function shouldRebaseExtractionCapacity(input: {
  plantsEnabled: boolean;
  rebalanceShare: number;
  capacityRebasedTurn?: number | null;
}): boolean {
  return (
    input.plantsEnabled === true &&
    Number.isFinite(input.rebalanceShare) &&
    input.rebalanceShare >= 1 &&
    !validTurn(input.capacityRebasedTurn)
  );
}

/**
 * Operating supply-scale multiplier for an extraction sector. Returns 1 once
 * capacity has been permanently rebased (so 100% utilization equals the
 * proportional output and new mines are never throttled); otherwise applies the
 * smooth ramp multiplier during the 24-turn transition.
 */
export function effectiveExtractionSupplyScale(
  supplyRates: Readonly<Partial<Record<string, number>>>,
  rebalanceShare: number,
  capacityRebased: boolean
): number {
  if (capacityRebased) return 1;
  return extractionSectorSupplyScale(supplyRates, rebalanceShare);
}

/**
 * Per-resource revenue-to-output supply scale for deposit utilization and
 * ledger fallback paths. Returns 1 once capacity/nameplate revenue has been
 * rebased so desired output is never double-scaled.
 */
export function effectiveExtractionResourceSupplyScale(
  resource: ExtractableResource,
  rebalanceShare: number,
  capacityRebased: boolean
): number {
  if (capacityRebased) return 1;
  return extractionResourceSupplyScale(resource, rebalanceShare);
}

export interface ExtractionSectorRebaseInput {
  sectorType: string;
  capitalStock?: number | null;
  plantCount?: number | null;
  plantUnitRemainder?: number | null;
  plantWearUnits?: number | null;
  operatingCapacityUnits?: number | null;
  revenue?: number | null;
  otherOpexPerUnitAnchor?: number | null;
  buildQueue?: readonly SectorBuildOrder[] | null;
  extractionRebalanceBasisAppliedTurn?: number | null;
  /** Destination strategy supply rates (the basis owned stock is denominated in). */
  destinationSupply: Readonly<Partial<Record<string, number>>>;
  /** Capacity units per whole plant for this sector (positive integer). */
  plantSize: number;
  /** True when gameConfig.wholePlantsStage is active. */
  wholePlants: boolean;
  /** Turn on which the one-time rebase runs. */
  turn: number;
}

export interface ExtractionSectorRebaseSet {
  capitalStock?: number;
  plantCount?: number;
  plantUnitRemainder?: number;
  plantWearUnits?: number;
  operatingCapacityUnits?: number;
  revenue?: number;
  otherOpexPerUnitAnchor?: number;
  buildQueue?: SectorBuildOrder[];
  extractionRebalanceBasisAppliedTurn: number;
}

function seedLedgerFields(
  capitalStock: number,
  plantSize: number
): { plantCount: number; plantUnitRemainder: number } {
  const stock = finiteNonNegative(capitalStock);
  if (stock <= 0) return { plantCount: 0, plantUnitRemainder: 0 };
  const size = Number.isFinite(plantSize) && plantSize > 0 ? plantSize : 1;
  if (stock < size) return { plantCount: 1, plantUnitRemainder: 0 };
  const plantCount = wholePlantsIn(stock, size);
  const remainder = Math.max(0, stock - plantCount * size);
  return {
    plantCount,
    plantUnitRemainder: remainder <= 1e-9 * size ? 0 : remainder,
  };
}

/**
 * Computes the one-time `$set` update that rebases one pre-rebalance extraction
 * sector onto the permanent proportional basis. Paid book value
 * (`capacityBookAnchor`) and build-order cash (`costPaidAnchor`) are never
 * touched. Returns null when the sector is non-extraction or already stamped.
 */
export function computeExtractionSectorCapacityRebase(
  input: ExtractionSectorRebaseInput
): ExtractionSectorRebaseSet | null {
  if (input.sectorType !== "extraction") return null;
  if (validTurn(input.extractionRebalanceBasisAppliedTurn)) return null;

  const scale = extractionSectorSupplyScale(input.destinationSupply, 1);
  if (!Number.isFinite(scale) || !(scale > 0) || scale >= 1) {
    return { extractionRebalanceBasisAppliedTurn: input.turn };
  }

  const size = Number.isFinite(input.plantSize) && input.plantSize > 0 ? input.plantSize : 1;
  const rawCapitalStock = finiteNonNegative(input.capitalStock);
  const rawRemainder = finiteNonNegative(input.plantUnitRemainder);
  const rawWear = finiteNonNegative(input.plantWearUnits);

  const out: ExtractionSectorRebaseSet = {
    extractionRebalanceBasisAppliedTurn: input.turn,
  };

  let effectiveRatio = scale;
  if (input.wholePlants) {
    if (rawCapitalStock > 0) {
      const rawProductive = productiveCapacityUnits(rawCapitalStock, rawRemainder);
      const scaledTotal = rawProductive * scale;
      const snapped = snapToPlants(scaledTotal, size);
      const nextCapitalStock = snapped.plants * size;
      const nextProductive = productiveCapacityUnits(nextCapitalStock, snapped.creditUnits);
      effectiveRatio = rawProductive > 0 ? nextProductive / rawProductive : scale;
      out.capitalStock = nextCapitalStock;
      out.plantCount = snapped.plants;
      out.plantUnitRemainder = snapped.creditUnits;
      out.plantWearUnits = Math.min(Math.max(0, size - 1e-6), rawWear * effectiveRatio);
    } else if (rawRemainder > 0) {
      out.capitalStock = 0;
      out.plantCount = 0;
      out.plantUnitRemainder = rawRemainder * scale;
      out.plantWearUnits = 0;
    } else if (typeof input.capitalStock === "number") {
      out.capitalStock = 0;
      out.plantCount = 0;
      out.plantUnitRemainder = 0;
      out.plantWearUnits = 0;
    }
  } else if (typeof input.capitalStock === "number" && Number.isFinite(input.capitalStock)) {
    const nextCapitalStock = rawCapitalStock * scale;
    const ledger = seedLedgerFields(nextCapitalStock, size);
    out.capitalStock = nextCapitalStock;
    out.plantCount = ledger.plantCount;
    out.plantUnitRemainder = ledger.plantUnitRemainder;
    if (typeof input.plantWearUnits === "number" && Number.isFinite(input.plantWearUnits)) {
      out.plantWearUnits = Math.min(Math.max(0, size - 1e-6), rawWear * scale);
    }
  }

  if (Array.isArray(input.buildQueue) && input.buildQueue.length > 0) {
    out.buildQueue = rescaleBuildQueueForStrategyChange(input.buildQueue, scale);
  }

  if (
    typeof input.operatingCapacityUnits === "number" &&
    Number.isFinite(input.operatingCapacityUnits) &&
    input.operatingCapacityUnits > 0
  ) {
    out.operatingCapacityUnits = input.operatingCapacityUnits * effectiveRatio;
  }

  if (typeof input.revenue === "number" && Number.isFinite(input.revenue) && input.revenue > 0) {
    out.revenue = input.revenue * effectiveRatio;
  }

  if (
    typeof input.otherOpexPerUnitAnchor === "number" &&
    Number.isFinite(input.otherOpexPerUnitAnchor) &&
    effectiveRatio > 0
  ) {
    out.otherOpexPerUnitAnchor = input.otherOpexPerUnitAnchor / effectiveRatio;
  }

  return out;
}
