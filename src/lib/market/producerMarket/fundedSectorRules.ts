/**
 * Funded producer turn: how one settled receipt replaces the legacy sector
 * result.
 *
 * The funded settlement has already moved cash and written each plant's
 * physical state. On a funded turn:
 * - revenue, margin and costs come from the receipt;
 * - settlement-owned fields and legacy inventory are never written;
 * - build-queue and capacity side ops are dropped;
 * - the cash credit excludes producer profit the settlement already paid.
 *
 * Also publishes `fundedDemandThrottle`: a funded turn never prices that
 * market, so AI saturation would otherwise read a stale value.
 *
 * Pure: plain data in, plain data out.
 */

import { activeCapacityConstraintFactor } from "@/lib/corporations/investment/rules";
import { CAPACITY_BINDING_THRESHOLD } from "@/lib/extraction/capacityHaircut";
import type { ExtractableResource } from "@/lib/constants/commodities";
import { getOutputMultiplier } from "@/lib/utils/productionPolicy";
import { demandThrottleFactor } from "@/lib/turn/corporation/rules/demandThrottle";
import { restartProductionFactor } from "@/lib/turn/corporation/rules/restartRun";
import { computeSectorOutputUnits } from "@/lib/turn/corporation/sectorOutputUnits";

import type { CorporateSector } from "@/lib/db/types/corporationSector";
import type { SiteCostParts } from "@/lib/corporations/rules/costBreakdown";
import {
  computeRevenueEffects,
  subsidyReceived,
  type RevenueEffectLegs,
  type RevenueEffectLine,
} from "@/lib/corporations/rules/revenueEffects";

/** Sector fields only the funded settlement writes. */
export const SETTLEMENT_OWNED_SECTOR_FIELDS: readonly string[] = [
  "capitalStock",
  "capacityBookAnchor",
  "buildQueue",
  "plantCount",
  "plantUnitRemainder",
  "plantWearUnits",
  "constructionInProgressAnchor",
  "buildDeliverySettledTurn",
  "producerCapacity",
  "producerInventory",
  "producerSettlement",
  "producerQuotes",
  // Legacy finished-goods inventory; the funded world keeps stock in producerInventory.
  "inventoryUnits",
  // Written from the funded receipt: the legacy throttle reads a market the
  // funded turn never priced, and would overwrite the funded reading.
  "demandThrottleFactor",
  // Also written from the funded receipt. The legacy gauge reads commodity
  // balances that never see funded fills, own-site deliveries included, and
  // sat at its 0.85 governor floor for most of the world.
  "throughputFactor",
  "throughputBindingInput",
];

export interface FundedReceipt {
  /** Settled source turn, carried with the accounts rather than inferred by readers. */
  turn?: number;
  internalSupplyIncome?: number;
  internalSupplyCharge?: number;
  /** Anchor per turn, valuation only: own-site deliveries credited / charged at lane prices. */
  valuationCredit?: number;
  valuationCharge?: number;
  /** Anchor per turn. */
  revenue: number;
  /** Anchor per turn: revenue minus inputs consumed, wages and site bills. */
  profit: number;
  producedUnits: number;
  soldUnits: number;
  /** Anchor per turn: inputs in output that went to stock unsold (inventory at cost). */
  unsoldProductionCost?: number;
  /** Anchor per turn: transition floor support this sector received. */
  transitionSupport?: number;
  /** Anchor per turn: inputs consumed, wages and the site running bill, for the cost record. */
  inputsConsumed?: number;
  labour?: number;
  siteOperating?: number;
  /** Anchor per turn, stores only: wholesale value of the goods the store resold. Not revenue. */
  storeGoodsResold?: number;
  /** Anchor per turn: intra-group rebate returned by this seller sector to group buyers. */
  groupSupplyRebatePaid?: number;
  /** Anchor per turn: intra-group rebate refunded to this buyer sector from group sellers. */
  groupSupplyRebateReceived?: number;
  /** Per-commodity group-priority inputs delivered to this sector, per turn. */
  groupSupplyInputs?: readonly {
    commodity: string;
    units: number;
    grossAnchor: number;
    rebateAnchor: number;
  }[];
  /** Cross-state delivery charge on domestic service sales, anchor per turn. */
  crossStateDeliveryCost?: number;
}

