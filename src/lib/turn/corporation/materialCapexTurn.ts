/**
 * Turn-engine shell helpers for Phase 2 material-gated construction and
 * closed-loop BOM escrow.
 *
 * Kept in its own module so `producerTurnDemand.ts`, `fundedProducerTurn.ts`,
 * and `settleFundedProducerTurn.ts` stay compact and well under the file-size
 * budget while preserving zero overhead when no `material_v1` orders exist.
 */
import { ObjectId } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import type { CorporateSector, Corporation, SectorBuildOrder } from "@/lib/db/types";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import { queueUndeliveredCost } from "@/lib/corporations/buildDelivery";
import {
  applyMaterialCapexToClosingState,
  isMaterialBuildOrder,
  materialCapexLaneKey,
  planMaterialCapexDemand,
  settleMaterialCapexOrders,
  type MaterialCapexDemandPlan,
  type MaterialCapexLaneCleared,
  type MaterialCapexSectorInput,
  type MaterialCapexSettlementResult,
} from "@/lib/corporations/rules/materialCapex";
import {
  type ProducerTradeFlowIndexedVisitor,
  type ProducerTradeReceipt,
} from "@/lib/market/producerMarket/producerQuotes";
import { collectBuyerTrades } from "@/lib/market/producerMarket/collectBuyerTrades";
import type { PublicPurchaseLine } from "@/lib/market/producerMarket/publicBuyerRules";
import type { ProducerWholePlants } from "@/lib/market/producerMarket/capacityRules";
import type { EconomyResult } from "@/lib/market/producerMarket/settlement";
import {
  capexEscrowRefundMoves,
  capexTreasuryEscrowRefundMoves,
  type CapexEscrowRefundRow,
  type CapexTreasuryEscrowRefundRow,
} from "@/lib/market/producerMarket/liveFundingRules";
import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";
import {
  companyServicesBuyerFunding,
  type ProjectPayment,
} from "@/lib/market/producerMarket/companyServicesBuyerRules";
import {
  groupAdvisoryBuyerFunding,
  mergeCountryFundingRows,
} from "@/lib/market/producerMarket/groupAdvisoryBuyerRules";
import {
  investmentBuyerFunding,
  type BuildingSector,
} from "@/lib/market/producerMarket/capitalSpendRules";

export interface MaterialCapexTurnContext {
  plan: MaterialCapexDemandPlan;
  fundingByCountry: { countryId: string; fundingLocal: number; lines: PublicPurchaseLine[] }[];
  totalBudgetByLane: ReadonlyMap<string, number>;
}

interface MaterialCapexClosingSnapshot {
  ownedDailyUnits: number;
  paidBookAnchor: number;
  buildQueue: SectorBuildOrder[];
  wholePlants?: ProducerWholePlants;
  constructionInProgressAnchor: number;
}

const settledByReceipt = new WeakMap<ProducerTradeReceipt, MaterialCapexSettlementResult>();

/**
 * Prepares Turn T's physical BOM demand for active `material_v1` orders.
 * Returns null immediately when no `material_v1` orders exist (zero overhead).
 */
function prepareMaterialCapexTurnDemand(input: {
  sectors: readonly MaterialCapexSectorInput[];
  budgetCountries: ReadonlySet<string>;
  shadowBook: (book: string, commodity: string, countryId: string) => string;
  bookRefPrice: (commodity: string, book: string) => number | null;
  legacyFunding: readonly { countryId: string; lines: readonly PublicPurchaseLine[] }[];
}): MaterialCapexTurnContext | null {
  const hasMaterialOrder = input.sectors.some((s) => s.buildQueue.some(isMaterialBuildOrder));
  if (!hasMaterialOrder) return null;

  const plan = planMaterialCapexDemand({
    sectors: input.sectors.filter((s) => input.budgetCountries.has(s.countryId)),
    bookFor: (commodity: CommodityType, stateId: string, countryId: string) => {
      const local = isStateScopedCommodity(commodity);
      if (local && !stateId) return "";
      const rawBook = local ? `state:${stateId}` : "world";
      return input.shadowBook(rawBook, commodity, countryId);
    },
    refPrice: (commodity, book) => input.bookRefPrice(commodity, book),
  });
  if (plan.orderPlans.length === 0) return null;

  const totalBudgetByLane = new Map<string, number>();
  for (const row of input.legacyFunding) {
    if (!input.budgetCountries.has(row.countryId)) continue;
    for (const line of row.lines) {
      const key = materialCapexLaneKey(row.countryId, line.commodity, line.book);
      totalBudgetByLane.set(key, (totalBudgetByLane.get(key) ?? 0) + line.amountLocal);
    }
  }
  for (const [laneKey, amount] of plan.materialBudgetByLane) {
    totalBudgetByLane.set(laneKey, (totalBudgetByLane.get(laneKey) ?? 0) + amount);
  }

  return {
    plan,
    fundingByCountry: plan.fundingByCountry,
    totalBudgetByLane,
  };
}

