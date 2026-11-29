import {
  mergeFundedInventory,
  splitFundedInventory,
} from "@/lib/nationalization/rules/fundedOwnership";
import type {
  ProducerInventoryState,
  ProducerGenerationStamp,
} from "@/lib/db/types/producerEconomy";

/**
 * Plant-state transfer rules for sector ownership changes (P3b).
 *
 * Under the plants tier a sector carries real, paid-for capital state:
 * `capitalStock`, `buildQueue`, `mothballed`, and `plantsStartTurn`.
 * `constructionInProgressAnchor` is derived from `buildQueue` by sectorTurn.
 *
 * Every path that moves a sector between corps is one of three shapes:
 *
 *   - REASSIGN: doc re-pointed at a new `corporationId`; plant state rides
 *     along, nothing here needed.
 *   - MERGE: incoming doc folded into an existing (state, sectorType) sector
 *     and DELETED. Without an explicit fold, every field above is destroyed:
 *     the buyer pays for in-flight construction and receives nothing.
 *     {@link mergeSectorPlantFields} is that fold.
 *   - CARVE: splits one sector (privatization spin-outs);
 *     {@link carveSectorPlantFields} allocates capacity by whole facility
 *     counts, while divisible revenue and worker legs keep the requested
 *     transaction fraction.
 *
 * FX CONTRACT: `costPaidAnchor` is already ₳. Callers re-denominate `revenue`
 * and `currentGrowthCost` when a sector crosses corp currencies, but must not
 * re-denominate paid build orders. Nothing here touches an FX rate.
 */
import { mergedActiveCapacityPercent } from "@/lib/corporations/investment/rules";
import type { CorporateSector, SectorBuildOrder } from "@/lib/db/types/corporation";
import type { CorporationType } from "@/lib/constants/corporations";
import { seedPlantLedger, splitWholePlantCount } from "@/lib/corporations/plantLedger";
import { clampProductionPolicy } from "@/lib/utils/productionPolicy";

/** The plant-state subset of a sector doc. Structural so projections fit. */
export interface SectorPlantFields {
  producerInventory?: ProducerInventoryState;
  producerCapacity?: ProducerGenerationStamp;
  sectorType?: CorporationType | null;
  /** Decides plant size alongside the lane (vehicle recipes build vehicle plants). */
  strategyId?: string | null;
  capitalStock?: number | null;
  operatingCapacityUnits?: number | null;
  operatingCapacityTurn?: number | null;
  plantCount?: number | null;
  plantUnitRemainder?: number | null;
  plantWearUnits?: number | null;
  /**
   * P5 paid basis of `capitalStock`, in ₳. Moves PRO-RATA with the capacity in
   * every transfer: a merge sums it (both plants keep the cash that bought
   * them), a carve slices it by the same fraction as the stock. Never FX
   * converted — same contract as `costPaidAnchor` / CIP above.
   */
  capacityBookAnchor?: number | null;
  buildQueue?: SectorBuildOrder[] | null;
  mothballed?: boolean | null;
  activeCapacityPercent?: number | null;
  plantsStartTurn?: number | null;
  /**
   * D13 capital-mode restore point. Carried by every transfer for the same
   * reason the plant state is: a merge that dropped it destroyed the absorbed
   * half's restore point, and a carve that omitted it handed the new corp a row
   * the rollback script can only file under "needs a human decision".
   */
  legacyRevenueShadow?: number | null;
  /**
   * Stockpiled output, units per commodity. A pile is physical goods the buyer
   * paid for with the sector, so a merge sums it per commodity and a carve
   * slices it with the capacity.
   */
  inventoryUnits?: Partial<Record<string, number>> | null;
  /** ₳ value of that pile; summed and sliced in lockstep with the units. */
  inventoryValueAnchor?: number | null;
}