export interface LegacySectorResultLike {
  hourlyRevenue: number;
  /** Stores only, anchor per turn: goods resold, reported beside revenue, never inside it. */
  storeGoodsResold?: number;
  effectiveMargin: number;
  costs: number;
  hourlyGrowthCost: number;
  /** Legacy pass compliance cost, on the legacy pass's revenue. Not charged on a funded turn. */
  regulatoryBurden?: number;
  /** Points of revenue for size costs the margin stack carried (overhead, SOE sprawl, running dominance). */
  fundedSizeCostPp?: number;
  /** Compliance rate (share of revenue) charged on the funded revenue. */
  fundedRegulatoryBurdenRate?: number;
  /** Growth cost at full realization; the funded turn realizes it against funded revenue. */
  nameplateHourlyGrowthCost?: number;
  nameplateHourlyRevenue?: number;
  growthInvestmentAnchor?: number;
  /** Dominance margin penalty (pp, negative) the funded turn applied. */
  fundedDominancePenaltyPp?: number;
  /** Compliance cost inside `costs` on a funded turn (set by `fundedSectorResult`). */
  fundedComplianceCost?: number;
  /** The legs of `costs` the company's cost record names, per turn. */
  costParts?: SiteCostParts;
  /** State dominance: percent added to the site's operating costs. Absent = none. */
  fundedDominanceCostPct?: number;
  /**
   * Fit, policy, event and monopoly legs, in points of sold revenue, that a
   * funded turn turns into revenue effects. Absent = revenue effects off.
   */
  fundedRevenueLegs?: RevenueEffectLegs;
  /** Subsidy legs in points of sold revenue, paid by the government on its own line. */
  fundedSubsidyPp?: number;
  /** Share of the monopoly charge paid to this site as a smaller rival, anchor per turn. */
  fundedRivalPayout?: number;
  /** Revenue the plant sold, before effects (set by `fundedSectorResult`). */
  fundedSalesRevenue?: number;
  /** Revenue effects that applied this turn, anchor per turn (set by `fundedSectorResult`). */
  fundedRevenueEffects?: RevenueEffectLine[];
  /** Subsidy the government pays the company this turn, anchor per turn, not sales revenue. */
  fundedSubsidyReceived?: number;
  /** Per-turn freight cost (inbound distance freight + cross-state service delivery), anchor per turn. */
  fundedFreightCharge?: number;
}

/**
 * Revenue and margin from the receipt. Costs are the receipt's operating costs
 * plus the growth spend, the regulatory compliance cost and the size costs
 * (overhead, state sprawl, running dominance) as points of revenue; the funded
 * market charges none of these itself.
 *
 * Every leg is measured on the revenue the plant sold. The legacy pass priced
 * compliance and growth on its own revenue, which on a funded turn is a
 * different, often much larger, number.
 */
