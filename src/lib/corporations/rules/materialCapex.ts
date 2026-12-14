/**
 * Material-gated construction progress and closed-loop BOM escrow rules (Phase 2).
 *
 * New cash-funded orders under `materialCapexStage >= 1` freeze physical BOM
 * units, escrow live BOM cost + 15% buffer, advance from cleared deliveries
 * (core inputs gate progress; ancillary inputs pace 0.8..1.0), and refund
 * unused buffer on completion. Pure: plain data in, plain data out.
 */
import type { CommodityType } from "@/lib/constants/commoditiesCore";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import type { SectorBuildOrder } from "@/lib/db/types/corporation";
import type { PublicPurchaseLine } from "@/lib/market/producerMarket/publicBuyerRules";
import { applyPlantChange } from "@/lib/corporations/wholePlants/rules";
import { basePriceForEra, sectorCapexBomEntries } from "./capexBom";

/** Contingency buffer escrowed above live BOM cost (surplus refunded on completion). */
export const CAPEX_ESCROW_BUFFER_RATE = 0.15;

const EMERGENCY_MAX_SITE_PLANTS_PER_TURN = 37.5;
const COMPLETION_CORE_EPS = 1e-6;
const COMPLETION_UNITS_EPS = 1e-4;
const ZERO_EPS = 1e-9;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function nonNeg(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function isMaterialBuildOrder(
  order: Pick<SectorBuildOrder, "capexMode"> | null | undefined
): boolean {
  return order?.capexMode === "material_v1";
}

/** Delivered share in `[0, 1]` for a `material_v1` build order. */
export function materialOrderDeliveredFraction(
  order: Pick<SectorBuildOrder, "unitsOrdered" | "unitsDelivered">
): number {
  const ordered = nonNeg(order.unitsOrdered);
  if (!(ordered > 0)) return 0;
  return clamp01(nonNeg(order.unitsDelivered) / ordered);
}

/**
 * True construction-in-progress anchor cost remaining on a `material_v1` order:
 * unspent escrow plus spent/fee value not yet released into `capacityBookAnchor`.
 */
export function materialOrderUndeliveredCost(order: SectorBuildOrder): number {
  const escrow = nonNeg(order.escrowAnchor);
  const spent = nonNeg(order.spentOnMaterialsAnchor);
  const fees = nonNeg(order.nonMaterialFeesAnchor);
  const released = nonNeg(order.bookReleasedAnchor);
  return Math.max(0, escrow + Math.max(0, spent + fees - released));
}

/**
 * Cancellation refund for a `material_v1` order: 100% of remaining unspent
 * material escrow plus `feeRefundFraction` of undelivered non-material fees.
 */
export function materialOrderCancelRefundAnchor(
  order: SectorBuildOrder,
  feeRefundFraction: number
): number {
  const escrow = nonNeg(order.escrowAnchor);
  const fees = nonNeg(order.nonMaterialFeesAnchor);
  const undeliveredShare = 1 - materialOrderDeliveredFraction(order);
  const feeRefund = fees * undeliveredShare * clamp01(feeRefundFraction);
  const maxRefundable = Math.max(
    0,
    nonNeg(order.costPaidAnchor) - nonNeg(order.spentOnMaterialsAnchor)
  );
  return Math.min(maxRefundable, escrow + feeRefund);
}

export interface MaterialBuildOrderInit {
  capexMode: "material_v1";
  unitsDelivered: number;
  maxUnitsPerTurn: number;
  bomTotal: Partial<Record<CommodityType, number>>;
  bomDelivered: Partial<Record<CommodityType, number>>;
  quotedLiveBomCostAnchor: number;
  escrowBufferAnchor: number;
  escrowAnchor: number;
  initialEscrowAnchor: number;
  spentOnMaterialsAnchor: number;
  nonMaterialFeesAnchor: number;
  bookReleasedAnchor: number;
  costPaidAnchor: number;
  materialBudgetAnchor: number;
  awaitingFunding: boolean;
  bottleneckCommodity: null;
}

/**
 * Computes frozen physical BOM quantities and live-priced escrow (+ contingency
 * buffer) for a new `material_v1` build order.
 */
export function buildMaterialOrderInit(input: {
  sectorType: OperatingSectorType;
  unitsOrdered: number;
  plantUnits: number;
  buildTurns: number;
  /** Era-scaled base-price material cost (with liveBomMultiplier = 1). */
  baseMaterialCostAnchor: number;
  nonMaterialFeesAnchor: number;
  livePrices?: Readonly<Partial<Record<CommodityType, number>>> | null;
  eraUnitScale?: number;
  escrowBufferRate?: number;
}): MaterialBuildOrderInit {
  const entries = sectorCapexBomEntries(input.sectorType) ?? [];
  const scale = input.eraUnitScale ?? 1;
  const baseMaterial = nonNeg(input.baseMaterialCostAnchor);
  const fees = nonNeg(input.nonMaterialFeesAnchor);
  const bufferRate =
    typeof input.escrowBufferRate === "number" &&
    Number.isFinite(input.escrowBufferRate) &&
    input.escrowBufferRate >= 0
      ? input.escrowBufferRate
      : CAPEX_ESCROW_BUFFER_RATE;

  const bomTotal: Partial<Record<CommodityType, number>> = {};
  const bomDelivered: Partial<Record<CommodityType, number>> = {};
  let quotedLiveBomCostAnchor = 0;

  for (const entry of entries) {
    if (!(entry.weight > 0)) continue;
    const basePrice = basePriceForEra(entry.commodity, scale);
    const units = basePrice > 0 ? (baseMaterial * entry.weight) / basePrice : 0;
    if (!(units > 0)) continue;
    bomTotal[entry.commodity] = units;
    bomDelivered[entry.commodity] = 0;
    const rawLive = input.livePrices?.[entry.commodity];
    const livePrice =
      typeof rawLive === "number" && Number.isFinite(rawLive) && rawLive > 0 ? rawLive : basePrice;
    quotedLiveBomCostAnchor += units * livePrice;
  }
  if (entries.length === 0) {
    quotedLiveBomCostAnchor = baseMaterial;
  }

  const escrowBufferAnchor = quotedLiveBomCostAnchor * bufferRate;
  const initialEscrowAnchor = quotedLiveBomCostAnchor + escrowBufferAnchor;
  const ordered = nonNeg(input.unitsOrdered);
  const turns = Math.max(1, Math.round(input.buildTurns));
  const safePlantUnits = nonNeg(input.plantUnits) || 1;
  const maxUnitsPerTurn = Math.min(ordered / turns, 25 * safePlantUnits);

  return {
    capexMode: "material_v1",
    unitsDelivered: 0,
    maxUnitsPerTurn: Math.max(0, maxUnitsPerTurn),
    bomTotal,
    bomDelivered,
    quotedLiveBomCostAnchor,
    escrowBufferAnchor,
    escrowAnchor: initialEscrowAnchor,
    initialEscrowAnchor,
    spentOnMaterialsAnchor: 0,
    nonMaterialFeesAnchor: fees,
    bookReleasedAnchor: 0,
    costPaidAnchor: initialEscrowAnchor + fees,
    materialBudgetAnchor: initialEscrowAnchor,
    awaitingFunding: false,
    bottleneckCommodity: null,
  };
}

/** Derives a `material_v1` order initialization directly from a `computeBuildCost` breakdown. */
export function materialBuildOrderFromCost(input: {
  sectorType: OperatingSectorType;
  unitsOrdered: number;
  plantUnits: number;
  buildTurns: number;
  cost: {
    materialCostAnchor: number;
    nonMaterialFeesAnchor: number;
    liveBomMultiplier: number;
    hostPriceMultiplier?: number;
  };
  livePrices?: Readonly<Partial<Record<CommodityType, number>>> | null;
  eraUnitScale?: number;
  escrowBufferRate?: number;
}): MaterialBuildOrderInit {
  const liveDivisor =
    Number.isFinite(input.cost.liveBomMultiplier) && input.cost.liveBomMultiplier > 0
      ? input.cost.liveBomMultiplier
      : 1;
  // Strip any active cost-of-living proxy so physical BOM quantities stay invariant
  // whether the 24-turn live BOM ramp is mid-ramp or finished.
  const hostDivisor =
    typeof input.cost.hostPriceMultiplier === "number" &&
    Number.isFinite(input.cost.hostPriceMultiplier) &&
    input.cost.hostPriceMultiplier > 0
      ? input.cost.hostPriceMultiplier
      : 1;
  return buildMaterialOrderInit({
    sectorType: input.sectorType,
    unitsOrdered: input.unitsOrdered,
    plantUnits: input.plantUnits,
    buildTurns: input.buildTurns,
    baseMaterialCostAnchor: nonNeg(input.cost.materialCostAnchor) / (liveDivisor * hostDivisor),
    nonMaterialFeesAnchor: input.cost.nonMaterialFeesAnchor,
    livePrices: input.livePrices,
    eraUnitScale: input.eraUnitScale,
    escrowBufferRate: input.escrowBufferRate,
  });
}

/** Projects a `MaterialBuildOrderInit` onto the persisted `SectorBuildOrder` fields only. */
export function toMaterialBuildOrderFields(
  init: MaterialBuildOrderInit
): Pick<
  SectorBuildOrder,
  | "capexMode"
  | "unitsDelivered"
  | "maxUnitsPerTurn"
  | "bomTotal"
  | "bomDelivered"
  | "escrowAnchor"
  | "initialEscrowAnchor"
  | "spentOnMaterialsAnchor"
  | "nonMaterialFeesAnchor"
  | "bookReleasedAnchor"
  | "costPaidAnchor"
  | "materialBudgetAnchor"
  | "awaitingFunding"
  | "bottleneckCommodity"
> {
  return {
    capexMode: init.capexMode,
    unitsDelivered: init.unitsDelivered,
    maxUnitsPerTurn: init.maxUnitsPerTurn,
    bomTotal: init.bomTotal,
    bomDelivered: init.bomDelivered,
    escrowAnchor: init.escrowAnchor,
    initialEscrowAnchor: init.initialEscrowAnchor,
    spentOnMaterialsAnchor: init.spentOnMaterialsAnchor,
    nonMaterialFeesAnchor: init.nonMaterialFeesAnchor,
    bookReleasedAnchor: init.bookReleasedAnchor,
    costPaidAnchor: init.costPaidAnchor,
    materialBudgetAnchor: init.materialBudgetAnchor,
    awaitingFunding: init.awaitingFunding,
    bottleneckCommodity: init.bottleneckCommodity,
  };
}

/** Adds top-up cash into an active `material_v1` order's escrow while keeping CIP/basis reconciled. */
export function topUpMaterialBuildOrder(
  order: SectorBuildOrder,
  addedAnchor: number
): SectorBuildOrder {
  const add = nonNeg(addedAnchor);
  if (!(add > 0)) return order;
  const nextEscrow = nonNeg(order.escrowAnchor) + add;
  const nextInitial = nonNeg(order.initialEscrowAnchor) + add;
  return {
    ...order,
    escrowAnchor: nextEscrow,
    initialEscrowAnchor: nextInitial,
    costPaidAnchor: nonNeg(order.costPaidAnchor) + add,
    materialBudgetAnchor: nextInitial,
    awaitingFunding: false,
  };
}

export function materialCapexLaneKey(countryId: string, commodity: string, book: string): string {
  return `${countryId}|${commodity}|${book}`;
}

export interface MaterialCapexSectorInput {
  sectorId: string;
  corpId: string;
  countryId: string;
  stateId: string;
  sectorType: OperatingSectorType;
  plantUnits: number;
  buildQueue: readonly SectorBuildOrder[];
}

interface MaterialCapexOrderRequest {
  commodity: CommodityType;
  book: string;
  laneKey: string;
  units: number;
  budgetAnchor: number;
}

interface MaterialCapexOrderPlan {
  id: string;
  sectorId: string;
  corpId: string;
  countryId: string;
  sectorType: OperatingSectorType;
  plantUnits: number;
  /** Positional index among `material_v1` orders in the sector's queue. */
  materialIndex: number;
  order: SectorBuildOrder;
  targetFraction: number;
  effectiveMaxUnitsPerTurn: number;
  fundingShort: boolean;
  requests: MaterialCapexOrderRequest[];
}

export interface MaterialCapexDemandPlan {
  orderPlans: MaterialCapexOrderPlan[];
  fundingByCountry: { countryId: string; fundingLocal: number; lines: PublicPurchaseLine[] }[];
  materialBudgetByLane: ReadonlyMap<string, number>;
}

/**
 * Plans Turn T's physical BOM procurement for all active `material_v1` orders
 * and aggregates them into per-country `investmentBuyer` purchase lines.
 */
export function planMaterialCapexDemand(input: {
  sectors: readonly MaterialCapexSectorInput[];
  bookFor: (commodity: CommodityType, stateId: string, countryId: string) => string;
  refPrice: (commodity: CommodityType, book: string) => number | null | undefined;
}): MaterialCapexDemandPlan {
  const orderPlans: MaterialCapexOrderPlan[] = [];
  const countryLines = new Map<string, Map<string, PublicPurchaseLine>>();
  const materialBudgetByLane = new Map<string, number>();

  for (const sector of input.sectors) {
    if (!sector.countryId || !Array.isArray(sector.buildQueue) || sector.buildQueue.length === 0)
      continue;
    let materialIndex = 0;
    for (const order of sector.buildQueue) {
      if (!isMaterialBuildOrder(order)) continue;
      const idx = materialIndex++;
      const ordered = nonNeg(order.unitsOrdered);
      const delivered = Math.min(ordered, nonNeg(order.unitsDelivered));
      const plantUnits = nonNeg(order.plantUnits ?? sector.plantUnits) || 1;
      const baseMaxPerTurn =
        nonNeg(order.maxUnitsPerTurn) ||
        ordered / Math.max(1, order.onlineTurn - order.startTurn || 1);
      const effectiveMaxUnitsPerTurn =
        order.accelerated === true
          ? Math.min(baseMaxPerTurn * 1.5, EMERGENCY_MAX_SITE_PLANTS_PER_TURN * plantUnits)
          : baseMaxPerTurn;
      const targetFraction =
        ordered > 0 ? clamp01((delivered + effectiveMaxUnitsPerTurn) / ordered) : 1;
      const escrow = nonNeg(order.escrowAnchor);
      const bomTotal = order.bomTotal ?? {};
      const bomDelivered = order.bomDelivered ?? {};

      const rawRequests: MaterialCapexOrderRequest[] = [];
      let totalRawBudget = 0;
      for (const [commodity, totalUnitsRaw] of Object.entries(bomTotal) as [
        CommodityType,
        number,
      ][]) {
        const totalUnits = nonNeg(totalUnitsRaw);
        if (!(totalUnits > 0)) continue;
        const haveUnits = nonNeg(bomDelivered[commodity]);
        const needUnits = Math.max(0, targetFraction * totalUnits - haveUnits);
        if (!(needUnits > ZERO_EPS)) continue;
        const book = input.bookFor(commodity, sector.stateId, sector.countryId);
        if (!book) continue;
        const ref = input.refPrice(commodity, book);
        if (typeof ref !== "number" || !(Number.isFinite(ref) && ref > 0)) continue;
        // `publicOrders` derives `units = amountLocal / ref`, so budgeting at
        // `needUnits * ref` posts exact 1:1 physical units without over-ordering
        // or falsely exhausting the 15% contingency buffer against bid headroom.
        const budgetAnchor = needUnits * ref;
        if (!(budgetAnchor > 0)) continue;
        totalRawBudget += budgetAnchor;
        rawRequests.push({
          commodity,
          book,
          laneKey: materialCapexLaneKey(sector.countryId, commodity, book),
          units: needUnits,
          budgetAnchor,
        });
      }

      const fundingShort = totalRawBudget > ZERO_EPS && escrow + 1e-6 < totalRawBudget;
      const scale =
        totalRawBudget > ZERO_EPS
          ? escrow > ZERO_EPS
            ? Math.min(1, escrow / totalRawBudget)
            : 0
          : 1;

      const scaledRequests: MaterialCapexOrderRequest[] = [];
      if (scale > 0) {
        const lines = countryLines.get(sector.countryId) ?? new Map<string, PublicPurchaseLine>();
        for (const req of rawRequests) {
          const units = req.units * scale;
          const budgetAnchor = req.budgetAnchor * scale;
          if (!(units > ZERO_EPS && budgetAnchor > ZERO_EPS)) continue;
          scaledRequests.push({ ...req, units, budgetAnchor });
          const lineKey = `${req.commodity}|${req.book}`;
          const existing = lines.get(lineKey) ?? {
            commodity: req.commodity,
            book: req.book,
            amountLocal: 0,
          };
          existing.amountLocal += budgetAnchor;
          lines.set(lineKey, existing);
          materialBudgetByLane.set(
            req.laneKey,
            (materialBudgetByLane.get(req.laneKey) ?? 0) + budgetAnchor
          );
        }
        if (lines.size > 0) countryLines.set(sector.countryId, lines);
      }

      orderPlans.push({
        id: `${sector.sectorId}#${idx}`,
        sectorId: sector.sectorId,
        corpId: sector.corpId,
        countryId: sector.countryId,
        sectorType: sector.sectorType,
        plantUnits,
        materialIndex: idx,
        order,
        targetFraction,
        effectiveMaxUnitsPerTurn,
        fundingShort,
        requests: scaledRequests,
      });
    }
  }

  const fundingByCountry = [...countryLines]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([countryId, lines]) => {
      const sorted = [...lines].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, line]) => line);
      return {
        countryId,
        fundingLocal: sorted.reduce((sum, l) => sum + l.amountLocal, 0),
        lines: sorted,
      };
    });

  return { orderPlans, fundingByCountry, materialBudgetByLane };
}

