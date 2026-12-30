import { KeyedQueue, runInLanes } from "@/lib/turn/settlementLanes";
import { bankMayManageFunds } from "./sponsorship/rules/eligibility";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { logger } from "@/lib/observability/logger";

export async function loadAcceptedPickedStockManagers(
  db: Db,
  dueFunds: IndexFund[]
): Promise<Set<string>> {
  const pickedSponsorIds = [
    ...new Map(
      dueFunds
        .filter((fund) => fund.mandate?.mode === "picked_stocks" && fund.sponsorCorporationId)
        .map((fund) => [String(fund.sponsorCorporationId), fund.sponsorCorporationId!])
    ).values(),
  ];
  const acceptedManagers = new Set<string>();
  if (pickedSponsorIds.length > 0) {
    const managers = await corporationsCollection<{
      _id: ObjectId;
      bankCharter?: Corporation["bankCharter"];
    }>(db)
      .find({ _id: { $in: pickedSponsorIds } }, { projection: { bankCharter: 1 } })
      .toArray();
    for (const manager of managers) {
      if (bankMayManageFunds(manager.bankCharter)) acceptedManagers.add(String(manager._id));
    }
  }
  return acceptedManagers;
}

export async function flushConstituentWrites(
  db: Db,
  constituentWrites: AnyBulkWriteOperation<IndexFund>[],
  settledFunds: Map<string, IndexFund>,
  dirtyFunds: Set<string>,
  rebalancedFundIds: Set<string>,
  updatedRebalanceFunds: Map<string, IndexFund>,
  errors: string[]
): Promise<void> {
  if (constituentWrites.length === 0) return;
  const markFailed = (id: ObjectId, message: string) => {
    const key = String(id);
    dirtyFunds.add(key);
    rebalancedFundIds.delete(key);
    updatedRebalanceFunds.delete(key);
    const slug = settledFunds.get(key)?.slug ?? key;
    errors.push(`Fund ${slug} rebalance: ${message}`);
  };
  try {
    await indexFundsCollection<IndexFund>(db).bulkWrite(constituentWrites, { ordered: false });
  } catch (err) {
    const fallbackMessage = err instanceof Error ? err.message : String(err);
    const writeErrors =
      err &&
      typeof err === "object" &&
      "writeErrors" in err &&
      Array.isArray((err as { writeErrors?: unknown[] }).writeErrors)
        ? (err as { writeErrors: Array<{ index?: number; errmsg?: string }> }).writeErrors
        : null;
    if (writeErrors && writeErrors.length > 0) {
      for (const we of writeErrors) {
        const op = typeof we.index === "number" ? constituentWrites[we.index] : undefined;
        if (!op || !("updateOne" in op)) continue;
        markFailed((op.updateOne.filter as { _id: ObjectId })._id, we.errmsg ?? fallbackMessage);
      }
      return;
    }
    for (const op of constituentWrites) {
      if (!("updateOne" in op)) continue;
      markFailed((op.updateOne.filter as { _id: ObjectId })._id, fallbackMessage);
    }
  }
}

import { loadActiveWaiverIds, resolveDueListingPetitions } from "./petitions/service";
import { bankFundAcceptsSubscriptions } from "./managerEligibility";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import { loadFloatAuditContext, type FloatAuditContext } from "./fundFloatTradePlan";
import {
  executeFundFloatBuyWave,
  executeFundShareBuys,
  type FundShareBuyBatch,
} from "./fundFloatBuyExecution";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Corporation, ShareOrder } from "@/lib/db/types/corporation";
import type {
  IndexFund,
  IndexFundTargetConstituent,
  IndexFundTransaction,
} from "@/lib/db/types/indexFund";
import {
  getFundById,
  updateFundConstituents,
  updateFundHoldings,
  updateFundNav,
  updateFundNavsBulk,
  setFundStatus,
  insertFundTransaction,
  type FundNavUpdate,
} from "@/lib/indexFunds/fundQueries";
import {
  buildIndexFundTargetConstituents,
  type IndexFundCandidate,
} from "@/lib/indexFunds/constituents";
import { describeFailure } from "./listingStandards";
import { resolveShareExecutionPrice } from "@/lib/corporations/marketExecution";
import {
  sellFundHoldingsForRedemptionCash,
  sellFundHoldingShares,
} from "@/lib/indexFunds/fundRedemptionLiquidity";
import { computeHoldingsValueAnchor } from "@/lib/indexFunds/fundAllocation";
import {
  sumFundBondHoldingsByFundId,
  sumFundBondHoldingsValueAnchor,
} from "@/lib/bonds/fundBondHoldings";
import { resolveFundMandate } from "./mandate";
import {
  holdingsNeedMarkToMarketRefresh,
  refreshFundHoldingsMarkToMarket,
} from "@/lib/indexFunds/fundHoldingsValuation";
import { planFundTargetRebalance } from "@/lib/indexFunds/fundTargetRebalance";
import { findRemovedConstituentHoldings } from "@/lib/indexFunds/fundConstituentLifecycle";
import { writeOffDeadConstituentHoldings } from "@/lib/indexFunds/fundHoldingWriteOff";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { loadFxRatesByCurrency, fxRateForCorpFromMap } from "@/lib/currency/corporationCapital";
import { TURNS_PER_DAY, MS_PER_TURN } from "@/lib/constants/turnTime";
import {
  placeFundShareBuyOrder,
  cancelFundShareOrdersBatch,
  cancelFacilityQuoteChunk,
  placeFacilityQuoteChunk,
  placeFundQuotesBatch,
  type PlaceFundShareBuyOrderInput,
} from "@/lib/indexFunds/fundShareOrders";
import {
  fundBidLimitPriceLocal,
  INDEX_FUND_BID_MAX_OPEN_TURNS,
} from "@/lib/indexFunds/fundBidPolicy";
import { type CurrencyCode } from "@/lib/constants/currencies";
import { equityPoolCurrency, loadEquityPoolsByCurrency } from "@/lib/equities/marketPool";
import type { EquityMarketPool } from "@/lib/db/types/equityMarketPool";
import { isStaggeredTurn } from "@/lib/turn/staggerPhase";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";