export function fundedSectorResult<T extends LegacySectorResultLike>(
  legacy: T,
  r: FundedReceipt
): T &
  Pick<
    LegacySectorResultLike,
    "fundedSalesRevenue" | "fundedRevenueEffects" | "fundedSubsidyReceived"
  > & { costParts: SiteCostParts } {
  // Management allocations stay out of economic revenue, tax and valuation bases.
  const grossSalesRevenue = Math.max(0, finite(r.revenue));
  const groupRebatePaid = Math.min(
    grossSalesRevenue,
    Math.max(0, finite(r.groupSupplyRebatePaid ?? 0))
  );
  const groupRebateReceived = Math.max(0, finite(r.groupSupplyRebateReceived ?? 0));
  const revenue = grossSalesRevenue - groupRebatePaid;
  const rawProducerCosts = Math.max(0, grossSalesRevenue - finite(r.profit));
  const producerCosts = rawProducerCosts - groupRebateReceived;
  const growthCost = fundedGrowthCost(legacy, revenue);
  const compliance = revenue * Math.max(0, finite(legacy.fundedRegulatoryBurdenRate ?? 0));
  // State dominance raises the site's operating bill by a share of it.
  const dominanceCost =
    (Math.max(0, producerCosts) * Math.max(0, finite(legacy.fundedDominanceCostPct ?? 0))) / 100;
  const managementOverhead = (revenue * Math.max(0, finite(legacy.fundedSizeCostPp ?? 0))) / 100;
  const freightCost = Math.max(
    0,
    finite(legacy.fundedFreightCharge ?? r.crossStateDeliveryCost ?? 0)
  );
  const costs =
    producerCosts + dominanceCost + growthCost + compliance + managementOverhead + freightCost;
  const effects = legacy.fundedRevenueLegs
    ? computeRevenueEffects({ soldRevenue: revenue, legs: legacy.fundedRevenueLegs })
    : null;
  const effectsTotal = effects?.totalAmount ?? 0;
  const totalRevenue = revenue + effectsTotal;
  const subsidy = effects ? subsidyReceived(revenue, legacy.fundedSubsidyPp ?? 0) : 0;
  return {
    ...legacy,
    costParts: {
      wages: Math.max(0, finite(r.labour ?? 0)),
      inputs: Math.max(0, finite(r.inputsConsumed ?? 0)),
      maintenance: Math.max(0, finite(r.siteOperating ?? 0)),
      managementOverhead,
      dominanceCost,
      freight: freightCost,
      ...(groupRebateReceived > 0 ? { groupSupplyRebate: -groupRebateReceived } : {}),
    },
    hourlyRevenue: totalRevenue,
    ...(r.storeGoodsResold != null && r.storeGoodsResold > 0
      ? { storeGoodsResold: r.storeGoodsResold }
      : {}),
    hourlyGrowthCost: growthCost,
    ...(legacy.growthInvestmentAnchor !== undefined
      ? { growthInvestmentAnchor: legacy.growthInvestmentAnchor > 0 ? growthCost : 0 }
      : {}),
    regulatoryBurden: compliance,
    fundedComplianceCost: compliance,
    costs,
    effectiveMargin: totalRevenue > 0 ? ((totalRevenue - costs) / totalRevenue) * 100 : 0,
    ...(effects
      ? {
          fundedSalesRevenue: revenue,
          fundedRevenueEffects: effects.lines,
          fundedSubsidyReceived: subsidy,
        }
      : {}),
  };
}

/** Growth cost realized against the funded revenue instead of the legacy pass's. */
function fundedGrowthCost(legacy: LegacySectorResultLike, revenue: number): number {
  const legacyCost = Math.max(0, finite(legacy.hourlyGrowthCost));
  const full = legacy.nameplateHourlyGrowthCost;
  if (full === undefined) return legacyCost;
  const nameplate = finite(legacy.nameplateHourlyRevenue ?? 0);
  const realization = nameplate > 0 ? Math.max(0, Math.min(1, revenue / nameplate)) : 1;
  return Math.max(0, finite(full)) * realization;
}