/** The `$set` fragment a merge/carve produces. Keys match the sector doc. */
export interface SectorPlantFieldsUpdate {
  producerInventory?: ProducerInventoryState;
  producerCapacity?: ProducerGenerationStamp;
  capitalStock: number;
  operatingCapacityUnits?: number;
  operatingCapacityTurn?: number | null;
  plantCount: number;
  plantUnitRemainder: number;
  plantWearUnits?: number;
  capacityBookAnchor: number;
  buildQueue: SectorBuildOrder[];
  mothballed: boolean;
  activeCapacityPercent?: number;
  plantsStartTurn: number | null;
  legacyRevenueShadow: number | null;
  /** Present only when either side carried a pile. */
  inventoryUnits?: Partial<Record<string, number>>;
  inventoryValueAnchor?: number;
}

const num = (v: number | null | undefined): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;

const queue = (s: SectorPlantFields): SectorBuildOrder[] =>
  Array.isArray(s.buildQueue) ? s.buildQueue : [];

const count = (s: SectorPlantFields): number => {
  if (s.sectorType)
    return seedPlantLedger({ ...s, sectorType: s.sectorType }, s.capitalStock).plantCount;
  if (Number.isInteger(s.plantCount) && (s.plantCount ?? 0) >= 0) {
    return s.plantCount as number;
  }
  return 0;
};

const remainder = (s: SectorPlantFields): number => {
  if (s.sectorType)
    return seedPlantLedger({ ...s, sectorType: s.sectorType }, s.capitalStock).plantUnitRemainder;
  return typeof s.plantUnitRemainder === "number" &&
    Number.isFinite(s.plantUnitRemainder) &&
    s.plantUnitRemainder > 0
    ? s.plantUnitRemainder
    : 0;
};

const hasInventory = (s: SectorPlantFields): boolean =>
  num(s.inventoryValueAnchor) > 0 ||
  Object.values(s.inventoryUnits ?? {}).some((units) => num(units ?? 0) > 0);

/** Inventory `$set` fragment scaled by `factor`; empty when the sector holds no pile. */
function inventoryFragment(
  sources: readonly SectorPlantFields[],
  factor = 1
): Pick<SectorPlantFieldsUpdate, "inventoryUnits" | "inventoryValueAnchor"> {
  const held = sources.filter(hasInventory);
  if (held.length === 0) return {};
  const inventoryUnits: Partial<Record<string, number>> = {};
  for (const source of held) {
    for (const [commodity, units] of Object.entries(source.inventoryUnits ?? {})) {
      const amount = num(units ?? 0) * factor;
      if (amount > 0) inventoryUnits[commodity] = (inventoryUnits[commodity] ?? 0) + amount;
    }
  }
  return {
    inventoryUnits,
    inventoryValueAnchor: held.reduce((sum, s) => sum + num(s.inventoryValueAnchor) * factor, 0),
  };
}

/** A restore point, or `null` if this row has none / a corrupt one. */
const shadow = (s: SectorPlantFields): number | null =>
  typeof s.legacyRevenueShadow === "number" &&
  Number.isFinite(s.legacyRevenueShadow) &&
  s.legacyRevenueShadow >= 0
    ? s.legacyRevenueShadow
    : null;

/**
 * Fold `incoming`'s plant state into `survivor`, for the merge path of a sector
 * transfer (the incoming doc is deleted immediately afterwards).
 *
 * Field by field:
 * - `capitalStock`  — summed. Two plants in the same market are two plants.
 * - `buildQueue`    — concatenated, re-sorted oldest-landing-first so the turn
 *                     processor's "land everything due" scan keeps its order
 *                     invariant. `costPaidAnchor` copied VERBATIM (see the FX
 *                     contract above); the cancellation refund and queue-
 *                     derived CIP keep quoting the ₳ actually charged.
 * - `mothballed`    — AND, not OR. A running plant that absorbs a mothballed
 *                     one is still running; the merged doc must not silently
 *                     idle capacity the buyer just paid for. The reverse
 *                     (mothballed survivor absorbing a running sector) wakes
 *                     the survivor up, which is the safe direction: it produces
 *                     and is visible, rather than quietly earning nothing.
 * - `plantsStartTurn` — the EARLIER of the two. This anchors the launch-safety
 *                     governor's fade-in; taking the later turn would restart
 *                     the ramp on the survivor and re-clamp revenue a corp had
 *                     already ramped past. Null only when neither side has been
 *                     stamped (i.e. neither has run a plants turn yet).
 *
 * Returns a complete `$set` fragment — callers spread it into their existing
 * merge update. Safe to call outside plants: with no plant fields on either
 * side it yields zeros/empties that are identical to what the pre-plants
 * documents already imply.
 */