export type FundCronResult = {
  fundsProcessed: number;
  navUpdates: number;
  floatPurchases: number;
  rebalances: number;
  crossFundTransfers: number;
  redemptionsPaid: number;
  redemptionsQueued: number;
  bondDeployments: number;
  /** #1001: domestic sovereign-bond funds ensured this pass (gated, else 0). */
  domesticCoverageFundsEnsured: number;
  nppsProcessed: number;
  nppInvested: number;
  /** A5: sponsored funds charged their expense fee this pass. */
  expenseFeesCharged: number;
  expenseFeeAnchor: number;
  /** A5: sponsored funds advanced through wind-up, and those that finished. */
  windDownsAdvanced: number;
  windDownsCompleted: number;
  equityLiquidityQuotePairs: number;
  equityLiquidityDepthAnchor: number;
  /** Holdings in dissolved corporations removed at zero this pass. */
  deadHoldingsWrittenOff: number;
  deadHoldingsWrittenOffAnchor: number;
  /** Flagged holdings still unsold whose corporation is alive (illiquid, not dead). */
  unsellableHoldings: number;
  errors: string[];
};

/** What one fund's constituent rebalance did, for turn telemetry. */
export type RebalanceOutcome = {
  rebalanced: boolean;
  writtenOffCount: number;
  writtenOffValueAnchor: number;
  unsellableCount: number;
};

/**
 * NAV preparation only touches the current fund document. Eight concurrent
 * workers hide independent Mongo latency without racing the later bond and
 * equity allocation passes, whose ordering is economically significant.
 */
export const INDEX_FUND_NAV_CONCURRENCY = 16;

const NO_REBALANCE: RebalanceOutcome = {
  rebalanced: false,
  writtenOffCount: 0,
  writtenOffValueAnchor: 0,
  unsellableCount: 0,
};

// ── Helper: Load exchange rates ───────────────────────────────────────

export async function loadExchangeRates(db: Db): Promise<Partial<Record<string, number>>> {
  const docs = await exchangeRatesCollection(db)
    .find({}, { projection: { currencyCode: 1, rate: 1 } })
    .toArray();
  return Object.fromEntries(docs.map((r) => [r.currencyCode, r.rate]));
}

// ── Helper: Load eligible corporation candidates ──────────────────────

type CorpRow = Pick<
  Corporation,
  | "_id"
  | "countryId"
  | "type"
  | "secondaryType"
  | "sharePrice"
  | "fundamentalSharePrice"
  | "totalShares"
  | "liquidCurrencyCode"
> & { publicFloat?: number; shareBuybackMode?: string; liquidCapital?: number };

type EligibleCorpRow = IndexFundCandidate & {
  publicFloat?: number;
  fundamentalSharePrice?: number;
  shareBuybackMode?: string;
  liquidCapital?: number;
};

const INDEX_FUND_CORP_PROJECTION = {
  _id: 1,
  countryId: 1,
  type: 1,
  secondaryType: 1,
  sharePrice: 1,
  fundamentalSharePrice: 1,
  totalShares: 1,
  liquidCurrencyCode: 1,
  publicFloat: 1,
  shareBuybackMode: 1,
  // A7 listing standards: free float and solvency are screened before a corp
  // may enter an index.
  liquidCapital: 1,
} as const;

const INDEX_FUND_CORP_QUERY = {
  isPrivate: { $ne: true },
  hiddenFromExchange: { $ne: true },
  isNationalized: { $ne: true },
  countryOwnerId: { $exists: false },
  sharePrice: { $gt: 0 },
  totalShares: { $gt: 0 },
} as const;

/**
 * Every rebalancing fund's resting buy bids, in one query. The per-fund loop
 * re-read this same collection once per fund with a single-id filter.
 */
export async function loadOpenBuyBidsByFundId(
  db: Db,
  fundIds: ObjectId[]
): Promise<Map<string, ShareOrder[]>> {
  const byFundId = new Map<string, ShareOrder[]>();
  if (fundIds.length === 0) return byFundId;
  const orders = await shareOrdersCollection(db)
    .find(
      { placerFundId: { $in: fundIds }, type: "buy", status: "open" },
      { projection: { placerFundId: 1, corporationId: 1, createdAt: 1, escrowAnchor: 1 } }
    )
    .toArray();
  for (const order of orders) {
    const key = order.placerFundId?.toString();
    if (!key) continue;
    const group = byFundId.get(key) ?? [];
    group.push(order);
    byFundId.set(key, group);
  }
  return byFundId;
}

/** All exchange-listed corporations eligible for index composition (market-cap ranked). */
export async function loadIndexFundCandidateCorporations(db: Db): Promise<EligibleCorpRow[]> {
  const corps = await corporationsCollection<CorpRow>(db)
    .find(INDEX_FUND_CORP_QUERY)
    .project(INDEX_FUND_CORP_PROJECTION)
    .toArray();

  return corps.filter(
    (c) => Number.isFinite(c.sharePrice) && c.sharePrice > 0
  ) as EligibleCorpRow[];
}