/** Legacy crew and retirement still read the run even when the receipt owns sales. */
export function fundedPlantRunWithoutContracts(input: {
  nameplateUnits: number;
  activeFraction: number;
  extraction?: {
    utilization: number;
    bindingResource: ExtractableResource | null;
    priorUtilization?: number | null;
    plantsRampLambda: number;
    noBuyerPhaseOut: number;
    sectorId: string;
    corporationId: string;
    stateId: string;
  };
  disasterOutputFactor: number;
  policyLevel: number;
  policyHeadroomFactor: number;
  nationalizationTransition: number;
  throughputFactor: number;
  techOutputMultiplier: number;
  labourOutputFactor: number;
  restartRunShare: number;
  lossRunShare: number;
  priorSoldUnits?: number | null;
  priorProducedUnits?: number | null;
}) {
  const { nameplateUnits, priorSoldUnits, priorProducedUnits, extraction } = input;
  const plantsExtractionHardMin = extraction
    ? 1 -
      Math.max(extraction.plantsRampLambda, Math.max(0, Math.min(1, extraction.noBuyerPhaseOut))) *
        (1 - Math.max(0, Math.min(1, extraction.utilization)))
    : 1;
  const plannedFactor =
    input.disasterOutputFactor *
    (getOutputMultiplier(input.policyLevel) * input.policyHeadroomFactor) *
    input.nationalizationTransition *
    activeCapacityConstraintFactor(plantsExtractionHardMin, input.activeFraction) *
    input.throughputFactor *
    input.techOutputMultiplier *
    input.labourOutputFactor;
  const productionFactor =
    plannedFactor *
    restartProductionFactor({
      restartRunShare: input.restartRunShare,
      guaranteedUnits: undefined,
      plannedUnits: nameplateUnits * plannedFactor,
    });
  const throttle = demandThrottleFactor(
    nameplateUnits * productionFactor,
    priorSoldUnits,
    priorProducedUnits,
    undefined,
    0,
    input.lossRunShare
  );
  const { producedUnits, soldUnits } = computeSectorOutputUnits({
    nameplateUnits,
    productionFactor: productionFactor * throttle,
    soldFraction: null,
  });
  return {
    producedUnits,
    soldUnits,
    plantsExtractionHardMin,
    contractAchievableUnits: 0,
    embargoExportExposure: 0,
    hourlyRevenue: 0,
    capacityBindingEvent:
      extraction?.bindingResource != null &&
      extraction.utilization < CAPACITY_BINDING_THRESHOLD &&
      (extraction.priorUtilization == null ||
        extraction.priorUtilization >= CAPACITY_BINDING_THRESHOLD)
        ? {
            sectorId: extraction.sectorId,
            corporationId: extraction.corporationId,
            stateId: extraction.stateId,
            bindingResource: extraction.bindingResource,
            utilization: extraction.utilization,
          }
        : null,
    demandThrottleFactor: throttle,
    demandFill:
      typeof priorSoldUnits === "number" &&
      Number.isFinite(priorSoldUnits) &&
      typeof priorProducedUnits === "number" &&
      Number.isFinite(priorProducedUnits) &&
      priorProducedUnits > 0
        ? Math.max(0, Math.min(1, priorSoldUnits / priorProducedUnits))
        : null,
  };
}

type Op = { updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> } };

/** Stamp a sector's existing update after its funded valuation is known. */
export function stampFundedSectorUpdate(
  set: Record<string, unknown>,
  receipt: FundedReceipt,
  result: LegacySectorResultLike,
  daily: ((anchorPerTurn: number) => number) | number,
  turnsPerDay: number,
  valuationProfitHistory?: readonly { turn: number; profit: number }[],
  settlementFieldsOmitted = false
): void {
  if (!settlementFieldsOmitted)
    for (const field of SETTLEMENT_OWNED_SECTOR_FIELDS) delete set[field];
  set.realizedRevenue = fundedDailyValue(result.hourlyRevenue, daily, turnsPerDay);
  if (valuationProfitHistory) set.valuationProfitHistory = valuationProfitHistory;
  set.producedUnits = Math.round(receipt.producedUnits * turnsPerDay * 100) / 100;
  set.soldUnits = Math.round(receipt.soldUnits * turnsPerDay * 100) / 100;
  set.effectiveProfitMargin = Math.round(result.effectiveMargin * 100) / 100;
  if (result.fundedDominancePenaltyPp !== undefined)
    set.dominanceMarginPenaltyPp = Math.round(result.fundedDominancePenaltyPp * 100) / 100;
  set.plantsPnl = fundedPlantsPnl(receipt, result, daily, turnsPerDay);
}

function fundedDailyValue(
  amount: number,
  daily: ((anchorPerTurn: number) => number) | number,
  turnsPerDay: number
): number {
  return typeof daily === "number" ? amount * turnsPerDay * daily : daily(amount);
}