export function mergeSectorPlantFields(
  survivor: SectorPlantFields,
  incoming: SectorPlantFields
): SectorPlantFieldsUpdate {
  const activePercent = mergedActiveCapacityPercent([survivor, incoming]);
  const mergedQueue = [...queue(survivor), ...queue(incoming)].sort(
    (a, b) => a.onlineTurn - b.onlineTurn
  );
  const starts = [survivor.plantsStartTurn, incoming.plantsStartTurn].filter(
    (t): t is number => typeof t === "number" && Number.isFinite(t)
  );
  const shadows = [shadow(survivor), shadow(incoming)].filter((v): v is number => v !== null);
  const sectorType = survivor.sectorType ?? incoming.sectorType ?? null;
  const capitalStock = num(survivor.capitalStock) + num(incoming.capitalStock);
  const mergedLedger = sectorType
    ? seedPlantLedger(
        {
          sectorType,
          strategyId: survivor.strategyId ?? incoming.strategyId,
        },
        capitalStock
      )
    : null;
  return {
    capitalStock,
    ...(survivor.plantWearUnits != null || incoming.plantWearUnits != null
      ? { plantWearUnits: num(survivor.plantWearUnits) + num(incoming.plantWearUnits) }
      : {}),
    ...(survivor.operatingCapacityUnits != null || incoming.operatingCapacityUnits != null
      ? {
          operatingCapacityUnits:
            num(survivor.operatingCapacityUnits ?? survivor.capitalStock) +
            num(incoming.operatingCapacityUnits ?? incoming.capitalStock),
          operatingCapacityTurn:
            survivor.operatingCapacityTurn ?? incoming.operatingCapacityTurn ?? null,
        }
      : {}),
    plantCount: mergedLedger?.plantCount ?? count(survivor) + count(incoming),
    plantUnitRemainder:
      mergedLedger?.plantUnitRemainder ?? remainder(survivor) + remainder(incoming),
    // Summed like the capacity it prices. Note a side with NO recorded basis
    // contributes 0 rather than its list value: the survivor of such a merge is
    // under-booked, never over-booked, which is the only safe direction for a
    // number that exits credit cash against.
    capacityBookAnchor: num(survivor.capacityBookAnchor) + num(incoming.capacityBookAnchor),
    buildQueue: mergedQueue,
    mothballed: survivor.mothballed === true && incoming.mothballed === true,
    ...(activePercent == null ? {} : { activeCapacityPercent: activePercent }),
    plantsStartTurn: starts.length > 0 ? Math.min(...starts) : null,
    // Summed, on the same reasoning as `capitalStock`: the merged row is both
    // sectors, so the nameplate a rollback should restore it to is both
    // nameplates. Null only when neither side had a restore point — one side
    // having one is better than neither, even though the sum is then short by
    // whatever the shadow-less half was worth.
    legacyRevenueShadow: shadows.length > 0 ? shadows.reduce((a, b) => a + b, 0) : null,
    // The incoming doc is deleted next, so its pile is summed per commodity
    // into the survivor or it disappears with the row.
    ...inventoryFragment([survivor, incoming]),
    ...(mergeFundedInventory(survivor.producerInventory, incoming.producerInventory)
      ? {
          producerInventory: mergeFundedInventory(
            survivor.producerInventory,
            incoming.producerInventory
          ),
          producerCapacity: survivor.producerCapacity ?? incoming.producerCapacity,
        }
      : {}),
  };
}

/**
 * The IDENTITY fold: the plant-state `$set` that leaves `sector` exactly as it
 * is. For failure-path rollbacks, which need to undo a merge by rewriting the
 * survivor's own snapshot.
 *
 * `mergeSectorPlantFields(survivor, {})` looks like it does this and does not:
 * `mothballed` is an AND, so an empty `incoming` gives `undefined === true` ⇒
 * false, and a MOTHBALLED survivor came back from a failed purchase running and
 * producing. Every other field round-tripped. Rollbacks must call this instead.
 */