export async function applyMarkToMarketIfNeeded(
  db: Db,
  fund: IndexFund,
  corps: EligibleCorpRow[],
  exchangeRates: Partial<Record<string, number>>
): Promise<IndexFund> {
  const corpById = new Map(corps.map((c) => [c._id.toString(), c]));
  if (!holdingsNeedMarkToMarketRefresh(fund, corpById, exchangeRates)) {
    return fund;
  }

  const refreshedHoldings = refreshFundHoldingsMarkToMarket(fund, corpById, exchangeRates);
  await updateFundHoldings(db, fund._id, refreshedHoldings);
  return { ...fund, holdings: refreshedHoldings };
}

// ── Cash helpers for public-float buys ────────────────────────────────

export function shouldRebalanceIndexFundConstituents(
  currentTurn: number,
  targetConstituentsLength: number,
  fundId?: string,
  /** Catch-up for a fund that missed its stagger turn (e.g. queued redemptions blocked it). */
  catchUp?: { lastRebalancedAt?: Date; nowMs: number; turnLengthMinutes: number }
): boolean {
  // Lock market-cap baskets to the financial-day cadence. Intraday recomputes
  // churn positions, trigger sell/buy loops, and repeatedly hit order-flow.
  // Each fund keeps its own fixed turn of the day, so the whole roster no
  // longer rebalances on one turn (that turn ran ~50-60 s longer).
  if (targetConstituentsLength === 0) return true;
  if (fundId === undefined) return currentTurn > 0 && currentTurn % TURNS_PER_DAY === 0;
  if (isStaggeredTurn(fundId, currentTurn, TURNS_PER_DAY)) return true;
  // A fund skipped on its own turn would otherwise wait a full day for the
  // same slot, which can be blocked every day. Over a day and a turn late, run now.
  if (!catchUp?.lastRebalancedAt) return false;
  const ageMs = catchUp.nowMs - new Date(catchUp.lastRebalancedAt).getTime(); // NaN if unreadable: no catch-up
  return ageMs > (TURNS_PER_DAY + 1) * catchUp.turnLengthMinutes * 60_000;
}

/**
 * Cross-fund rebalancing (cron Pass 3b) runs on the same daily cadence as
 * constituent rebalancing: inter-fund drift is created when target weights are
 * recomputed (Pass 2), so correcting it on every tick only churns trades
 * (and trade history) for sub-threshold drift. Gating to the day boundary keeps
 * the cross-fund market in step with the basket it is correcting toward.
 */
export function shouldRunCrossFundRebalancing(currentTurn: number): boolean {
  return currentTurn > 0 && currentTurn % TURNS_PER_DAY === 0;
}

// ── Pass 1: Recompute NAV ─────────────────────────────────────────────

// ── Pass 3 helper: Absorb public float ────────────────────────────────

/**
 * Execute a single index-fund share purchase from the public float.
 *
 * Debits `shares × sharePriceAnchor` from the fund's `cashAnchor`, credits the
 * shares to the fund, applies the issuer-side float credit, updates holdings,
 * freezes the original cash, custody and receipts before settlement. Protected
 * target receipts allow interrupted standalone and replica-set calls to resume.
 * Guarded refusal returns ok=false only after its proven effects are reversed.
 */
/** Shared pool and audit inputs for a pass that executes many buys. */
// ── Pass 3: Two-sided drift rebalance ─────────────────────────────────────────

export type FundRebalanceReads = {
  bondPrincipalAnchor?: number;
  audit?: FloatAuditContext;
  txThresholds?: TxThresholds;
  turnLengthMinutes?: number;
  equityPools?: Map<CurrencyCode, EquityMarketPool>;
  resolveSellTurn?: () => Promise<number>;
  resolveSellRates?: () => Promise<Map<CurrencyCode, number>>;
  openBids?: ShareOrder[];
  pickedStocksAccepted?: boolean;
};

export async function executeFundTargetFloatTrades(
  db: Db,
  fund: IndexFund,
  corps: EligibleCorpRow[],
  exchangeRates: Partial<Record<string, number>>,
  capRemainingByCorpId: Map<string, number>,
  currentTurn: number,
  /** Pass-level reads shared by every fund, loaded once instead of once per fund. */
  shared?: FundRebalanceReads
): Promise<{
  buys: number;
  sells: number;
  plan: ReturnType<typeof planFundTargetRebalance>;
} | null> {
  if (
    fund.mandate?.mode === "picked_stocks" &&
    !(shared?.pickedStocksAccepted ?? (await bankFundAcceptsSubscriptions(db, fund)))
  )
    return null;
  const bondPrincipalAnchor =
    shared?.bondPrincipalAnchor ?? (await sumFundBondHoldingsValueAnchor(db, fund, exchangeRates));
  const plan = planFundTargetRebalance({
    fund,
    corps,
    exchangeRates,
    bondPrincipalAnchor,
    capRemainingByCorpId,
  });

  let sells = 0;
  const audit =
    plan.sells.length + plan.buys.length > 0
      ? (shared?.audit ?? (await loadFloatAuditContext(db)))
      : undefined;
  const pools =
    plan.sells.length + plan.buys.length > 0
      ? (shared?.equityPools ?? (await loadEquityPoolsByCurrency(db)))
      : undefined;
  const sellInputs =
    plan.sells.length > 0
      ? await Promise.all([
          shared?.resolveSellRates ? shared.resolveSellRates() : loadFxRatesByCurrency(db),
          shared?.resolveSellTurn ? shared.resolveSellTurn() : getCurrentTurn(db),
        ])
      : undefined;
  for (const leg of plan.sells) {
    const res = await sellFundHoldingShares(db, fund, leg.corporationId, leg.shares, {
      note: "Rebalance: trim overweight",
      fxByCurrency: sellInputs?.[0],
      turn: sellInputs?.[1],
      audit,
      pools,
    });
    if (res.sharesSold > 0) {
      sells++;
      // A settled sale advances the fund generation and fences this plan's remaining sales.
      break;
    }
  }

  const corpMap = new Map(corps.map((c) => [c._id.toString(), c]));
  // Quotes share pool and audit inputs. The fund's buys settle as one recoverable
  // batch (see executeFundShareBuys); each trade keeps its own durable receipts.
  const buyFund = sells > 0 ? ((await getFundById(db, fund._id)) ?? fund) : fund;
  const buyBatch: FundShareBuyBatch = { pools, audit };
  const buyLegs = plan.buys.flatMap((leg) => {
    const corp = corpMap.get(leg.corporationId.toString());
    return corp ? [{ corp, shares: leg.shares, referencePriceAnchor: leg.sharePriceAnchor }] : [];
  });
  const { buys } = await executeFundShareBuys(db, buyFund, buyLegs, currentTurn, buyBatch);
  return { buys, sells, plan };
}