function fundedPlantsPnl(
  receipt: FundedReceipt,
  result: LegacySectorResultLike,
  daily: ((anchorPerTurn: number) => number) | number,
  turnsPerDay: number
) {
  const pnl: Partial<NonNullable<CorporateSector["plantsPnl"]>> = {};
  if (receipt.turn != null) pnl.turn = receipt.turn;
  if (result.fundedRevenueEffects) {
    pnl.salesRevenue = fundedDailyValue(result.fundedSalesRevenue ?? 0, daily, turnsPerDay);
    pnl.revenueEffects = result.fundedRevenueEffects.map((line) => ({
      key: line.key,
      label: line.label,
      amount: fundedDailyValue(line.amount, daily, turnsPerDay),
    }));
    pnl.subsidyReceived = fundedDailyValue(result.fundedSubsidyReceived ?? 0, daily, turnsPerDay);
  }
  if ((result.fundedRivalPayout ?? 0) > 0)
    pnl.rivalPayout = fundedDailyValue(result.fundedRivalPayout!, daily, turnsPerDay);
  pnl.revenue = fundedDailyValue(result.hourlyRevenue, daily, turnsPerDay);
  pnl.profit = fundedDailyValue(result.hourlyRevenue - result.costs, daily, turnsPerDay);
  pnl.totalCost = fundedDailyValue(result.costs, daily, turnsPerDay);
  pnl.compliance = fundedDailyValue(result.fundedComplianceCost ?? 0, daily, turnsPerDay);
  pnl.source = "funded";
  pnl.stockAddedAtCost = fundedDailyValue(receipt.unsoldProductionCost ?? 0, daily, turnsPerDay);
  pnl.transitionSupport = fundedDailyValue(receipt.transitionSupport ?? 0, daily, turnsPerDay);
  pnl.managementOverhead = fundedDailyValue(
    result.costParts?.managementOverhead ?? 0,
    daily,
    turnsPerDay
  );
  pnl.dominanceCost = fundedDailyValue(result.costParts?.dominanceCost ?? 0, daily, turnsPerDay);
  pnl.growthCost = fundedDailyValue(result.hourlyGrowthCost, daily, turnsPerDay);
  if ((receipt.internalSupplyIncome ?? 0) > 0) {
    pnl.internalSupplyIncome = fundedDailyValue(receipt.internalSupplyIncome!, daily, turnsPerDay);
  }
  if ((receipt.internalSupplyCharge ?? 0) > 0) {
    pnl.internalSupplyCharge = fundedDailyValue(receipt.internalSupplyCharge!, daily, turnsPerDay);
  }
  if ((receipt.groupSupplyRebatePaid ?? 0) > 0) {
    pnl.groupSupplyRebatePaid = fundedDailyValue(
      Math.min(Math.max(0, finite(receipt.revenue)), finite(receipt.groupSupplyRebatePaid!)),
      daily,
      turnsPerDay
    );
  }
  if ((receipt.groupSupplyRebateReceived ?? 0) > 0) {
    pnl.groupSupplyRebateReceived = fundedDailyValue(
      finite(receipt.groupSupplyRebateReceived!),
      daily,
      turnsPerDay
    );
  }
  if (receipt.groupSupplyInputs && receipt.groupSupplyInputs.length > 0) {
    pnl.groupSupplyInputs = receipt.groupSupplyInputs.map((row) => ({
      commodity: row.commodity,
      unitsPerDay: Math.round(Math.max(0, finite(row.units)) * turnsPerDay * 100) / 100,
      grossAnchorPerDay: Math.max(0, finite(row.grossAnchor)) * turnsPerDay,
      rebateAnchorPerDay: Math.max(0, finite(row.rebateAnchor)) * turnsPerDay,
    }));
  }
  return pnl;
}

/**
 * Keeps the legacy sector ops for one sector minus everything the settlement
 * owns, and stamps realized revenue, units and margin from the receipt.
 * `daily` converts anchor-per-turn into the sector's stored daily local value.
 */
export function fundedSectorOps(
  ops: readonly Op[],
  sectorId: string,
  receipt: FundedReceipt,
  result: LegacySectorResultLike,
  daily: (anchorPerTurn: number) => number,
  /** Turns per day: receipt units are per turn, the sector fields are daily. */
  turnsPerDay: number
): Op[] {
  return fundedSectorOpsAll(ops, new Map([[sectorId, { receipt, result, daily }]]), turnsPerDay);
}

/**
 * Every funded sector's writes in one pass over the turn's sector ops. Running
 * the single-sector form once per sector rescanned and rebuilt the whole op
 * list each time, quadratic in the world's sector count.
 */