export function identitySectorPlantFields(sector: SectorPlantFields): SectorPlantFieldsUpdate {
  const ledger = sector.sectorType
    ? seedPlantLedger({ ...sector, sectorType: sector.sectorType }, sector.capitalStock)
    : null;
  return {
    capitalStock: num(sector.capitalStock),
    ...(sector.plantWearUnits == null ? {} : { plantWearUnits: num(sector.plantWearUnits) }),
    operatingCapacityUnits: num(sector.operatingCapacityUnits ?? sector.capitalStock),
    operatingCapacityTurn: sector.operatingCapacityTurn ?? null,
    plantCount: ledger?.plantCount ?? count(sector),
    plantUnitRemainder: ledger?.plantUnitRemainder ?? remainder(sector),
    capacityBookAnchor: num(sector.capacityBookAnchor),
    buildQueue: queue(sector),
    mothballed: sector.mothballed === true,
    // Explicit default restores a legacy survivor after a failed partial merge.
    activeCapacityPercent: sector.activeCapacityPercent ?? 100,
    plantsStartTurn: typeof sector.plantsStartTurn === "number" ? sector.plantsStartTurn : null,
    legacyRevenueShadow: shadow(sector),
    ...inventoryFragment([sector]),
    ...(sector.producerInventory
      ? { producerInventory: sector.producerInventory, producerCapacity: sector.producerCapacity }
      : {}),
  };
}

/**
 * Slice `fraction` of a sector's plant state off for a carve (privatization
 * spin-out), leaving `1 - fraction` behind.
 *
 * Capacity and paid basis follow the fraction of canonical whole facilities
 * assigned to this leg. Build orders are divisible and follow the requested
 * transaction fraction in BOTH legs, `unitsOrdered` and `costPaidAnchor`, so
 * each half's CIP derives from its own queue and the two halves conserve paid
 * cost.
 *
 * `plantsStartTurn` and `mothballed` are COPIED, not split: they describe
 * plant history and operating state, so both halves inherit them.
 */
export function carveSectorPlantFields(
  sector: SectorPlantFields,
  fraction: number,
  plantCountOverride?: number
): SectorPlantFieldsUpdate {
  if (sector.sectorType && plantCountOverride == null) {
    throw new Error("A plant carve requires its conserved whole-facility count split");
  }
  const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const sourceShadow = shadow(sector);
  const carvedPlantCount =
    plantCountOverride == null
      ? splitWholePlantCount(count(sector), f).carved
      : Math.max(0, Math.min(count(sector), Math.floor(plantCountOverride)));
  const openingPlantCount = count(sector);
  const stockFraction = sector.sectorType
    ? openingPlantCount > 0
      ? carvedPlantCount / openingPlantCount
      : 0
    : f;
  const capitalStock = num(sector.capitalStock) * stockFraction;
  const ledger = sector.sectorType
    ? seedPlantLedger({ ...sector, sectorType: sector.sectorType }, capitalStock)
    : null;
  return {
    capitalStock,
    ...(sector.plantWearUnits == null
      ? {}
      : { plantWearUnits: num(sector.plantWearUnits) * stockFraction }),
    ...(sector.operatingCapacityUnits != null
      ? {
          operatingCapacityUnits: num(sector.operatingCapacityUnits) * stockFraction,
          operatingCapacityTurn: sector.operatingCapacityTurn ?? null,
        }
      : {}),
    plantCount: ledger?.plantCount ?? carvedPlantCount,
    plantUnitRemainder: ledger?.plantUnitRemainder ?? remainder(sector) * stockFraction,
    // Same fraction as the stock, so the per-unit basis is identical on both
    // halves and the two still sum to the original: a carve cannot mint basis.
    capacityBookAnchor: num(sector.capacityBookAnchor) * stockFraction,
    buildQueue: queue(sector).map((o) => ({
      ...o,
      unitsOrdered: o.unitsOrdered * f,
      costPaidAnchor: o.costPaidAnchor * f,
    })),
    mothballed: sector.mothballed === true,
    ...(sector.activeCapacityPercent == null
      ? {}
      : { activeCapacityPercent: sector.activeCapacityPercent }),
    plantsStartTurn: typeof sector.plantsStartTurn === "number" ? sector.plantsStartTurn : null,
    // Split like revenue: the restore point is a nameplate, and the two halves
    // must still sum to the original one.
    legacyRevenueShadow: sourceShadow === null ? null : sourceShadow * f,
    // The pile follows the capacity, so the two halves still sum to the original.
    ...inventoryFragment([sector], openingPlantCount > 0 ? stockFraction : f),
    ...(sector.producerInventory
      ? {
          producerInventory: splitFundedInventory(
            sector.producerInventory,
            openingPlantCount > 0 ? stockFraction : f
          ).moved,
          producerCapacity: sector.producerCapacity,
        }
      : {}),
  };
}

