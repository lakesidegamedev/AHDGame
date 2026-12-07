import { bankFundAcceptsSubscriptions } from "./managerEligibility";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import { loadFloatAuditContext, type FloatAuditContext } from "./fundFloatTradePlan";
import { executeFundShareBuys, type FundShareBuyBatch } from "./fundFloatBuyExecution";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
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
  insertFundTransaction,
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
import { sumFundBondHoldingsValueAnchor } from "@/lib/bonds/fundBondHoldings";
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
  placeFundQuotesBatch,
  type PlaceFundShareBuyOrderInput,
} from "@/lib/indexFunds/fundShareOrders";
import {
  fundBidLimitPriceLocal,
  INDEX_FUND_BID_MAX_OPEN_TURNS,
} from "@/lib/indexFunds/fundBidPolicy";
import { type CurrencyCode } from "@/lib/constants/currencies";
import { loadEquityPoolsByCurrency } from "@/lib/equities/marketPool";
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
export const INDEX_FUND_NAV_CONCURRENCY = 8;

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
  if (fund.mandate?.mode === "picked_stocks" && !(await bankFundAcceptsSubscriptions(db, fund)))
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

export async function finalizeFundTargetQuotes(
  db: Db,
  fund: IndexFund,
  corps: EligibleCorpRow[],
  exchangeRates: Partial<Record<string, number>>,
  plan: ReturnType<typeof planFundTargetRebalance>,
  currentTurn: number,
  shared?: FundRebalanceReads
): Promise<{ bidsPlaced: number; bidsCancelled: number }> {
  const corpMap = new Map(corps.map((c) => [c._id.toString(), c]));
  // Place/refresh standing premium bids for residual deficit not satisfiable from float.
  let bidsPlaced = 0;
  let bidsCancelled = 0;

  // Build the canonical in-basket set from targetConstituents (not from plan.bids,
  // which only contains corps with a residual deficit this turn and would wrongly
  // classify float-covered in-basket corps as off-basket).
  const inBasketIds = new Set(fund.targetConstituents.map((t) => t.corporationId.toString()));

  // Cancel stale or off-basket open bids for this fund before placing new ones.
  const allOpenFundBids =
    shared?.openBids ??
    (await shareOrdersCollection(db)
      .find({ placerFundId: fund._id, type: "buy", status: "open" })
      .toArray());

  const now = Date.now();
  const cancelledBidIds = new Set<string>();
  const cancelIds: ObjectId[] = [];
  for (const order of allOpenFundBids) {
    const ageInTurns = Math.floor((now - order.createdAt.getTime()) / MS_PER_TURN);
    const corpIdStr = order.corporationId.toString();
    const isOffBasket = !inBasketIds.has(corpIdStr);
    const isStale = ageInTurns >= INDEX_FUND_BID_MAX_OPEN_TURNS;

    if (isOffBasket || isStale) {
      cancelIds.push(order._id);
    }
  }
  if (cancelIds.length) {
    try {
      await cancelFundShareOrdersBatch(db, fund, cancelIds, currentTurn, {
        ledgerSink: [],
        thresholds: shared?.txThresholds,
        turnLengthMinutes: shared?.turnLengthMinutes,
      });
      for (const id of cancelIds) cancelledBidIds.add(String(id));
      bidsCancelled = cancelIds.length;
    } catch (err) {
      console.error(
        `[IndexFund] Failed to cancel stale/off-basket bids for ${fund._id}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  // A4 perf: one FX map for the whole bid loop instead of a findOne per bid.
  // `getCorpFxRate` hits `exchangeRates` (plus an era-fallback read) every call,
  // and its own doc says to prefer the batch form inside loops. The cron already
  // loaded the whole rate table once at the top of the run, so a per-bid query
  // was re-reading data we were holding. At 50 constituents across every active
  // fund that is hundreds of round trips a turn for a table that cannot change
  // mid-pass.
  const fxByCurrency = new Map<CurrencyCode, number>(
    Object.entries(exchangeRates)
      .filter(([, rate]) => typeof rate === "number" && rate > 0)
      .map(([code, rate]) => [code as CurrencyCode, rate as number])
  );

  // Corps that still have an open bid after the cancellations above (to avoid
  // stacking). Nothing else touches this fund's own bids inside the pass, so
  // the first read minus what was cancelled is the second read.
  const openBidCorpIds = new Set(
    allOpenFundBids
      .filter((order) => !cancelledBidIds.has(order._id.toString()))
      .map((order) => order.corporationId.toString())
  );

  const bids: PlaceFundShareBuyOrderInput[] = [];
  for (const leg of fund.mandate?.mode === "picked_stocks" ? [] : plan.bids) {
    const corpId = String(leg.corporationId);
    if (openBidCorpIds.has(corpId)) continue;
    const corp = corpMap.get(corpId);
    if (!corp) continue;
    bids.push({
      fund,
      corp,
      shares: leg.shares,
      limitPriceLocal: fundBidLimitPriceLocal(resolveShareExecutionPrice(corp)),
      fxRate: fxRateForCorpFromMap(corp, fxByCurrency),
      turn: currentTurn,
      verifiedNotPickedStocks: true,
      thresholds: shared?.txThresholds,
      turnLengthMinutes: shared?.turnLengthMinutes,
    });
  }

  if (bids.length > 1) {
    const batch = await placeFundQuotesBatch(
      db,
      fund,
      bids.map((bid) => ({ bid })),
      new Map(),
      { sequentialCashDebits: true }
    );
    if (batch) {
      bidsPlaced = batch.results.filter(({ bid }) => bid.ok).length;
      return { bidsPlaced, bidsCancelled };
    }
  }

  // A stale issuer or fund witness can reject the batch before it places any
  // order. The single-order path can still place each unaffected bid.
  for (const bid of bids) {
    const corpIdStr = bid.corp._id.toString();
    try {
      if ((await placeFundShareBuyOrder(db, bid)).ok) bidsPlaced++;
    } catch (err) {
      console.error(
        `[IndexFund] Failed to place bid for corp ${corpIdStr}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  return { bidsPlaced, bidsCancelled };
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
  txSink?: Omit<IndexFundTransaction, "_id">[]
): Promise<RebalanceOutcome> {
  const definition = resolveFundMandate(fund);
  if (definition.mode === "picked_stocks" && !(await bankFundAcceptsSubscriptions(db, fund)))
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
    await updateFundConstituents(db, fund._id, targets, new Date(), [], definition);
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

  await updateFundConstituents(
    db,
    fund._id,
    targetConstituents,
    new Date(),
    listingFailureStreaks,
    definition
  );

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
      fund = (await getFundById(db, fund._id)) ?? fund;
    }
  }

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