/** Extracts cleared investment deliveries using indexed binary fill replay (zero fill allocations). */
function investmentCollector(
  receipt: ProducerTradeReceipt,
  countries: Iterable<string>,
  investmentWallet: (countryId: string) => string
) {
  const countryByWallet = new Map<string, string>();
  for (const countryId of countries) {
    countryByWallet.set(investmentWallet(countryId), countryId);
  }
  const out = new Map<string, MaterialCapexLaneCleared>();
  const orders = receipt.orders;

  const visit: ProducerTradeFlowIndexedVisitor = (
    _isSale,
    _offerIdx,
    orderIdx,
    units,
    _unitPrice,
    amount
  ) => {
    if (!(units > 0)) return;
    const order = orders[orderIdx];
    if (!order) return;
    const countryId = countryByWallet.get(order.accountId);
    if (!countryId) return;
    const key = materialCapexLaneKey(countryId, order.commodity, order.book);
    const bucket = out.get(key) ?? { deliveredUnits: 0, spentAnchor: 0 };
    bucket.deliveredUnits += units;
    bucket.spentAnchor += amount;
    out.set(key, bucket);
  };
  return { buyers: countryByWallet.keys(), visit, clearedByLane: out };
}

/**
 * Settles active `material_v1` orders against cleared investment trades during
 * `closeAtSettlement` and caches the per-sector result on `market` for
 * `sectorTailFields`.
 */
export function prepareMaterialCapexClose(input: {
  materialCapexTurn: MaterialCapexTurnContext | null | undefined;
  turn: number;
  market: EconomyResult;
  investmentWallet: (countryId: string) => string;
}) {
  const ctx = input.materialCapexTurn;
  if (!ctx || ctx.plan.orderPlans.length === 0) return undefined;
  const countries = new Set(ctx.plan.orderPlans.map((op) => op.countryId));
  const collector = investmentCollector(
    input.market.tradeReceipt,
    countries,
    input.investmentWallet
  );
  return {
    buyers: collector.buyers,
    visit: collector.visit,
    finish() {
      const settled = settleMaterialCapexOrders({
        plan: ctx.plan,
        turn: input.turn,
        clearedByLane: collector.clearedByLane,
        totalBudgetByLane: ctx.totalBudgetByLane,
      });
      settledByReceipt.set(input.market.tradeReceipt, settled);
      return settled;
    },
  };
}

export function settleMaterialCapexAtClose(input: Parameters<typeof prepareMaterialCapexClose>[0]) {
  const collector = prepareMaterialCapexClose(input);
  if (!collector) return null;
  collectBuyerTrades(input.market.tradeReceipt, collector);
  return collector.finish();
}

/**
 * Attaches frozen `materialCapexClosing` snapshots onto `sectorTailFields` for
 * every sector that has active `material_v1` orders this turn.
 */
export function attachMaterialCapexTailFields(input: {
  fields: Record<string, Record<string, unknown>>;
  materialCapexTurn: MaterialCapexTurnContext | null | undefined;
  result: EconomyResult;
  turn: number;
  investmentWallet: (countryId: string) => string;
  targets: readonly { producerId: string; sectorId: string }[];
  capacities?: readonly {
    producerId: string;
    closing: {
      state: {
        ownedDailyUnits: number;
        paidBookAnchor: number;
        buildQueue: readonly SectorBuildOrder[];
        wholePlants?: ProducerWholePlants;
      };
    };
  }[];
}): void {
  const ctx = input.materialCapexTurn;
  if (!ctx || !input.capacities) return;
  const settled =
    settledByReceipt.get(input.result.tradeReceipt) ??
    settleMaterialCapexAtClose({
      materialCapexTurn: ctx,
      turn: input.turn,
      market: input.result,
      investmentWallet: input.investmentWallet,
    });
  if (!settled || settled.sectorUpdates.size === 0) return;

  const closingByProducer = new Map(input.capacities.map((c) => [c.producerId, c.closing]));
  for (const target of input.targets) {
    const update = settled.sectorUpdates.get(target.sectorId);
    if (!update) continue;
    const baseClosing = closingByProducer.get(target.producerId);
    if (!baseClosing) continue;
    const nextState = applyMaterialCapexToClosingState(baseClosing.state, update);
    const snapshot: MaterialCapexClosingSnapshot = {
      ...nextState,
      constructionInProgressAnchor: queueUndeliveredCost(nextState.buildQueue, input.turn),
    };
    const row = input.fields[target.sectorId] ?? {};
    row.materialCapexClosing = snapshot;
    input.fields[target.sectorId] = row;
  }
}