/** Max-min fair water-filling: small requests fill completely before larger ones share the rest. */
function waterFillAllocate(
  requests: readonly { id: string; units: number }[],
  poolUnits: number
): Map<string, number> {
  const out = new Map<string, number>();
  if (!(poolUnits > 0) || requests.length === 0) return out;
  const sorted = [...requests]
    .filter((r) => r.units > 0)
    .sort((a, b) => a.units - b.units || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let remainingPool = poolUnits;
  let remainingCount = sorted.length;
  for (const req of sorted) {
    if (remainingCount <= 0 || !(remainingPool > 0)) {
      out.set(req.id, 0);
      continue;
    }
    const share = remainingPool / remainingCount;
    if (req.units <= share) {
      out.set(req.id, req.units);
      remainingPool -= req.units;
    } else {
      out.set(req.id, share);
      remainingPool -= share;
    }
    remainingCount -= 1;
  }
  return out;
}

export interface MaterialCapexLaneCleared {
  deliveredUnits: number;
  spentAnchor: number;
}

export interface MaterialCapexSectorSettlement {
  sectorId: string;
  deltaDailyUnits: number;
  deltaBookAnchor: number;
  /** Updated `material_v1` orders keyed by positional `materialIndex` (`null` = completed & removed). */
  materialOrdersByIndex: ReadonlyMap<number, SectorBuildOrder | null>;
  /** Pre-turn `bookReleasedAnchor` per `materialIndex`, kept so zero-plant wholePlants deferrals stay conserved. */
  prevBookReleasedByIndex: ReadonlyMap<number, number>;
}

interface MaterialCapexSettlementSummary {
  ordersProcessed: number;
  ordersCompleted: number;
  ordersAwaitingFunding: number;
  totalDeltaUnits: number;
  totalSpentAnchor: number;
  totalRefundedAnchor: number;
}

export interface MaterialCapexSettlementResult {
  sectorUpdates: Map<string, MaterialCapexSectorSettlement>;
  escrowRefundsByCorp: Record<string, number>;
  /** Unused buffer from Treasury-funded SOE growth orders, keyed by owning countryId. */
  escrowRefundsByTreasuryCountry: Record<string, number>;
  summary: MaterialCapexSettlementSummary;
}

/**
 * Distributes cleared investment deliveries via water-filling back to every
 * active `material_v1` order, advances 2-tier BOM progress, releases book
 * basis, and refunds unused contingency buffer upon completion.
 */
export function settleMaterialCapexOrders(input: {
  plan: MaterialCapexDemandPlan;
  turn: number;
  clearedByLane: ReadonlyMap<string, MaterialCapexLaneCleared>;
  totalBudgetByLane: ReadonlyMap<string, number>;
}): MaterialCapexSettlementResult {
  const { plan, turn, clearedByLane, totalBudgetByLane } = input;
  const requestsByLane = new Map<
    string,
    { orderPlanId: string; commodity: CommodityType; units: number }[]
  >();
  for (const op of plan.orderPlans) {
    for (const req of op.requests) {
      const list = requestsByLane.get(req.laneKey) ?? [];
      list.push({ orderPlanId: op.id, commodity: req.commodity, units: req.units });
      requestsByLane.set(req.laneKey, list);
    }
  }

  const allocByOrder = new Map<
    string,
    { unitsByCommodity: Partial<Record<CommodityType, number>>; spendAnchor: number }
  >();
  for (const [laneKey, reqs] of requestsByLane) {
    const cleared = clearedByLane.get(laneKey);
    if (!cleared || !(cleared.deliveredUnits > 0)) continue;
    const materialBudget = plan.materialBudgetByLane.get(laneKey) ?? 0;
    const totalBudget = Math.max(materialBudget, totalBudgetByLane.get(laneKey) ?? materialBudget);
    if (!(materialBudget > 0) || !(totalBudget > 0)) continue;
    const laneShare = Math.min(1, materialBudget / totalBudget);
    const totalReqUnits = reqs.reduce((sum, r) => sum + r.units, 0);
    const poolUnits = Math.min(totalReqUnits, cleared.deliveredUnits * laneShare);
    const poolSpend = nonNeg(cleared.spentAnchor) * laneShare;
    if (!(poolUnits > 0)) continue;

    const alloc = waterFillAllocate(
      reqs.map((r) => ({ id: r.orderPlanId, units: r.units })),
      poolUnits
    );
    const allocatedTotal = [...alloc.values()].reduce((sum, u) => sum + u, 0);
    for (const r of reqs) {
      const gotUnits = alloc.get(r.orderPlanId) ?? 0;
      if (!(gotUnits > 0)) continue;
      const gotSpend = allocatedTotal > 0 ? poolSpend * (gotUnits / allocatedTotal) : 0;
      const bucket = allocByOrder.get(r.orderPlanId) ?? { unitsByCommodity: {}, spendAnchor: 0 };
      bucket.unitsByCommodity[r.commodity] = (bucket.unitsByCommodity[r.commodity] ?? 0) + gotUnits;
      bucket.spendAnchor += gotSpend;
      allocByOrder.set(r.orderPlanId, bucket);
    }
  }

  const sectorUpdates = new Map<string, MaterialCapexSectorSettlement>();
  const escrowRefundsByCorp: Record<string, number> = {};
  const escrowRefundsByTreasuryCountry: Record<string, number> = {};
  const summary: MaterialCapexSettlementSummary = {
    ordersProcessed: plan.orderPlans.length,
    ordersCompleted: 0,
    ordersAwaitingFunding: 0,
    totalDeltaUnits: 0,
    totalSpentAnchor: 0,
    totalRefundedAnchor: 0,
  };

  for (const op of plan.orderPlans) {
    const order = op.order;
    const ordered = nonNeg(order.unitsOrdered);
    if (!(ordered > 0)) continue;
    const prevUnitsDelivered = Math.min(ordered, nonNeg(order.unitsDelivered));
    const prevEscrow = nonNeg(order.escrowAnchor);
    const prevSpent = nonNeg(order.spentOnMaterialsAnchor);
    const fees = nonNeg(order.nonMaterialFeesAnchor);
    const prevBookReleased = nonNeg(order.bookReleasedAnchor);
    const bomTotal = order.bomTotal ?? {};
    const nextBomDelivered: Partial<Record<CommodityType, number>> = {
      ...(order.bomDelivered ?? {}),
    };

    const alloc = allocByOrder.get(op.id);
    if (alloc) {
      for (const [commodity, units] of Object.entries(alloc.unitsByCommodity) as [
        CommodityType,
        number,
      ][]) {
        const cap = nonNeg(bomTotal[commodity]);
        const cur = nonNeg(nextBomDelivered[commodity]);
        nextBomDelivered[commodity] = cap > 0 ? Math.min(cap, cur + units) : cur + units;
      }
    }
    const spentThisTurn = Math.min(prevEscrow, nonNeg(alloc?.spendAnchor));
    const nextEscrow = Math.max(0, prevEscrow - spentThisTurn);
    const nextSpent = prevSpent + spentThisTurn;
    summary.totalSpentAnchor += spentThisTurn;

    // 2-tier BOM progress: core inputs gate completion; ancillary inputs apply a smooth [0.8, 1.0] pace factor.
    const bomEntries = sectorCapexBomEntries(op.sectorType) ?? [];
    const tierByCommodity = new Map(bomEntries.map((e) => [e.commodity, e.tier]));
    const weightByCommodity = new Map(bomEntries.map((e) => [e.commodity, e.weight]));

    let coreMinFrac = 1;
    let hasCore = false;
    let lowestCoreCommodity: CommodityType | null = null;
    let ancWeightedFill = 0;
    let ancWeightSum = 0;

    for (const [commodity, totalRaw] of Object.entries(bomTotal) as [CommodityType, number][]) {
      const total = nonNeg(totalRaw);
      if (!(total > 0)) continue;
      const frac = clamp01(nonNeg(nextBomDelivered[commodity]) / total);
      const tier = tierByCommodity.get(commodity) ?? "core";
      if (tier === "core") {
        hasCore = true;
        if (frac < coreMinFrac) {
          coreMinFrac = frac;
          lowestCoreCommodity = commodity;
        }
      } else {
        const w = weightByCommodity.get(commodity) ?? 1;
        ancWeightedFill += w * frac;
        ancWeightSum += w;
      }
    }
    const coreFrac = hasCore ? coreMinFrac : 1;
    let ancillaryRatio = 1;
    if (ancWeightSum > 0 && coreFrac > ZERO_EPS) {
      let relWeighted = 0;
      for (const [commodity, totalRaw] of Object.entries(bomTotal) as [CommodityType, number][]) {
        const total = nonNeg(totalRaw);
        if (!(total > 0) || tierByCommodity.get(commodity) !== "ancillary") continue;
        const w = weightByCommodity.get(commodity) ?? 1;
        const frac = clamp01(nonNeg(nextBomDelivered[commodity]) / total);
        relWeighted += w * Math.min(1, frac / coreFrac);
      }
      ancillaryRatio = clamp01(relWeighted / ancWeightSum);
    } else if (ancWeightSum > 0) {
      ancillaryRatio = clamp01(ancWeightedFill / ancWeightSum);
    }

    const paceFactor = 0.8 + 0.2 * ancillaryRatio;
    const coreUnlockedUnits = coreFrac * ordered;
    const rawDeltaUnits = Math.max(0, coreUnlockedUnits - prevUnitsDelivered);
    let nextUnitsDelivered = Math.min(ordered, prevUnitsDelivered + rawDeltaUnits * paceFactor);
    const completed =
      coreFrac >= 1 - COMPLETION_CORE_EPS &&
      nextUnitsDelivered >= ordered * (1 - COMPLETION_UNITS_EPS);
    if (completed) nextUnitsDelivered = ordered;

    const deltaUnits = Math.max(0, nextUnitsDelivered - prevUnitsDelivered);
    const deliveredShare = ordered > 0 ? clamp01(nextUnitsDelivered / ordered) : 1;

    let nextBookReleased: number;
    let refundAnchor = 0;
    if (completed) {
      nextBookReleased = Math.max(prevBookReleased, nextSpent + fees);
      refundAnchor = nextEscrow;
      summary.ordersCompleted += 1;
      if (refundAnchor > ZERO_EPS) {
        if (order.escrowRefundTreasuryCountryId) {
          const cid = order.escrowRefundTreasuryCountryId;
          escrowRefundsByTreasuryCountry[cid] =
            (escrowRefundsByTreasuryCountry[cid] ?? 0) + refundAnchor;
        } else {
          escrowRefundsByCorp[op.corpId] = (escrowRefundsByCorp[op.corpId] ?? 0) + refundAnchor;
        }
        summary.totalRefundedAnchor += refundAnchor;
      }
    } else {
      const targetBook = (nextSpent + fees) * deliveredShare;
      nextBookReleased = Math.max(prevBookReleased, targetBook);
    }
    const deltaBook = Math.max(0, nextBookReleased - prevBookReleased);
    summary.totalDeltaUnits += deltaUnits;

    const awaitingFunding = !completed && (op.fundingShort || nextEscrow <= 1e-6);
    if (awaitingFunding) summary.ordersAwaitingFunding += 1;
    const bottleneckCommodity =
      !completed && coreFrac + 1e-6 < op.targetFraction ? lowestCoreCommodity : null;

    let updatedOrder: SectorBuildOrder | null = null;
    if (!completed) {
      const remainingUnits = Math.max(0, ordered - nextUnitsDelivered);
      const paceForEta =
        deltaUnits > ZERO_EPS ? deltaUnits : Math.max(op.effectiveMaxUnitsPerTurn, ZERO_EPS);
      const estRemainingTurns = Math.max(
        1,
        Math.min(20_000, Math.ceil(remainingUnits / paceForEta))
      );
      updatedOrder = {
        ...order,
        unitsDelivered: nextUnitsDelivered,
        bomDelivered: nextBomDelivered,
        escrowAnchor: nextEscrow,
        spentOnMaterialsAnchor: nextSpent,
        bookReleasedAnchor: nextBookReleased,
        awaitingFunding,
        bottleneckCommodity,
        onlineTurn: turn + estRemainingTurns,
      };
    }

    const sectorEntry = sectorUpdates.get(op.sectorId) ?? {
      sectorId: op.sectorId,
      deltaDailyUnits: 0,
      deltaBookAnchor: 0,
      materialOrdersByIndex: new Map<number, SectorBuildOrder | null>(),
      prevBookReleasedByIndex: new Map<number, number>(),
    };
    sectorEntry.deltaDailyUnits += deltaUnits;
    sectorEntry.deltaBookAnchor += deltaBook;
    (sectorEntry.materialOrdersByIndex as Map<number, SectorBuildOrder | null>).set(
      op.materialIndex,
      updatedOrder
    );
    (sectorEntry.prevBookReleasedByIndex as Map<number, number>).set(
      op.materialIndex,
      prevBookReleased
    );
    sectorUpdates.set(op.sectorId, sectorEntry);
  }

  return { sectorUpdates, escrowRefundsByCorp, escrowRefundsByTreasuryCountry, summary };
}

/** Applies post-clearing `material_v1` delivery deltas onto a sector's closing capacity state. */
export function applyMaterialCapexToClosingState(
  state: {
    ownedDailyUnits: number;
    paidBookAnchor: number;
    buildQueue: readonly SectorBuildOrder[];
    wholePlants?: { plantUnits: number; creditUnits: number; wearUnits: number };
  },
  update: MaterialCapexSectorSettlement
): {
  ownedDailyUnits: number;
  paidBookAnchor: number;
  buildQueue: SectorBuildOrder[];
  wholePlants?: { plantUnits: number; creditUnits: number; wearUnits: number };
} {
  let ownedDailyUnits = state.ownedDailyUnits;
  let paidBookAnchor = state.paidBookAnchor;
  let wholePlants = state.wholePlants;

  if (update.deltaDailyUnits > 0 || update.deltaBookAnchor > 0) {
    if (wholePlants) {
      const change = applyPlantChange(
        {
          capitalStock: ownedDailyUnits,
          plantUnitRemainder: wholePlants.creditUnits,
          plantWearUnits: wholePlants.wearUnits,
        },
        wholePlants.plantUnits,
        { gainUnits: update.deltaDailyUnits }
      );
      ownedDailyUnits = Math.max(0, change.capitalStock);
      paidBookAnchor =
        ownedDailyUnits > 0 ? Math.max(0, paidBookAnchor + update.deltaBookAnchor) : 0;
      wholePlants = {
        plantUnits: wholePlants.plantUnits,
        creditUnits: change.plantUnitRemainder,
        wearUnits: change.plantWearUnits,
      };
    } else {
      ownedDailyUnits = Math.max(0, ownedDailyUnits + update.deltaDailyUnits);
      paidBookAnchor =
        ownedDailyUnits > 0 ? Math.max(0, paidBookAnchor + update.deltaBookAnchor) : 0;
    }
  }

  // When a brand-new whole-plant sector still has 0 full plants (`ownedDailyUnits === 0`),
  // book basis stays in CIP (`bookReleasedAnchor` deferred) until the first plant lands.
  const deferBookRelease = ownedDailyUnits === 0 && update.deltaBookAnchor > 0;
  let materialIdx = 0;
  const nextBuildQueue: SectorBuildOrder[] = [];
  for (const order of state.buildQueue) {
    if (!isMaterialBuildOrder(order)) {
      nextBuildQueue.push(order);
      continue;
    }
    const idx = materialIdx++;
    const replacement = update.materialOrdersByIndex.get(idx);
    if (replacement === undefined) {
      nextBuildQueue.push(order);
    } else if (replacement !== null) {
      nextBuildQueue.push(
        deferBookRelease
          ? {
              ...replacement,
              bookReleasedAnchor: update.prevBookReleasedByIndex.get(idx) ?? 0,
            }
          : replacement
      );
    }
  }

  return {
    ownedDailyUnits,
    paidBookAnchor,
    buildQueue: nextBuildQueue,
    ...(wholePlants ? { wholePlants } : {}),
  };
}