export type TargetQuoteStage = {
  fund: IndexFund;
  plan: ReturnType<typeof planFundTargetRebalance>;
  shared?: FundRebalanceReads;
};

export async function executeFundTargetFloatPass(
  db: Db,
  funds: IndexFund[],
  corps: EligibleCorpRow[],
  exchangeRates: Partial<Record<string, number>>,
  capRemaining: Map<string, number>,
  turn: number,
  readsFor: (fund: IndexFund) => FundRebalanceReads,
  report: { result: FundCronResult; dirtyFunds: Set<string> }
): Promise<TargetQuoteStage[]> {
  const { result, dirtyFunds } = report;
  const byId = new Map(corps.map((corp) => [String(corp._id), corp]));
  const stages = funds.map((fund) => {
    const ids = [...fund.holdings, ...fund.targetConstituents].map(({ corporationId }) =>
      String(corporationId)
    );
    const currencies = new Set(
      ids.flatMap((id) => {
        const corp = byId.get(id);
        return corp ? [equityPoolCurrency(corp)] : [];
      })
    );
    return {
      fund,
      shared: readsFor(fund),
      keys: [
        ...ids.map((id) => `corporations:${id}`),
        ...[...currencies].map((code) => `equityPools:${code}`),
      ],
      currency: currencies.size === 1 ? [...currencies][0] : undefined,
    };
  });
  const groups: (typeof stages)[] = [];
  for (const stage of stages) {
    const group = groups.at(-1);
    if (stage.currency && group?.[0]?.currency === stage.currency && group.length < 8)
      group.push(stage);
    else groups.push([stage]);
  }
  const locks = new KeyedQueue();
  const quotes = new Map<string, TargetQuoteStage>();
  const record = (
    { fund, shared }: (typeof stages)[number],
    float: {
      buys: number;
      sells: number;
      plan: TargetQuoteStage["plan"];
    }
  ) => {
    result.floatPurchases += float.buys;
    if (float.buys || float.sells) dirtyFunds.add(String(fund._id));
    quotes.set(String(fund._id), { fund, plan: float.plan, shared });
  };
  const settleOne = async (stage: (typeof stages)[number]) => {
    const { fund, shared } = stage;
    try {
      const float = await executeFundTargetFloatTrades(
        db,
        fund,
        corps,
        exchangeRates,
        capRemaining,
        turn,
        shared
      );
      if (float) record(stage, float);
    } catch (error) {
      dirtyFunds.add(String(fund._id));
      result.errors.push(
        `Fund ${fund.slug} rebalance: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };
  const settleWave = async (group: typeof stages) => {
    const { equityPools, audit } = group[0]!.shared;
    if (
      group.length < 2 ||
      !equityPools ||
      !audit ||
      group.some(
        ({ fund, shared }) =>
          fund.mandate?.mode === "picked_stocks" || shared.bondPrincipalAnchor === undefined
      )
    )
      return false;
    const tentative = new Map(capRemaining);
    const plans = group.map(({ fund, shared }) =>
      planFundTargetRebalance({
        fund,
        corps,
        exchangeRates,
        bondPrincipalAnchor: shared.bondPrincipalAnchor!,
        capRemainingByCorpId: tentative,
      })
    );
    if (plans.some(({ buys, sells }) => !buys.length || sells.length > 0)) return false;
    const requests = group.map(({ fund }, index) => ({
      fund,
      legs: plans[index]!.buys.flatMap(({ corporationId, shares, sharePriceAnchor }) => {
        const corp = byId.get(String(corporationId));
        return corp ? [{ corp, shares, referencePriceAnchor: sharePriceAnchor }] : [];
      }),
    }));
    const counts = await executeFundFloatBuyWave(db, requests, turn, equityPools, audit);
    if (!counts) return false;
    group.forEach((stage, index) => {
      const plan = plans[index]!;
      for (const { corporationId } of plan.buys) {
        const id = String(corporationId);
        capRemaining.set(id, tentative.get(id)!);
      }
      record(stage, { buys: counts[index]!, sells: 0, plan });
    });
    return true;
  };
  await runInLanes(groups, 4, (group) =>
    locks.run(
      group.flatMap(({ keys }) => keys),
      async () => {
        try {
          if (await settleWave(group)) return;
        } catch (error) {
          for (const { fund } of group) {
            dirtyFunds.add(String(fund._id));
            result.errors.push(
              `Fund ${fund.slug} rebalance: ${error instanceof Error ? error.message : String(error)}`
            );
          }
          return;
        }
        for (const stage of group) await settleOne(stage);
      }
    )
  );
  return funds.flatMap((fund) => {
    const quote = quotes.get(String(fund._id));
    return quote ? [quote] : [];
  });
}

function staleTargetBidIds(fund: IndexFund, openBids: ShareOrder[], now: number): ObjectId[] {
  const inBasket = new Set(fund.targetConstituents.map((target) => String(target.corporationId)));
  return openBids
    .filter(
      (order) =>
        !inBasket.has(String(order.corporationId)) ||
        Math.floor((now - order.createdAt.getTime()) / MS_PER_TURN) >= INDEX_FUND_BID_MAX_OPEN_TURNS
    )
    .map((order) => order._id);
}

function buildTargetBids(
  { fund, plan, shared }: TargetQuoteStage,
  corpMap: ReadonlyMap<string, EligibleCorpRow>,
  fxByCurrency: Map<CurrencyCode, number>,
  openBids: ShareOrder[],
  cancelledIds: ObjectId[],
  turn: number
): PlaceFundShareBuyOrderInput[] {
  if (fund.mandate?.mode === "picked_stocks") return [];
  const cancelled = new Set(cancelledIds.map(String));
  const openBidCorpIds = new Set(
    openBids
      .filter((order) => !cancelled.has(String(order._id)))
      .map((order) => String(order.corporationId))
  );
  return plan.bids.flatMap((leg) => {
    const id = String(leg.corporationId);
    const corp = corpMap.get(id);
    return !corp || openBidCorpIds.has(id)
      ? []
      : [
          {
            fund,
            corp,
            shares: leg.shares,
            limitPriceLocal: fundBidLimitPriceLocal(resolveShareExecutionPrice(corp)),
            fxRate: fxRateForCorpFromMap(corp, fxByCurrency),
            turn,
            verifiedNotPickedStocks: true,
            thresholds: shared?.txThresholds,
            turnLengthMinutes: shared?.turnLengthMinutes,
          },
        ];
  });
}

export function fundFxRateMap(
  exchangeRates: Partial<Record<string, number>>
): Map<CurrencyCode, number> {
  return new Map(
    Object.entries(exchangeRates).flatMap(([code, rate]) =>
      typeof rate === "number" && rate > 0 ? [[code as CurrencyCode, rate] as const] : []
    )
  );
}

function logRebalanceError(message: string, err: unknown): void {
  logger.error("fundCronRebalance", message, err);
}

async function cancelTargetBids(
  db: Db,
  fund: IndexFund,
  cancelIds: ObjectId[],
  turn: number,
  shared?: FundRebalanceReads
): Promise<ObjectId[]> {
  if (!cancelIds.length) return [];
  try {
    await cancelFundShareOrdersBatch(db, fund, cancelIds, turn, {
      ledgerSink: [],
      thresholds: shared?.txThresholds,
      turnLengthMinutes: shared?.turnLengthMinutes,
    });
    return cancelIds;
  } catch (err) {
    logRebalanceError(`[IndexFund] Failed to cancel stale/off-basket bids for ${fund._id}:`, err);
    return [];
  }
}

async function placeTargetBids(
  db: Db,
  fund: IndexFund,
  bids: PlaceFundShareBuyOrderInput[]
): Promise<number> {
  if (bids.length > 1) {
    const batch = await placeFundQuotesBatch(
      db,
      fund,
      bids.map((bid) => ({ bid })),
      new Map(),
      { sequentialCashDebits: true }
    );
    if (batch) return batch.results.filter(({ bid }) => bid?.ok).length;
  }
  let placed = 0;
  for (const bid of bids) {
    try {
      if ((await placeFundShareBuyOrder(db, bid)).ok) placed++;
    } catch (err) {
      logRebalanceError(`[IndexFund] Failed to place bid for corp ${bid.corp._id}:`, err);
    }
  }
  return placed;
}

export async function finalizeFundTargetQuotes(
  db: Db,
  fund: IndexFund,
  corps: EligibleCorpRow[],
  exchangeRates: Partial<Record<string, number>>,
  plan: ReturnType<typeof planFundTargetRebalance>,
  currentTurn: number,
  shared?: FundRebalanceReads
): Promise<{ bidsPlaced: number; bidsCancelled: number }> {
  const openBids =
    shared?.openBids ??
    (await shareOrdersCollection(db)
      .find(
        { placerFundId: fund._id, type: "buy", status: "open" },
        { projection: { placerFundId: 1, corporationId: 1, createdAt: 1, escrowAnchor: 1 } }
      )
      .toArray());
  const cancelled = await cancelTargetBids(
    db,
    fund,
    staleTargetBidIds(fund, openBids, Date.now()),
    currentTurn,
    shared
  );
  const bids = buildTargetBids(
    { fund, plan, shared },
    new Map(corps.map((corp) => [String(corp._id), corp])),
    fundFxRateMap(exchangeRates),
    openBids,
    cancelled,
    currentTurn
  );
  return { bidsPlaced: await placeTargetBids(db, fund, bids), bidsCancelled: cancelled.length };
}

async function runDisjointFundQuoteChunks<
  T extends {
    fundId: ObjectId;
    bids: readonly PlaceFundShareBuyOrderInput[];
  },
>(groups: T[], size: number, task: (chunk: T[]) => Promise<void>) {
  const chunks = Array.from({ length: Math.ceil(groups.length / size) }, (_, index) =>
    groups.slice(index * size, (index + 1) * size)
  );
  const locks = new KeyedQueue();
  await runInLanes(chunks, 4, (chunk) => {
    const keys = chunk.flatMap(({ fundId, bids }) => [
      `fund:${fundId}`,
      ...bids.map(({ corp }) => `corporation:${corp._id}`),
    ]);
    return locks.run(keys, () => task(chunk));
  });
}

export async function settleFundTargetQuoteStages(
  db: Db,
  stages: readonly TargetQuoteStage[],
  corps: EligibleCorpRow[],
  exchangeRates: Partial<Record<string, number>>,
  turn: number,
  errors: string[],
  dirtyFunds: Set<string>
): Promise<void> {
  if (!stages.length) return;
  const needsOpenBids = stages.filter(({ shared }) => !shared?.openBids);
  const loadedBids = await loadOpenBuyBidsByFundId(
    db,
    needsOpenBids.map(({ fund }) => fund._id)
  );
  const now = Date.now();
  const corpMap = new Map(corps.map((corp) => [String(corp._id), corp]));
  const ratesByCurrency = fundFxRateMap(exchangeRates);
  const audit = {
    thresholds: stages[0].shared?.txThresholds,
    turnLengthMinutes: stages[0].shared?.turnLengthMinutes,
    ratesByCurrency,
  };
  const quotes = stages.map((stage) => {
    const openBids = stage.shared?.openBids ?? loadedBids.get(String(stage.fund._id)) ?? [];
    return { stage, openBids, orderIds: staleTargetBidIds(stage.fund, openBids, now) };
  });
  const cancelledByFund = new Map<string, ObjectId[]>();
  const cancellations = quotes.filter(({ orderIds }) => orderIds.length);
  const chunkSize = 32;
  const cancelChunks = Array.from(
    { length: Math.ceil(cancellations.length / chunkSize) },
    (_, index) => cancellations.slice(index * chunkSize, (index + 1) * chunkSize)
  );
  await runInLanes(cancelChunks, 4, async (chunk) => {
    const groups = chunk.map(({ stage, orderIds }) => ({ fund: stage.fund, orderIds }));
    let cancelled = false;
    try {
      cancelled = await cancelFacilityQuoteChunk(db, groups, turn, audit);
    } catch (err) {
      logRebalanceError("[IndexFund] Failed to cancel target bid chunk:", err);
    }
    for (const {
      stage: { fund, shared },
      orderIds,
    } of chunk) {
      // A retry only claims open orders, so a committed cancellation cannot refund twice.
      const ids = cancelled ? orderIds : await cancelTargetBids(db, fund, orderIds, turn, shared);
      cancelledByFund.set(String(fund._id), ids);
      dirtyFunds.add(String(fund._id));
    }
  });

  const placements = quotes.flatMap(({ stage, openBids }) => {
    const { fund } = stage;
    try {
      const bids = buildTargetBids(
        stage,
        corpMap,
        ratesByCurrency,
        openBids,
        cancelledByFund.get(String(fund._id)) ?? [],
        turn
      );
      return bids.length
        ? [{ fund, fundId: fund._id, bids, placements: bids.map((bid) => ({ bid })) }]
        : [];
    } catch (err) {
      errors.push(
        `Fund ${fund.slug} rebalance: ${err instanceof Error ? err.message : String(err)}`
      );
      return [];
    }
  });
  await runDisjointFundQuoteChunks(placements, chunkSize, async (chunk) => {
    try {
      const settled = await placeFacilityQuoteChunk(db, chunk, {
        ...audit,
        sequentialCashDebits: true,
      });
      if (settled) {
        settled.forEach((rows, i) => {
          if (rows.some(({ bid }) => bid?.ok)) dirtyFunds.add(String(chunk[i].fundId));
        });
        return;
      }
    } catch (err) {
      for (const { fund } of chunk) {
        dirtyFunds.add(String(fund._id));
        errors.push(
          `Fund ${fund.slug} rebalance: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      return;
    }
    for (const { fund, bids } of chunk) {
      dirtyFunds.add(String(fund._id));
      try {
        await placeTargetBids(db, fund, bids);
      } catch (err) {
        errors.push(
          `Fund ${fund.slug} rebalance: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  });
}

export async function rebalanceFundToTarget(
  db: Db,
  fund: IndexFund,
  corps: EligibleCorpRow[],
  exchangeRates: Partial<Record<string, number>>,
  capRemainingByCorpId: Map<string, number>,
  currentTurn: number,
  shared?: FundRebalanceReads
): Promise<{ buys: number; sells: number; bidsPlaced: number; bidsCancelled: number }> {
  const float = await executeFundTargetFloatTrades(
    db,
    fund,
    corps,
    exchangeRates,
    capRemainingByCorpId,
    currentTurn,
    shared
  );
  if (!float) return { buys: 0, sells: 0, bidsPlaced: 0, bidsCancelled: 0 };
  const quotes = await finalizeFundTargetQuotes(
    db,
    fund,
    corps,
    exchangeRates,
    float.plan,
    currentTurn,
    shared
  );
  return { buys: float.buys, sells: float.sells, ...quotes };
}

// ── Pass 2: Rebalance constituents (financial-day boundaries) ──────────

export async function rebalanceConstituents(
  db: Db,
  fund: IndexFund,
  corps: IndexFundCandidate[],
  exchangeRates: Partial<Record<string, number>>,
  _currentTurn: number,
  /** A7 part 2: corporations holding a committee waiver this turn. */
  waivedIds?: Set<string>,
  /** When given, the rebalance record is appended here for one bulk insert by the caller. */
  txSink?: Omit<IndexFundTransaction, "_id">[],
  /** Optional batch sinks and preloaded eligibility for the cron pass. */
  batch?: {
    constituentWriteSink?: AnyBulkWriteOperation<IndexFund>[];
    pickedStocksAccepted?: boolean;
    updatedFundSink?: Map<string, IndexFund>;
  }
): Promise<RebalanceOutcome> {
  const definition = resolveFundMandate(fund);
  if (
    definition.mode === "picked_stocks" &&
    !(batch?.pickedStocksAccepted ?? (await bankFundAcceptsSubscriptions(db, fund)))
  )
    return NO_REBALANCE;
  if (definition.kind === "bond") return NO_REBALANCE;
  const removed = findRemovedConstituentHoldings({ ...fund, ...definition }, corps);
  let writeOff = { writtenOffCount: 0, writtenOffValueAnchor: 0, unsellableCount: 0 };
  if (removed.length > 0) {
    const removalValue = computeHoldingsValueAnchor({ holdings: removed });
    if (removalValue > 0) {
      await sellFundHoldingsForRedemptionCash(db, fund, removalValue, {
        note: "Constituent removal",
        corporationIds: removed.map((h) => h.corporationId),
      });
    }

    fund = (await getFundById(db, fund._id)) ?? fund;

    // The sale cannot touch a holding whose corporation is gone: there is no
    // document to price and no counterparty to sell to, so it returns quietly
    // and the position stays in the book at its last mark. Left alone it is
    // re-flagged and re-refused every rebalance forever, inflating NAV by
    // exactly the value of every corp that has ever died under this fund.
    const wo = await writeOffDeadConstituentHoldings(db, fund, removed);
    writeOff = wo;
    if (wo.writtenOffCount > 0) fund = (await getFundById(db, fund._id)) ?? fund;
  }

  if (definition.mode === "picked_stocks") {
    const targets = definition.stocks.flatMap((stock) => {
      const corp = corps.find(
        (c) =>
          String(c._id) === stock.corporationId &&
          c.countryId === definition.countryId &&
          (c.liquidCapital ?? 0) >= 0
      );
      return corp
        ? [
            {
              corporationId: corp._id,
              targetWeight: stock.weightBps / 10000,
              marketCapAnchor: corp.sharePrice * corp.totalShares,
            },
          ]
        : [];
    });
    const now = new Date();
    const updatedFields = {
      targetConstituents: targets,
      lastRebalancedAt: now,
      listingFailureStreaks: [] as NonNullable<IndexFund["listingFailureStreaks"]>,
      mandate: definition,
      updatedAt: now,
    };
    if (batch?.constituentWriteSink) {
      batch.constituentWriteSink.push({
        updateOne: { filter: { _id: fund._id }, update: { $set: updatedFields } },
      });
    } else {
      await updateFundConstituents(db, fund._id, targets, now, [], definition);
    }
    batch?.updatedFundSink?.set(fund._id.toString(), { ...fund, ...updatedFields });
    return { ...NO_REBALANCE, rebalanced: true };
  }

  // A7 listing standards: an incumbent gets a grace period before it is sold,
  // so noise around the bar does not churn the position every turn. Incumbency
  // is "targeted OR held" - a corp mid-purchase is already the fund's problem.
  const incumbentIds = new Set<string>([
    ...fund.targetConstituents.map((t) => t.corporationId.toString()),
    ...fund.holdings.filter((h) => h.shares > 0).map((h) => h.corporationId.toString()),
  ]);
  const priorStreaks = new Map(
    (fund.listingFailureStreaks ?? []).map((s) => [
      s.corporationId.toString(),
      s.consecutiveFailures,
    ])
  );

  const targets = buildIndexFundTargetConstituents({
    corporations: corps,
    definition: {
      scope: definition.scope,
      kind: definition.kind,
      countryId: definition.countryId,
      sectorType: definition.sectorType,
      topN: definition.topN,
      anchorCurrencyCode: definition.anchorCurrencyCode,
    },
    exchangeRates,
    retention: { incumbentIds, priorStreaks, waivedIds },
  });

  const targetConstituents: IndexFundTargetConstituent[] = targets.constituents.map((t) => ({
    corporationId: t.corporationId,
    targetWeight: t.targetWeight,
    marketCapAnchor: t.marketCapAnchor,
  }));

  // Only carry streaks for corporations still in this index's candidate pool.
  // A corp that left the mandate entirely (relisted abroad, went private) is not
  // failing a standard, so keeping a stale count would drop it on re-entry.
  const listingFailureStreaks: NonNullable<IndexFund["listingFailureStreaks"]> =
    targets.streaks.map((s) => ({
      corporationId: new ObjectId(s.corporationId),
      consecutiveFailures: s.consecutiveFailures,
      failures: s.failures,
    }));

  const now = new Date();
  const updatedFields = {
    targetConstituents,
    lastRebalancedAt: now,
    listingFailureStreaks,
    mandate: definition,
    updatedAt: now,
  };
  if (batch?.constituentWriteSink) {
    batch.constituentWriteSink.push({
      updateOne: { filter: { _id: fund._id }, update: { $set: updatedFields } },
    });
  } else {
    await updateFundConstituents(
      db,
      fund._id,
      targetConstituents,
      now,
      listingFailureStreaks,
      definition
    );
  }
  fund = { ...fund, ...updatedFields };

  // Divest what ran out of grace. `findRemovedConstituentHoldings` cannot see
  // these: a delisted corp is still mechanically eligible, so without this it
  // would sit in the book forever, out of the target and never sold.
  if (targets.droppedIds.length > 0) {
    const dropped = new Set(targets.droppedIds);
    const delistedHoldings = fund.holdings.filter(
      (h) => dropped.has(h.corporationId.toString()) && h.shares > 0
    );
    const delistedValue = computeHoldingsValueAnchor({ holdings: delistedHoldings });
    if (delistedValue > 0) {
      // Name the standard that was missed. "Delisted" with no reason gives a
      // holder nothing to check the fund's judgement against.
      const reasons = Array.from(
        new Set(
          targets.streaks
            .filter((s) => dropped.has(s.corporationId))
            .flatMap((s) => s.failures.map(describeFailure))
        )
      );
      await sellFundHoldingsForRedemptionCash(db, fund, delistedValue, {
        note: `Delisted for failing listing standards. ${reasons.join(" ")}`.trim(),
        corporationIds: delistedHoldings.map((h) => h.corporationId),
      });
      const reloaded = await getFundById(db, fund._id);
      if (reloaded) fund = { ...reloaded, ...updatedFields };
    }
  }

  batch?.updatedFundSink?.set(fund._id.toString(), fund);

  const rebalanceRecord: Omit<IndexFundTransaction, "_id"> = {
    fundId: fund._id,
    kind: "rebalance",
    navAnchor: fund.quotedNav,
    amountAnchor: 0,
    note: `Rebalanced: ${targetConstituents.length} constituents`,
    createdAt: new Date(),
  };
  if (txSink) txSink.push(rebalanceRecord);
  else await insertFundTransaction(db, rebalanceRecord);

  return {
    rebalanced: true,
    writtenOffCount: writeOff.writtenOffCount,
    writtenOffValueAnchor: writeOff.writtenOffValueAnchor,
    unsellableCount: writeOff.unsellableCount,
  };
}

// ── Pass 3c: Process queued redemptions ───────────────────────────────

// ── Main engine ───────────────────────────────────────────────────────

export async function resolveListingWaivers(
  db: Db,
  turn: number,
  errors: string[]
): Promise<Set<string>> {
  const [resolved, waivers] = await Promise.allSettled([
    resolveDueListingPetitions(db, turn),
    loadActiveWaiverIds(db, turn),
  ]);
  if (resolved.status === "rejected") {
    const error = resolved.reason;
    errors.push(`Listing petitions: ${error instanceof Error ? error.message : String(error)}`);
  }
  // A grant can land after the initial read, including before a later petition fails.
  if (resolved.status === "rejected" || (resolved.value?.granted ?? 0) > 0)
    return loadActiveWaiverIds(db, turn);
  if (waivers.status === "rejected") throw waivers.reason;
  return waivers.value;
}

export type NavPreparation =
  | {
      kind: "ready";
      fund: IndexFund;
      bondPrincipalAnchor: number;
      queuedUnits: number;
      warning?: string;
      navUpdate: FundNavUpdate;
      markedHoldings?: IndexFund["holdings"];
      statusChange?: { status: IndexFund["status"]; reason?: IndexFund["pauseReason"] };
    }
  | { kind: "collapsed"; error: string }
  | { kind: "error"; error: string };

/** Persist NAV updates for Pass 1a funds via unordered bulkWrite with per-fund fallback. */
export async function publishReadyFundNavs(
  db: Db,
  prepared: NavPreparation[]
): Promise<NavPreparation[]> {
  const ready = prepared.flatMap((p) => (p.kind === "ready" ? [p] : []));
  if (ready.length === 0) return prepared;
  const failed = new Map<string, string>();
  try {
    if (ready.some((p) => p.markedHoldings)) {
      const now = new Date();
      await indexFundsCollection<IndexFund>(db).bulkWrite(
        ready.map((p) => ({
          updateOne: {
            filter: { _id: p.fund._id },
            update: {
              $set: {
                quotedNav: p.navUpdate.quotedNav,
                backingRatio: p.navUpdate.backingRatio,
                updatedAt: now,
                ...(p.markedHoldings ? { holdings: p.markedHoldings } : {}),
              },
            },
          },
        })),
        { ordered: false }
      );
    } else {
      await updateFundNavsBulk(
        db,
        ready.map((p) => ({ fundId: p.fund._id, update: p.navUpdate }))
      );
    }
  } catch {
    await Promise.all(
      ready.map(async (p) => {
        try {
          if (p.markedHoldings) {
            await updateFundHoldings(db, p.fund._id, p.markedHoldings);
          }
          await updateFundNav(db, p.fund._id, p.navUpdate);
        } catch (err) {
          failed.set(p.fund._id.toString(), err instanceof Error ? err.message : String(err));
        }
      })
    );
  }
  const statusFailed = new Map<string, string>();
  await Promise.all(
    ready.map(async (p) => {
      if (!p.statusChange || failed.has(p.fund._id.toString())) return;
      try {
        if (p.statusChange.reason) {
          await setFundStatus(db, p.fund._id, p.statusChange.status, p.statusChange.reason);
        } else {
          await setFundStatus(db, p.fund._id, p.statusChange.status);
        }
      } catch (err) {
        statusFailed.set(p.fund._id.toString(), err instanceof Error ? err.message : String(err));
      }
    })
  );
  return prepared.map((p): NavPreparation => {
    if (p.kind !== "ready") return p;
    const id = p.fund._id.toString();
    const message = failed.get(id) ?? statusFailed.get(id);
    return message === undefined ? p : { kind: "error", error: `Fund ${p.fund.slug}: ${message}` };
  });
}

export async function refreshFeeBondPrincipal(
  db: Db,
  funds: IndexFund[],
  rates: Partial<Record<string, number>>,
  preloaded: ReadonlyMap<string, number>,
  changed: ReadonlySet<string>
) {
  const reprice = funds.filter(
    (fund) =>
      fund.sponsorCorporationId &&
      fund.expenseRatioAnnual &&
      (changed.has(String(fund._id)) || !preloaded.has(String(fund._id)))
  );
  if (!reprice.length) return preloaded;
  const fresh = await sumFundBondHoldingsByFundId(db, reprice, rates);
  const merged = new Map(preloaded);
  for (const fund of reprice) merged.set(String(fund._id), fresh.get(String(fund._id)) ?? 0);
  return merged;
}