/** Builds idempotent refund moves returning leftover BOM contingency escrow to corporations. */
export function buildCapexEscrowRefundMoves(input: {
  worldEpoch: string;
  turn: number;
  refundsByCorp: Record<string, number> | null | undefined;
  corpById: ReadonlyMap<string, Pick<Corporation, "_id" | "liquidCurrencyCode">>;
  rateOf: (currency?: string) => number;
}) {
  if (!input.refundsByCorp) return [];
  const rows: CapexEscrowRefundRow[] = [];
  for (const [corpId, refundAnchor] of Object.entries(input.refundsByCorp)) {
    if (!(Number.isFinite(refundAnchor) && refundAnchor > 0)) continue;
    if (!ObjectId.isValid(corpId)) continue;
    const corp = input.corpById.get(corpId);
    const currencyCode = corp?.liquidCurrencyCode ?? "USD";
    const rate = input.rateOf(currencyCode);
    const amountLocal = refundAnchor * rate;
    if (!(Number.isFinite(amountLocal) && amountLocal > 0)) continue;
    rows.push({
      corpId,
      filter: { _id: new ObjectId(corpId) },
      amountLocal,
      currencyCode,
      localPerAnchor: rate,
    });
  }
  return capexEscrowRefundMoves(input.worldEpoch, input.turn, rows);
}

/** Builds idempotent refund moves returning leftover SOE capex buffer to each owning Treasury. */
export function buildCapexTreasuryEscrowRefundMoves(input: {
  worldEpoch: string;
  turn: number;
  refundsByCountry: Record<string, number> | null | undefined;
  budgetIdByCountry: ReadonlyMap<string, string>;
  countryCurrency: ReadonlyMap<string, string>;
  rateOf: (currency?: string) => number;
  resetTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>;
}) {
  if (!input.refundsByCountry) return [];
  const rows: CapexTreasuryEscrowRefundRow[] = [];
  for (const [countryId, refundAnchor] of Object.entries(input.refundsByCountry)) {
    if (!(Number.isFinite(refundAnchor) && refundAnchor > 0)) continue;
    const budgetId = input.budgetIdByCountry.get(countryId);
    const currencyCode = input.countryCurrency.get(countryId);
    if (!budgetId || !currencyCode) continue;
    const rate = input.rateOf(currencyCode);
    const amountLocal = refundAnchor * rate;
    if (!(Number.isFinite(amountLocal) && amountLocal > 0)) continue;
    rows.push({
      countryId,
      budgetId,
      amountLocal,
      currencyCode,
      localPerAnchor: rate,
      resetTarget: input.resetTargets?.get(countryId),
    });
  }
  return capexTreasuryEscrowRefundMoves(input.worldEpoch, input.turn, rows);
}

export function buildTurnInvestmentFunding(input: {
  buildingSectors: readonly BuildingSector[];
  materialCapexSectors: readonly MaterialCapexSectorInput[];
  corporations: readonly Corporation[];
  overheadByCountry: ReadonlyMap<string, number>;
  projectPayments: readonly ProjectPayment[];
  turn: number;
  fallbackBasket: Readonly<Partial<Record<CommodityType, number>>>;
  budgetCountries: ReadonlySet<string>;
  shadowBook: (book: string, commodity: string, countryId: string) => string;
  bookRefPrice: (commodity: string, book: string) => number | null;
}) {
  const rawLegacyFunding = mergeCountryFundingRows(
    investmentBuyerFunding(input.buildingSectors, input.turn, input.fallbackBasket),
    [
      ...groupAdvisoryBuyerFunding(input.corporations, input.turn),
      ...companyServicesBuyerFunding({
        overheadByCountry: input.overheadByCountry,
        payments: input.projectPayments,
        turn: input.turn,
      }),
    ]
  );
  // Resolve shadow books before merging legacy and material lines so shared
  // `(commodity, book)` lanes collapse into a single solver order per country.
  const legacyFunding = mergeCountryFundingRows(
    rawLegacyFunding
      .filter((f) => input.budgetCountries.has(f.countryId))
      .map((f) => ({
        ...f,
        lines: f.lines.map((l) => ({
          ...l,
          book: input.shadowBook(l.book, l.commodity, f.countryId),
        })),
      })),
    []
  );
  const materialCapexTurn = prepareMaterialCapexTurnDemand({
    sectors: input.materialCapexSectors,
    budgetCountries: input.budgetCountries,
    shadowBook: input.shadowBook,
    bookRefPrice: input.bookRefPrice,
    legacyFunding,
  });
  const investmentFunding = (
    materialCapexTurn
      ? mergeCountryFundingRows(legacyFunding, materialCapexTurn.fundingByCountry)
      : legacyFunding
  ).filter((f) => input.budgetCountries.has(f.countryId));
  const investmentFundingTotal = investmentFunding.reduce((s, f) => s + f.fundingLocal, 0);
  return { investmentFunding, investmentFundingTotal, materialCapexTurn };
}

/** Builds the `MaterialCapexSectorInput` row for a sector with queued builds. */
export function toMaterialCapexSectorInput(input: {
  sectorId: string;
  corpId: string;
  countryId: string;
  sector: Pick<CorporateSector, "stateId" | "sectorType" | "strategyId" | "buildQueue">;
}): MaterialCapexSectorInput {
  return {
    sectorId: input.sectorId,
    corpId: input.corpId,
    countryId: input.countryId,
    stateId: String(input.sector.stateId ?? ""),
    sectorType: input.sector.sectorType as OperatingSectorType,
    plantUnits: plantSizeForSector(input.sector),
    buildQueue: input.sector.buildQueue ?? [],
  };
}