export function fundedSectorOpsAll(
  ops: readonly Op[],
  funded: ReadonlyMap<
    string,
    {
      receipt: FundedReceipt;
      result: LegacySectorResultLike;
      daily: (anchorPerTurn: number) => number;
      /** Recent settled profit the valuation averaged, stored for the next turn. */
      valuationProfitHistory?: readonly { turn: number; profit: number }[];
    }
  >,
  /** Turns per day: receipt units are per turn, the sector fields are daily. */
  turnsPerDay: number
): Op[] {
  const owned = new Set(SETTLEMENT_OWNED_SECTOR_FIELDS);
  const out: Op[] = [];
  const stamped = new Set<string>();
  for (const op of ops) {
    const id = String((op.updateOne.filter as { _id?: unknown })._id ?? "");
    const entry = funded.get(id);
    if (!entry) {
      out.push(op);
      continue;
    }
    const { receipt, result, daily, valuationProfitHistory } = entry;
    const update = op.updateOne.update as Record<string, Record<string, unknown> | undefined>;
    const set = Object.fromEntries(
      Object.entries(update.$set ?? {}).filter(([f]) => !owned.has(rootOf(f)))
    );
    if (!stamped.has(id) && update.$set) {
      stampFundedSectorUpdate(set, receipt, result, daily, turnsPerDay, valuationProfitHistory);
      stamped.add(id);
    }
    // Other operators ($pull / $push on buildQueue and similar) keep only fields
    // the settlement does not own; an operator left empty is dropped.
    const rest: Record<string, Record<string, unknown>> = {};
    for (const [operator, fields] of Object.entries(update)) {
      if (operator === "$set" || !fields) continue;
      const kept = Object.fromEntries(
        Object.entries(fields).filter(([f]) => !owned.has(rootOf(f)))
      );
      if (Object.keys(kept).length > 0) rest[operator] = kept;
    }
    if (Object.keys(set).length === 0 && Object.keys(rest).length === 0) continue;
    out.push({
      updateOne: {
        filter: op.updateOne.filter,
        update: { ...rest, ...(Object.keys(set).length > 0 ? { $set: set } : {}) },
      },
    });
  }
  return out;
}

/**
 * The legacy corporation income credits revenue minus costs as cash. On a
 * funded turn the settlement already paid the producer part, so only the rest
 * (taxes, interest, dividends, growth and other corporation-level flows) is
 * credited here.
 */
export function fundedCashIncome(legacyIncome: number, settledProducerProfit: number): number {
  return finite(legacyIncome) - finite(settledProducerProfit);
}

/**
 * Funded demand throttle: share of units offered (this turn's output plus
 * carried stock) that found a buyer, clamped to [0, 1], 1 when nothing was
 * offered. The funded settlement publishes this reading since a funded turn
 * never prices its market; consumers include AI placement, mothballing, the
 * retool hint and the sector page.
 *
 * Sell-through, not sold over capacity: a plant short of inputs or cash that
 * sells everything it makes has no demand problem.
 */
export function fundedDemandThrottle(
  soldUnits: number | null | undefined,
  offeredUnits: number | null | undefined
): number {
  const offered = finite(offeredUnits ?? 0);
  if (!(offered > 0)) return 1;
  return Math.max(0, Math.min(1, finite(soldUnits ?? 0) / offered));
}

/**
 * Funded input throughput: the share of its funded run a plant made when short
 * inputs cut it, and the scarcest input, else 1 and none. Replaces the legacy
 * Leontief gauge on funded turns, the same way `fundedDemandThrottle` replaces
 * the legacy demand throttle. Cash cuts are not an input shortage.
 */
export function fundedInputThroughput(
  receipt:
    | {
        billedRunShare?: number | null;
        runCutBy?: readonly string[] | null;
        bindingInput?: string | null;
      }
    | null
    | undefined
): { throughputFactor: number; throughputBindingInput: string | null } {
  const share = receipt?.billedRunShare;
  if (
    !receipt?.runCutBy?.includes("inputs") ||
    typeof share !== "number" ||
    !Number.isFinite(share)
  )
    return { throughputFactor: 1, throughputBindingInput: null };
  return {
    throughputFactor: Math.round(Math.max(0, Math.min(1, share)) * 1000) / 1000,
    throughputBindingInput: receipt.bindingInput ?? null,
  };
}

function rootOf(field: string): string {
  const dot = field.indexOf(".");
  return dot < 0 ? field : field.slice(0, dot);
}

function finite(x: number): number {
  return Number.isFinite(x) ? x : 0;
}