/** Narrowing helper: does this doc carry any plant state worth moving? */
export function hasPlantState(sector: SectorPlantFields): boolean {
  return (
    num(sector.capitalStock) > 0 ||
    count(sector) > 0 ||
    queue(sector).length > 0 ||
    sector.mothballed === true ||
    sector.activeCapacityPercent != null ||
    typeof sector.plantsStartTurn === "number"
  );
}

/** Convenience: read the plant subset off a full sector doc. */
export function readSectorPlantFields(sector: Partial<CorporateSector>): SectorPlantFields {
  return {
    producerInventory: sector.producerInventory,
    producerCapacity: sector.producerCapacity,
    sectorType: sector.sectorType,
    strategyId: sector.strategyId,
    capitalStock: sector.capitalStock,
    operatingCapacityUnits: sector.operatingCapacityUnits,
    operatingCapacityTurn: sector.operatingCapacityTurn,
    plantCount: sector.plantCount,
    plantUnitRemainder: sector.plantUnitRemainder,
    plantWearUnits: sector.plantWearUnits,
    capacityBookAnchor: sector.capacityBookAnchor,
    buildQueue: sector.buildQueue,
    mothballed: sector.mothballed,
    activeCapacityPercent: sector.activeCapacityPercent,
    plantsStartTurn: sector.plantsStartTurn,
    legacyRevenueShadow: sector.legacyRevenueShadow,
    inventoryUnits: sector.inventoryUnits,
    inventoryValueAnchor: sector.inventoryValueAnchor,
  };
}

/** The operating figures a merge sums or revenue-weights, apart from plant state. */
export interface SectorOperatingFields {
  revenue: number;
  workers: number;
  profitMargin: number;
  currentGrowthCost?: number | null;
  productionPolicyLevel?: number | null;
  negativeProductionSustainedTurns?: number | null;
}

/**
 * Operating `$set` fragment for folding `incoming` into `survivor`: revenue,
 * workers and growth cost add up, and margin, production policy and sustained
 * negative-production turns are revenue-weighted. Revenue is in the sector's
 * host currency on both sides, so nothing is converted.
 */
export function mergeSectorOperatingFields(
  survivor: SectorOperatingFields,
  incoming: SectorOperatingFields
): {
  revenue: number;
  workers: number;
  profitMargin: number;
  currentGrowthCost: number;
  productionPolicyLevel: number;
  negativeProductionSustainedTurns: number;
} {
  const incomingRevenue = Math.round(incoming.revenue ?? 0);
  const revenue = survivor.revenue + incomingRevenue;
  const weigh = (a: number | null | undefined, b: number | null | undefined) =>
    revenue > 0 ? ((a ?? 0) * survivor.revenue + (b ?? 0) * incomingRevenue) / revenue : (a ?? 0);
  return {
    revenue,
    workers: survivor.workers + incoming.workers,
    profitMargin:
      revenue > 0 ? weigh(survivor.profitMargin, incoming.profitMargin) : survivor.profitMargin,
    currentGrowthCost:
      (survivor.currentGrowthCost ?? 0) + Math.round(incoming.currentGrowthCost ?? 0),
    productionPolicyLevel: clampProductionPolicy(
      Math.round(weigh(survivor.productionPolicyLevel, incoming.productionPolicyLevel))
    ),
    negativeProductionSustainedTurns: Math.round(
      weigh(survivor.negativeProductionSustainedTurns, incoming.negativeProductionSustainedTurns)
    ),
  };
}
