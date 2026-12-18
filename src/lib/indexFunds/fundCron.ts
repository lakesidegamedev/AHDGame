import { refreshFeeBondPrincipal } from "./fundCronRebalance";
import { createQueuedPayoutWave } from "./queuedPayoutWave";
import { KeyedQueue, runInLanes } from "@/lib/turn/settlementLanes";
import { settleBankFundSubscriptions } from "./subscriptions";
/**
 * Index Fund Cron Engine
 *
 * Runs once per game turn:
 *   Pass 1: mark holdings to market, recompute NAV, deploy bond reserve.
 *   Pass 2: recompute target constituents (financial-day cadence, or first init).
 *   Pass 3: two-sided rebalance toward those weights.
 *   Pass 3b: cross-fund rebalancing (same cadence as Pass 2).
 *   Pass 3c: process queued redemptions and snapshot NAV.
 *   Step 6: invest the due NPP cohort's accumulated budget.
 *   Step 7: sponsored expense fees and wind-down.
 *
 * The HTTP
 * route `/api/cron/index-fund` is a manual/debug entry point and is not
 * registered in `src/lib/cron.ts`.
 */

import { withBondPoolLedgerSnapshot } from "@/lib/bonds/marketPoolLedger";
import { recoverAllQueuedPayouts, loadQueuedPayoutAuditContext } from "./queuedPayoutSettlement";
import { recoverAllFundFloatSettlements } from "./fundFloatSettlement";
import { type FloatAuditContext } from "./fundFloatTradePlan";
export { executeFundShareBuy, type FundShareBuyBatch } from "./fundFloatBuyExecution";
import {
  processQueuedRedemptions,
  prepareQueuedRedemptionPass,
  prepareUpfrontRedemptionLiquidity,
  publishFundSnapshots,
  type CronFundSnapshot,
  lazyRedemptionBondLiquidity,
  QUEUED_REDEMPTION_CLAIMS_PER_PASS,
} from "./processQueuedRedemptions";
export {
  processQueuedRedemptions,
  prepareQueuedRedemptionPass,
  QUEUED_REDEMPTION_CLAIMS_PER_PASS,
} from "./processQueuedRedemptions";
import {
  orderQueuedRedemptionFunds,
  queuedRedemptionClaimShare,
} from "./rules/queuedRedemptionRotation";
import { assertTransactionSupportAtBoot } from "@/lib/db/transactionSupport";
import { recordPhaseSubstep, substepMarker } from "@/lib/observability/phaseSubsteps";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { bankMayManageFunds } from "./sponsorship/rules/eligibility";
import type { IndexFund, IndexFundTransaction } from "@/lib/db/types/indexFund";
import { currentTurnPhase } from "@/lib/observability/mongoRoundTrips";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
import {
  deferTurnFinancialLog,
  flushTurnFinancialLog,
  stageTurnFinancialLog,
} from "@/lib/turn/bondTurnLedger";
import {
  listFundsByIds,
  listActiveFunds,
  listServiceableFunds,
  updateFundNav,
  updateFundNavsBulk,
  updateFundHoldings,
  type FundNavUpdate,
  setFundStatus,
  insertFundTransactionsBulk,
} from "@/lib/indexFunds/fundQueries";
import { calculateBackingRatio } from "@/lib/indexFunds/unitAccounting";
import { resolveShareExecutionPrice } from "@/lib/corporations/marketExecution";
import { computeHoldingsValueAnchor } from "@/lib/indexFunds/fundAllocation";
import {
  recomputeNav,
  refreshFundNavAfterBondDeployment,
  refreshFundNavsAfterBondDeployment,
  restoreFundCashBuffer,
  fundCashBufferShortfall,
  type BondDeploymentNavRefresh,
} from "./fundNav";
export { recomputeNav, refreshFundNavAfterBondDeployment, restoreFundCashBuffer } from "./fundNav";
import {
  deployBondReserveFromCash,
  planBondReserveDeployment,
  type PlannedFundBondPurchase,
  type DeployBondReserveResult,
} from "@/lib/indexFunds/fundBondReserve";
import {
  BondBatchGuardMiss,
  recordSettledBondPurchase,
  settleBondPurchasesAcrossFundsInTransaction,
} from "@/lib/bonds/purchaseBondUnitsForFund";
import { boundSession, unboundDb, withSessionDb } from "@/lib/db/sessionDb";
import { lazyFundBondCandidates } from "@/lib/bonds/fundBondCandidates";
import { loadBondPoolsByCurrency } from "@/lib/bonds/marketPool";
import type { BondMarketPool } from "@/lib/db/types/bondMarketPool";
import {
  domesticCoverageEnabled,
  ensureDomesticSovereignBondFunds,
} from "@/lib/indexFunds/domesticSovereignCoverage/ensure";
import {
  sumFundBondHoldingsByFundId,
  sumFundBondHoldingsValueAnchor,
} from "@/lib/bonds/fundBondHoldings";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
} from "@/lib/currency/corporationCapital";
import { calculateHourlyPublicFloatAbsorptionCap } from "@/lib/indexFunds/publicFloatAbsorption";
import {
  executeFundCrossRebalancing,
  planFundCrossRebalancing,
  type CrossRebalanceResult,
} from "@/lib/indexFunds/fundCrossRebalancing";
import { loadTxThresholds } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { type CurrencyCode } from "@/lib/constants/currencies";
import {
  loadOpenOrdersEscrowByFundId,
  loadQueuedRedemptionUnitsByFundId,
} from "@/lib/indexFunds/fundValuation";
import { refreshEquityLiquidityFacility } from "@/lib/indexFunds/equityLiquidityFacility";
import { boundedParallelMap } from "@/lib/indexFunds/boundedParallelMap";
import {
  INDEX_FUND_NAV_CONCURRENCY,
  loadIndexFundCandidateCorporations,
  loadOpenBuyBidsByFundId,
  loadExchangeRates,
  shouldRebalanceIndexFundConstituents,
  shouldRunCrossFundRebalancing,
  executeFundTargetFloatPass,
  settleFundTargetQuoteStages,
  fundFxRateMap,
  rebalanceConstituents,
  resolveListingWaivers,
  type FundRebalanceReads,
  type FundCronResult,
} from "./fundCronRebalance";
import { applyFundMarkToMarket, indexFundQuotesByCorpId } from "./fundCronMarkToMarket";
import { equityPoolCurrency, loadEquityPoolsByCurrency } from "@/lib/equities/marketPool";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import type { CorpQuoteRow } from "./fundRedemptionLiquidity";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { isStaggeredTurn } from "@/lib/turn/staggerPhase";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { emitTxBulk, type TxInput } from "@/lib/financialTxLog/emit";
import type { ShareOrder } from "@/lib/db/types/corporation";
import type { EquityMarketPool } from "@/lib/db/types/equityMarketPool";
import { workerConfig } from "@/lib/config/worker";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { isSingleplayer } from "@/lib/singleplayer";
export {
  INDEX_FUND_NAV_CONCURRENCY,
  shouldRebalanceIndexFundConstituents,
  shouldRunCrossFundRebalancing,
  rebalanceFundToTarget,
  rebalanceConstituents,
} from "./fundCronRebalance";
export type { FundCronResult, RebalanceOutcome } from "./fundCronRebalance";

// ── Types ─────────────────────────────────────────────────────────────

const REDEMPTION_FINALIZATION_LANES = 16;

type NavPreparation =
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

/**
 * Persist the NAV of every fund that finished Pass 1a. One unordered bulk write
 * replaces one update per fund; the stored fields are identical. If the batch
 * fails, every fund falls back to its own update so a single bad document only
 * turns its own fund into an error, as before. Status flips follow the NAV
 * write and stay per fund (they are rare).
 */
async function publishReadyFundNavs(db: Db, prepared: NavPreparation[]): Promise<NavPreparation[]> {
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

export interface IndexFundCronOptions {
  currentTurn?: number;
  heavyPassCadence?: "alternating" | "every-turn";
  /** Test seam: claim budget for the queued-redemption pass. */
  queuedRedemptionClaimsPerPass?: number;
  /** Explicit cohort interval for deterministic simulations. */
  nppCohortInterval?: number;
  nppBudgetMultiplier?: number;
  nppInvestingEnabled?: boolean;
  /** Allow command-count tests to exercise the per-order config reads. */
  reuseRebalanceReads?: boolean;
}

export function getIndexFundHeavyPasses(options?: IndexFundCronOptions) {
  const turn = options?.currentTurn ?? 0;
  const both = options?.heavyPassCadence === "every-turn" || turn <= 2;
  return {
    deployBondReserves: both || turn % 2 === 0,
    refreshEquityQuotes: both || turn % 2 === 1,
  };
}

export async function runIndexFundCron(
  db: Db,
  options?: IndexFundCronOptions
): Promise<FundCronResult> {
  return withBondPoolLedgerSnapshot(db, options?.currentTurn, () => runFundCron(db, options));
}

export async function runNppFundInvestingSubhour(db: Db, turn: number) {
  const { processNPPFundInvestments, NPP_FUND_INVESTMENT_INTERVAL } =
    await import("@/lib/indexFunds/nppInvesting");
  const result = await processNPPFundInvestments(db, {
    currentTurn: turn,
    budgetMultiplier: NPP_FUND_INVESTMENT_INTERVAL,
    cohortInterval: NPP_FUND_INVESTMENT_INTERVAL,
  });
  if (result.errors.length) throw new Error(result.errors.join("; "));
  return result;
}

async function refreshFundEquityLiquidityQuotes(input: {
  db: Db;
  turn: number;
  exchangeRates: Awaited<ReturnType<typeof loadExchangeRates>>;
  candidateCorps: Awaited<ReturnType<typeof loadIndexFundCandidateCorporations>>;
  bondDeployThresholds: Awaited<ReturnType<typeof loadTxThresholds>>;
  turnLengthMinutes: Awaited<ReturnType<typeof loadTurnLengthMinutes>>;
  equityLiquidityEnabled: boolean;
}): Promise<{ quotePairs: number; depthAnchor: number }> {
  const {
    db,
    exchangeRates,
    candidateCorps,
    bondDeployThresholds,
    turnLengthMinutes,
    equityLiquidityEnabled,
  } = input;
  const currentTurn = input.turn;
  const activeQuoteFunds = await listActiveFunds(db);
  const [quoteBondValueByFundId, currentQueuedUnits] = await Promise.all([
    sumFundBondHoldingsByFundId(db, activeQuoteFunds, exchangeRates),
    loadQueuedRedemptionUnitsByFundId(
      db,
      activeQuoteFunds.map((fund) => fund._id)
    ),
  ]);
  const openBidsByFundId = await loadOpenBuyBidsByFundId(
    db,
    activeQuoteFunds.flatMap((fund) =>
      fundCashBufferShortfall(fund, quoteBondValueByFundId.get(String(fund._id)) ?? 0) > 0.01
        ? [fund._id]
        : []
    )
  );
  const restoredFunds = await boundedParallelMap(activeQuoteFunds, 16, (fund) =>
    restoreFundCashBuffer(
      db,
      fund,
      quoteBondValueByFundId.get(String(fund._id)) ?? 0,
      exchangeRates,
      currentTurn,
      {
        openBids: openBidsByFundId.get(String(fund._id)) ?? [],
        thresholds: bondDeployThresholds,
        turnLengthMinutes,
      }
    )
  );
  const quoteFunds: IndexFund[] = [];
  restoredFunds.forEach((restored, index) => {
    const fundId = String(activeQuoteFunds[index]!._id);
    quoteBondValueByFundId.set(fundId, restored.bondPrincipalAnchor);
    if (!currentQueuedUnits.has(fundId)) quoteFunds.push(restored.fund);
  });
  const fxByCurrency = fundFxRateMap(exchangeRates);
  const quoteListings = candidateCorps.flatMap((corp) => {
    const referencePriceLocal = resolveShareExecutionPrice(corp);
    if (!Number.isFinite(referencePriceLocal) || referencePriceLocal <= 0) return [];
    const fxRate = fxRateForCorpFromMap(corp, fxByCurrency);
    const referencePriceAnchor = corpLiquidCapitalToAnchor(referencePriceLocal, corp, fxRate);
    if (!Number.isFinite(referencePriceAnchor) || referencePriceAnchor <= 0) return [];
    return [
      {
        corporationId: corp._id,
        referencePriceLocal,
        referencePriceAnchor,
        totalShares: corp.totalShares,
        fxRate,
        type: corp.type,
        secondaryType: corp.secondaryType,
        corporation: corp,
      },
    ];
  });
  const liquidity = await refreshEquityLiquidityFacility({
    db,
    turn: currentTurn,
    enabled: equityLiquidityEnabled,
    funds: quoteFunds,
    bondValueByFundId: quoteBondValueByFundId,
    listings: quoteListings,
    totalListings: candidateCorps.length,
    thresholds: bondDeployThresholds,
    turnLengthMinutes,
    ratesByCurrency: fxByCurrency,
  });
  return {
    quotePairs: liquidity.quotePairsPlaced,
    depthAnchor: liquidity.bidDepthAnchor + liquidity.askDepthAnchor,
  };
}

export async function runEquityLiquiditySubhour(db: Db, turn: number) {
  const [config, exchangeRates, candidateCorps, bondDeployThresholds, turnLengthMinutes] =
    await Promise.all([
      gameConfigCollection(db).findOne(
        { _id: "default" },
        { projection: { equityLiquidityFacilityEnabled: 1 } }
      ),
      loadExchangeRates(db),
      loadIndexFundCandidateCorporations(db),
      loadTxThresholds(db),
      loadTurnLengthMinutes(db),
    ]);
  return refreshFundEquityLiquidityQuotes({
    db,
    turn,
    exchangeRates,
    candidateCorps,
    bondDeployThresholds,
    turnLengthMinutes,
    equityLiquidityEnabled: config?.equityLiquidityFacilityEnabled === true,
  });
}

async function runFundCron(db: Db, options?: IndexFundCronOptions): Promise<FundCronResult> {
  const result: FundCronResult = {
    fundsProcessed: 0,
    navUpdates: 0,
    floatPurchases: 0,
    rebalances: 0,
    crossFundTransfers: 0,
    redemptionsPaid: 0,
    redemptionsQueued: 0,
    bondDeployments: 0,
    domesticCoverageFundsEnsured: 0,
    nppsProcessed: 0,
    nppInvested: 0,
    expenseFeesCharged: 0,
    expenseFeeAnchor: 0,
    windDownsAdvanced: 0,
    windDownsCompleted: 0,
    equityLiquidityQuotePairs: 0,
    equityLiquidityDepthAnchor: 0,
    deadHoldingsWrittenOff: 0,
    deadHoldingsWrittenOffAnchor: 0,
    unsellableHoldings: 0,
    errors: [],
  };
  const currentTurn = options?.currentTurn ?? 0;
  const deferReporting = currentTurnPhase() === "indexFunds";
  if (deferReporting) deferTurnFinancialLog(db, "fund", currentTurn);
  const { deployBondReserves, refreshEquityQuotes } = getIndexFundHeavyPasses(options);

  // Env-gated pass-level timing (SIM_CORP_TIMING=1), same mechanism as the
  // corporation/NPP turn phases - zero-cost when off.
  const timingOn = workerConfig.simCorpTiming();
  const passTimings: Array<[string, number]> = [];
  let _tPrev = timingOn ? Date.now() : 0;
  const steps = substepMarker();
  const mark = (label: string): void => {
    steps.mark(label);
    if (!timingOn) return;
    const nowMs = Date.now();
    passTimings.push([label, nowMs - _tPrev]);
    _tPrev = nowMs;
  };

  const referenceReads = Promise.all([
    isForexEnabled(),
    loadExchangeRates(db),
    loadTxThresholds(db),
    loadTurnLengthMinutes(db),
    assertTransactionSupportAtBoot().catch(() => false),
  ]);
  void referenceReads.catch(() => undefined);
  const inputs = Promise.all([
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          indexFundBondLiquidityEnabled: 1,
          domesticSovereignBondCoverageEnabled: 1,
          equityLiquidityFacilityEnabled: 1,
          simSandbox: 1,
          ledgerShadow: 1,
          nppFundRedemptionEnabled: 1,
        },
      }
    ),
    isSingleplayer()
      ? Promise.resolve(null)
      : gameStateCollection(db).findOne(
          { _id: "current" },
          { projection: { fastMode: 1, subhourNppTurns: 1 } }
        ),
  ]);
  void inputs.catch(() => undefined);
  try {
    const [, payoutRecovery] = await Promise.all([
      recoverAllFundFloatSettlements(db),
      recoverAllQueuedPayouts(db, currentTurn),
    ]);
    result.redemptionsPaid += payoutRecovery.recovered;
  } catch (error) {
    result.errors.push(
      `Fund settlement recovery: ${error instanceof Error ? error.message : String(error)}`
    );
    // Do not reprice or trade against a fund whose original payout is incomplete.
    await Promise.allSettled([inputs, referenceReads]);
    return result;
  }

  const [liquidityConfig, subhourState] = await inputs;
  const completedSubhourStep = (phase: string) =>
    !isSingleplayer() &&
    !subhourState?.fastMode &&
    !liquidityConfig?.simSandbox &&
    (
      subhourState as typeof subhourState & {
        subhourNppTurns?: { completed?: Record<string, number> };
      }
    )?.subhourNppTurns?.completed?.[phase] === currentTurn;
  const bondLiquidityEnabled = liquidityConfig?.indexFundBondLiquidityEnabled === true;
  // domestic coverage: off (or unset) skips the ensure entirely, so the
  // pass is unchanged. On, missing home-sovereign funds are seeded before the
  // serviceable-fund read so they deploy real cash into home paper this turn.
  if (domesticCoverageEnabled(liquidityConfig)) {
    try {
      const coverage = await ensureDomesticSovereignBondFunds(db, { enabled: true });
      result.domesticCoverageFundsEnsured += coverage.ensured.length;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`Domestic coverage ensure: ${message}`);
    }
  }
  const equityLiquidityEnabled = liquidityConfig?.equityLiquidityFacilityEnabled === true;
  const exchangeRatesPromise = referenceReads.then(([, rates]) => rates);
  const fundValuationInputs = listServiceableFunds(db).then(async (serviceableFunds) => {
    const redemptionServiceFundIds = serviceableFunds.map((fund) => fund._id);
    const nonNationalFunds = serviceableFunds.filter((fund) => !fund.nationalIndex);
    const [openOrdersEscrowByFundId, queuedUnitsByFundId, bondPrincipalByFundId] =
      await Promise.all([
        loadOpenOrdersEscrowByFundId(db, redemptionServiceFundIds),
        loadQueuedRedemptionUnitsByFundId(db, redemptionServiceFundIds),
        exchangeRatesPromise.then((rates) =>
          sumFundBondHoldingsByFundId(db, nonNationalFunds, rates)
        ),
      ]);
    return {
      nonNationalFunds,
      redemptionServiceFundIds,
      openOrdersEscrowByFundId,
      queuedUnitsByFundId,
      bondPrincipalByFundId,
    };
  });
  const [
    [forexEnabled, exchangeRates, bondDeployThresholds, turnLengthMinutes, bondSettleInTransaction],
    candidateCorps,
    {
      nonNationalFunds,
      redemptionServiceFundIds,
      openOrdersEscrowByFundId,
      queuedUnitsByFundId,
      bondPrincipalByFundId,
    },
  ] = await Promise.all([
    referenceReads,
    loadIndexFundCandidateCorporations(db),
    fundValuationInputs,
  ]);
  const ratesByCurrency = fundFxRateMap(exchangeRates);
  const floatCorps = candidateCorps.filter((corp) => (corp.publicFloat ?? 0) > 0);
  const candidateCorpById = indexFundQuotesByCorpId(candidateCorps);
  const absorptionRemainingByCorpId = new Map(
    floatCorps.map((corp) => [
      corp._id.toString(),
      calculateHourlyPublicFloatAbsorptionCap({
        totalShares: corp.totalShares,
        publicFloat: corp.publicFloat ?? 0,
      }),
    ])
  );
  // The macro kernel marks national indexes to output. This pass only serves
  // their redemptions and snapshots.
  let funds = nonNationalFunds;
  let passAudit: ReturnType<typeof loadQueuedPayoutAuditContext> | undefined;
  const loadPassAudit = () =>
    (passAudit ??= loadQueuedPayoutAuditContext(db, {
      thresholds: bondDeployThresholds,
      turnLength: turnLengthMinutes,
    }).catch((error) => {
      passAudit = undefined;
      throw error;
    }));

  // Pass 1a: mark holdings and recompute NAV. Each task only writes its own
  // fund document, so bounded concurrency is safe and removes the serial
  // network wait across dozens of funds. Keep bond deployment in Pass 1b:
  // funds compete for shared public float there, so its ordering is part of
  // the economic result and must remain deterministic.
  const navReadyFundIds: IndexFund["_id"][] = [];
  const preparedNavs = await boundedParallelMap(
    funds,
    INDEX_FUND_NAV_CONCURRENCY,
    async (fund): Promise<NavPreparation> => {
      try {
        const workingFund = await applyFundMarkToMarket(db, fund, candidateCorpById, exchangeRates);

        const bondPrincipalAnchor = bondPrincipalByFundId.get(workingFund._id.toString()) ?? 0;
        const openOrdersEscrowAnchor =
          openOrdersEscrowByFundId.get(workingFund._id.toString()) ?? 0;
        const queuedRedemptionUnits = queuedUnitsByFundId.get(workingFund._id.toString()) ?? 0;

        const newNav = recomputeNav(workingFund, {
          bondPrincipalAnchor,
          openOrdersEscrowAnchor,
          queuedRedemptionUnits,
        });

        if (newNav === null || !Number.isFinite(newNav) || newNav <= 0) {
          // Genuinely no assets left. Freeze so no new subscriptions deepen the
          // hole. With queued units in the denominator this can only fire when
          // the fund really is empty, not merely when a large redemption is
          // outstanding against a falling book.
          const holdingsValue = computeHoldingsValueAnchor(workingFund);
          const actualBacking = Math.max(
            0,
            workingFund.cashAnchor + holdingsValue + bondPrincipalAnchor + openOrdersEscrowAnchor
          );
          const quotedLiability =
            workingFund.quotedNav * (workingFund.unitSupply + queuedRedemptionUnits);
          if (workingFund.holdings !== fund.holdings) {
            await updateFundHoldings(db, workingFund._id, workingFund.holdings);
          }
          await updateFundNav(db, workingFund._id, {
            quotedNav: workingFund.quotedNav,
            backingRatio: quotedLiability > 0 ? actualBacking / quotedLiability : 0,
          });
          await setFundStatus(db, workingFund._id, "paused", "backing_ratio");
          return {
            kind: "collapsed",
            error: `Fund ${workingFund.slug} auto-paused: backing collapsed (assets=${actualBacking.toFixed(0)}, liability=${quotedLiability.toFixed(0)})`,
          };
        }

        const holdingsValue = computeHoldingsValueAnchor(workingFund);
        const backing = calculateBackingRatio({
          cashAnchor: workingFund.cashAnchor,
          holdingsValueAnchor: holdingsValue,
          bondPrincipalAnchor,
          openOrdersEscrowAnchor,
          queuedRedemptionUnits,
          quotedNav: newNav,
          unitSupply: workingFund.unitSupply,
        });

        // NAV persistence only changes fields already known in this pass. Keep
        // the in-memory fund in sync instead of reading the full document back,
        // and reuse the bond-principal snapshot loaded for every fund above.
        const refreshedFund: IndexFund = {
          ...workingFund,
          quotedNav: newNav,
          backingRatio: backing.backingRatio,
        };
        return {
          kind: "ready",
          fund: refreshedFund,
          bondPrincipalAnchor,
          queuedUnits: queuedRedemptionUnits,
          navUpdate: { quotedNav: newNav, backingRatio: backing.backingRatio },
          ...(workingFund.holdings !== fund.holdings
            ? { markedHoldings: workingFund.holdings }
            : {}),
          ...(backing.shouldAutoPause
            ? { statusChange: { status: "paused" as const, reason: backing.pauseReason } }
            : workingFund.status === "paused" && workingFund.pauseReason === "backing_ratio"
              ? { statusChange: { status: "active" as const } }
              : {}),
          ...(backing.shouldAutoPause
            ? {
                warning: `Fund ${workingFund.slug} auto-paused: backing ratio ${backing.backingRatio.toFixed(4)}`,
              }
            : {}),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { kind: "error", error: `Fund ${fund.slug}: ${message}` };
      }
    }
  );
  // Publish every ready fund's NAV in one bulk write instead of one update per
  // fund. If the batch fails, fall back to the per-fund writes so one bad
  // document still only costs its own fund.
  const navPreparations = await publishReadyFundNavs(db, preparedNavs);
  mark("pass1a-nav");

  const bondPoolsPromise =
    deployBondReserves && bondSettleInTransaction ? loadBondPoolsByCurrency(db) : undefined;
  void bondPoolsPromise?.catch(() => undefined);
  try {
    await settleBankFundSubscriptions(
      db,
      currentTurn,
      navPreparations.flatMap((p) => (p.kind === "ready" ? [p.fund._id] : []))
    );
  } catch (error) {
    result.errors.push(
      `Fund subscriptions: ${error instanceof Error ? error.message : String(error)}`
    );
    return result;
  }

  // Reserve deployments compete for public float in stable fund order.
  let bondCandidates = lazyFundBondCandidates(db);
  let bondPools: Map<CurrencyCode, BondMarketPool> | undefined;
  let bondFxRates: Promise<Partial<Record<CurrencyCode, number>>> | undefined;
  const loadBondFxRates = () =>
    (bondFxRates ??= loadFxRatesByCurrency(db)
      .then((rates) => Object.fromEntries(rates))
      .catch((error) => {
        bondFxRates = undefined;
        throw error;
      }));
  const pendingNavRefreshes: BondDeploymentNavRefresh[] = [];
  const bondLedgerEntries: TxInput[] = [];
  const crossFundBondResults = new Map<string, DeployBondReserveResult>();
  if (deployBondReserves && bondSettleInTransaction) {
    bondPools = await bondPoolsPromise!;
    const planPools = new Map(
      [...bondPools].map(([currency, pool]) => [currency, { ...pool }] as const)
    );
    const planCandidates = lazyFundBondCandidates(db);
    const planned: PlannedFundBondPurchase[] = [];
    for (const preparation of navPreparations) {
      if (
        preparation.kind !== "ready" ||
        preparation.queuedUnits > 0 ||
        preparation.fund.mandate?.mode === "picked_stocks"
      )
        continue;
      const bondDeploy = await planBondReserveDeployment(
        db,
        preparation.fund,
        preparation.bondPrincipalAnchor,
        {
          liquidityTargetEnabled: bondLiquidityEnabled,
          turn: currentTurn,
          thresholds: bondDeployThresholds,
          turnLengthMinutes,
          bondCandidates: planCandidates,
          bondPools: planPools,
          fxRates: loadBondFxRates,
          planSink: planned,
        }
      );
      crossFundBondResults.set(String(preparation.fund._id), bondDeploy);
    }
    const byFund = new Map<string, PlannedFundBondPurchase[]>();
    for (const purchase of planned) {
      const id = String(purchase.fund._id);
      const rows = byFund.get(id) ?? [];
      rows.push(purchase);
      byFund.set(id, rows);
    }
    let needsReload = false;
    const commit = async (group: PlannedFundBondPurchase[][]): Promise<void> => {
      if (!group.length) return;
      const purchases = group.flat();
      const transactions: Omit<IndexFundTransaction, "_id">[] = [];
      const ledgerEntries: TxInput[] = [];
      for (const { fund, plan, now } of purchases) {
        recordSettledBondPurchase(fund, plan, now, {
          txSink: transactions,
          ledgerSink: ledgerEntries,
          turn: currentTurn,
        });
      }
      try {
        await withSessionDb(db, async (tx) => {
          const session = boundSession(tx);
          if (!session) throw new Error("Cross-fund bond batch requires a transaction");
          await settleBondPurchasesAcrossFundsInTransaction(unboundDb(tx), session, purchases);
          await insertFundTransactionsBulk(tx, transactions);
          await stageTurnFinancialLog(tx, {
            source: "fund",
            turn: currentTurn,
            entries: ledgerEntries,
            thresholds: bondDeployThresholds,
            turnLengthMinutes,
          });
        });
      } catch (error) {
        if (!(error instanceof BondBatchGuardMiss)) throw error;
        if (group.length > 1) {
          const middle = Math.floor(group.length / 2);
          await commit(group.slice(0, middle));
          await commit(group.slice(middle));
          return;
        }
        recordPhaseSubstep(error.message, 0);
        crossFundBondResults.delete(String(purchases[0]!.fund._id));
        needsReload = true;
      }
    };
    const components: PlannedFundBondPurchase[][][] = [];
    const resourceComponents = new Map<string, number>();
    const fundGroups = [...byFund.values()];
    const parent = fundGroups.map((_, index) => index);
    const findRoot = (index: number): number => {
      while (parent[index] !== index) {
        parent[index] = parent[parent[index]!]!;
        index = parent[index]!;
      }
      return index;
    };
    const union = (a: number, b: number) => {
      const rootA = findRoot(a);
      const rootB = findRoot(b);
      if (rootA !== rootB) parent[rootB] = rootA;
    };
    fundGroups.forEach((purchases, index) => {
      for (const { plan } of purchases) {
        for (const resource of [`bond:${plan.bond._id}`, `pool:${plan.currency}`]) {
          const owner = resourceComponents.get(resource);
          if (owner !== undefined) union(owner, index);
          else resourceComponents.set(resource, index);
        }
      }
    });
    const byRoot = new Map<number, PlannedFundBondPurchase[][]>();
    fundGroups.forEach((purchases, index) => {
      const root = findRoot(index);
      const bucket = byRoot.get(root);
      if (bucket) bucket.push(purchases);
      else byRoot.set(root, [purchases]);
    });
    for (const group of byRoot.values()) components.push(group);
    await runInLanes(components, 6, commit);
    bondPools = needsReload ? await loadBondPoolsByCurrency(db) : planPools;
    if (!needsReload) bondCandidates = planCandidates;
  }
  for (const preparation of navPreparations) {
    if (preparation.kind === "error") {
      result.errors.push(preparation.error);
      continue;
    }
    result.fundsProcessed++;
    if (preparation.kind === "collapsed") {
      result.errors.push(preparation.error);
      continue;
    }
    result.navUpdates++;
    if (preparation.warning) result.errors.push(preparation.warning);
    try {
      if (
        deployBondReserves &&
        preparation.queuedUnits <= 0 &&
        preparation.fund.mandate?.mode !== "picked_stocks"
      ) {
        bondPools ??= await loadBondPoolsByCurrency(db);
        const bondDeploy =
          crossFundBondResults.get(String(preparation.fund._id)) ??
          (await deployBondReserveFromCash(db, preparation.fund, preparation.bondPrincipalAnchor, {
            liquidityTargetEnabled: bondLiquidityEnabled,
            turn: currentTurn,
            thresholds: bondDeployThresholds,
            turnLengthMinutes,
            settleInTransaction: bondSettleInTransaction,
            bondCandidates,
            bondPools,
            fxRates: loadBondFxRates,
            ledgerSink: bondLedgerEntries,
          }));
        if (bondDeploy.deployedAnchor > 0) {
          result.bondDeployments++;
          bondPrincipalByFundId.set(
            preparation.fund._id.toString(),
            preparation.bondPrincipalAnchor + bondDeploy.markedValueAnchor
          );
          pendingNavRefreshes.push({
            fund: preparation.fund,
            bondPrincipalAnchor: preparation.bondPrincipalAnchor + bondDeploy.markedValueAnchor,
            openOrdersEscrowAnchor:
              openOrdersEscrowByFundId.get(preparation.fund._id.toString()) ?? 0,
          });
        }
      }
      navReadyFundIds.push(preparation.fund._id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`Fund ${preparation.fund.slug}: ${message}`);
      // Earlier purchases can settle before a later issue or receipt fails.
      // Re-read the book and cash so the pre-deployment quote is not left live.
      try {
        const settledBondValue = await sumFundBondHoldingsValueAnchor(
          db,
          preparation.fund,
          exchangeRates
        );
        bondPrincipalByFundId.set(preparation.fund._id.toString(), settledBondValue);
        await refreshFundNavAfterBondDeployment(
          db,
          preparation.fund._id,
          settledBondValue,
          openOrdersEscrowByFundId.get(preparation.fund._id.toString()) ?? 0
        );
      } catch (refreshError) {
        result.errors.push(
          `Fund ${preparation.fund.slug} post-bond NAV: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}`
        );
      }
    }
  }

  if (bondLedgerEntries.length > 0) {
    try {
      await emitTxBulk(db, bondLedgerEntries, bondDeployThresholds, { turnLengthMinutes });
    } catch (err) {
      result.errors.push(
        `Bond deployment ledger: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  if (pendingNavRefreshes.length > 0) {
    try {
      const published = await refreshFundNavsAfterBondDeployment(db, pendingNavRefreshes);
      if (published.failed.length > 0) {
        const failed = new Set(published.failed.map((entry) => entry.fundId.toString()));
        for (let index = navReadyFundIds.length - 1; index >= 0; index--) {
          if (failed.has(navReadyFundIds[index]!.toString())) navReadyFundIds.splice(index, 1);
        }
        for (const entry of published.failed) {
          result.errors.push(`Fund ${entry.slug}: ${entry.message}`);
        }
      }
    } catch (err) {
      // The batch read or write failed: no deployed fund's NAV was published,
      // so none of them may trade on the pre-deployment quote.
      const pending = new Set(pendingNavRefreshes.map((entry) => entry.fund._id.toString()));
      for (let index = navReadyFundIds.length - 1; index >= 0; index--) {
        if (pending.has(navReadyFundIds[index]!.toString())) navReadyFundIds.splice(index, 1);
      }
      result.errors.push(
        `Bond deployment NAV: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  mark("pass1b-bonds");
  // Pass 2: recompute target weights before float absorption so buys use the
  // current basket. Runs on each fund's turn of the financial day, on first
  // init, or on the first turn it can after missing that turn.
  const nowMs = Date.now();
  const rebalanceDue = (fund: IndexFund) =>
    fund.kind !== "bond" &&
    shouldRebalanceIndexFundConstituents(
      currentTurn,
      fund.targetConstituents.length,
      fund._id.toString(),
      { lastRebalancedAt: fund.lastRebalancedAt, nowMs, turnLengthMinutes }
    );
  const rebalanceOverdueByADay = (
    lastRebalancedAt: Date | undefined,
    atMs: number,
    minutesPerTurn: number
  ) => {
    if (!lastRebalancedAt) return true;
    const ageMs = atMs - new Date(lastRebalancedAt).getTime();
    return !(ageMs <= (2 * TURNS_PER_DAY + 1) * minutesPerTurn * 60_000);
  };
  funds = [];
  const navReady = new Set(navReadyFundIds.map(String));
  const [activeFundsList, waivedIds] = await Promise.all([
    listActiveFunds(db),
    resolveListingWaivers(db, currentTurn, result.errors),
  ]);
  const settledFunds = new Map(activeFundsList.map((fund) => [fund._id.toString(), fund]));
  for (const fund of settledFunds.values()) {
    if (!navReady.has(String(fund._id))) continue;
    if (!queuedUnitsByFundId.has(fund._id.toString())) funds.push(fund);
    // Queued redemptions hold the fund out of trading. One held slot is routine:
    // the queue pays down and the catch-up turn rebalances. Warn only when the
    // fund has already missed a whole day, and only on its own stagger turn so a
    // stuck fund says so once a day rather than every turn.
    else if (
      fund.targetConstituents.length > 0 &&
      rebalanceDue(fund) &&
      isStaggeredTurn(fund._id.toString(), currentTurn, TURNS_PER_DAY) &&
      rebalanceOverdueByADay(fund.lastRebalancedAt, nowMs, turnLengthMinutes)
    )
      result.errors.push(`Fund ${fund.slug}: rebalance deferred, queued redemptions pending`);
  }
  const rebalancedFundIds = new Set<string>();
  const dirtyFunds = new Set(
    redemptionServiceFundIds.map(String).filter((id) => !settledFunds.has(id))
  );
  const refreshDirtyFunds = async () => {
    const ids = [...dirtyFunds].map((id) => new ObjectId(id));
    const refreshed = await listFundsByIds(db, ids);
    for (const fund of refreshed) {
      settledFunds.set(String(fund._id), fund);
      dirtyFunds.delete(String(fund._id));
    }
    for (const id of dirtyFunds) settledFunds.delete(id);
    dirtyFunds.clear();
  };

  const dueFunds = funds.filter(rebalanceDue);
  const pickedSponsorIds = [
    ...new Map(
      dueFunds
        .filter((fund) => fund.mandate?.mode === "picked_stocks" && fund.sponsorCorporationId)
        .map((fund) => [String(fund.sponsorCorporationId), fund.sponsorCorporationId!])
    ).values(),
  ];
  const acceptedManagers = new Set<string>();
  if (pickedSponsorIds.length > 0) {
    const managers = await corporationsCollection<{ _id: ObjectId; bankCharter?: string }>(db)
      .find({ _id: { $in: pickedSponsorIds } }, { projection: { bankCharter: 1 } })
      .toArray();
    for (const manager of managers) {
      if (bankMayManageFunds(manager.bankCharter)) acceptedManagers.add(String(manager._id));
    }
  }

  // One bulk insert for every fund's rebalance record and one bulk write for
  // constituent updates instead of one per fund.
  const rebalanceRecords: Omit<IndexFundTransaction, "_id">[] = [];
  const constituentWrites: AnyBulkWriteOperation<IndexFund>[] = [];
  const updatedRebalanceFunds = new Map<string, IndexFund>();
  const constituentLocks = new KeyedQueue();
  await runInLanes(dueFunds, 8, (fund) => {
    const lockKeys = fund.holdings.flatMap((holding) => {
      if (holding.shares <= 0) return [];
      const corp = candidateCorpById.get(String(holding.corporationId));
      return [
        `corporations:${holding.corporationId}`,
        ...(corp ? [`equityPools:${equityPoolCurrency(corp)}`] : []),
      ];
    });
    return constituentLocks.run(lockKeys, async () => {
      // Bond funds hold no equities, so they are never due.
      try {
        const pickedStocksAccepted =
          fund.mandate?.mode === "picked_stocks"
            ? fund.status === "active" &&
              Boolean(fund.sponsorCorporationId) &&
              acceptedManagers.has(String(fund.sponsorCorporationId))
            : undefined;
        const outcome = await rebalanceConstituents(
          db,
          fund,
          candidateCorps,
          exchangeRates,
          currentTurn,
          waivedIds,
          rebalanceRecords,
          {
            constituentWriteSink: constituentWrites,
            pickedStocksAccepted,
            updatedFundSink: updatedRebalanceFunds,
          }
        );
        if (outcome.rebalanced) {
          result.rebalances++;
          rebalancedFundIds.add(fund._id.toString());
        }
        result.deadHoldingsWrittenOff += outcome.writtenOffCount;
        result.deadHoldingsWrittenOffAnchor += outcome.writtenOffValueAnchor;
        result.unsellableHoldings += outcome.unsellableCount;
        if (outcome.writtenOffCount > 0) {
          // Loud on purpose. A write-off is backing leaving the fund, and holders
          // see it as a NAV drop with no sale behind it.
          result.errors.push(
            `Fund ${fund.slug}: wrote off ${outcome.writtenOffCount} holding(s) in ` +
              `dissolved corporations, ${Math.round(outcome.writtenOffValueAnchor)} anchor removed`
          );
        }
      } catch (err) {
        dirtyFunds.add(String(fund._id));
        const message = err instanceof Error ? err.message : String(err);
        result.errors.push(`Fund ${fund.slug} rebalance: ${message}`);
      }
    });
  });

  const flushConstituentWrites = async () => {
    if (constituentWrites.length === 0) return;
    try {
      await indexFundsCollection<IndexFund>(db).bulkWrite(constituentWrites, { ordered: false });
    } catch {
      await Promise.all(
        constituentWrites.map(async (op) => {
          if (!("updateOne" in op)) return;
          const id = (op.updateOne.filter as { _id: ObjectId })._id;
          try {
            await indexFundsCollection<IndexFund>(db).updateOne(
              op.updateOne.filter,
              op.updateOne.update
            );
          } catch (err) {
            const key = String(id);
            dirtyFunds.add(key);
            rebalancedFundIds.delete(key);
            updatedRebalanceFunds.delete(key);
            const slug = settledFunds.get(key)?.slug ?? key;
            result.errors.push(
              `Fund ${slug} rebalance: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        })
      );
    }
  };
  await Promise.all([
    insertFundTransactionsBulk(db, rebalanceRecords).catch((err) => {
      result.errors.push(`Rebalance records: ${err instanceof Error ? err.message : String(err)}`);
    }),
    flushConstituentWrites(),
  ]);

  mark("pass2-targetWeights+absorb");
  // Pass 3: two-sided rebalance toward target weights (sell overweight, buy underweight).
  // This only runs after target weights are recomputed; otherwise funds can churn
  // the same holdings every turn and repeatedly hit short-window order flow.
  const capRemainingByCorpId = new Map(absorptionRemainingByCorpId);
  if (rebalancedFundIds.size > 0) {
    for (const [id, fund] of updatedRebalanceFunds) settledFunds.set(id, fund);
    const rebalancing = [...settledFunds.values()].filter((fund) => {
      const id = String(fund._id);
      return (
        rebalancedFundIds.has(id) &&
        fund.status === "active" &&
        navReady.has(id) &&
        !queuedUnitsByFundId.has(id)
      );
    });
    // One bond scan and one audit-context load for the whole pass. Float trades
    // settle equities only and the audit inputs are fixed for the turn, so
    // neither can change between funds.
    let sharedAudit: FloatAuditContext | undefined;
    // Pass-level reads: one equity pool snapshot (every settled trade advances
    // it), one sale-history turn and one query for every fund's open buy bids.
    let equityPools: Map<CurrencyCode, EquityMarketPool> | undefined;
    let sellTurn: Promise<number> | undefined;
    let sellRates: ReturnType<typeof loadFxRatesByCurrency> | undefined;
    const resolveSellRates = () => (sellRates ??= loadFxRatesByCurrency(db));
    const resolveSellTurn = (): Promise<number> => (sellTurn ??= getCurrentTurn(db));
    let openBidsByFundId: Map<string, ShareOrder[]> | undefined;
    try {
      [sharedAudit, equityPools, openBidsByFundId] = await Promise.all([
        loadPassAudit(),
        loadEquityPoolsByCurrency(db),
        loadOpenBuyBidsByFundId(
          db,
          rebalancing.map((fund) => fund._id)
        ),
      ]);
    } catch (err) {
      // Each fund falls back to its own reads, so a failure here changes nothing but cost.
      result.errors.push(
        `Rebalance shared reads: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    const quoteStages = await executeFundTargetFloatPass(
      db,
      rebalancing,
      candidateCorps,
      exchangeRates,
      capRemainingByCorpId,
      currentTurn,
      (fund): FundRebalanceReads => ({
        audit: sharedAudit,
        bondPrincipalAnchor: bondPrincipalByFundId.get(String(fund._id)),
        equityPools,
        resolveSellTurn,
        openBids: openBidsByFundId && (openBidsByFundId.get(String(fund._id)) ?? []),
        resolveSellRates,
        ...(fund.mandate?.mode === "picked_stocks"
          ? {
              pickedStocksAccepted:
                fund.status === "active" &&
                Boolean(fund.sponsorCorporationId) &&
                acceptedManagers.has(String(fund.sponsorCorporationId)),
            }
          : {}),
        ...(options?.reuseRebalanceReads !== false
          ? { txThresholds: bondDeployThresholds, turnLengthMinutes }
          : {}),
      }),
      { result, dirtyFunds }
    );
    try {
      await settleFundTargetQuoteStages(
        db,
        quoteStages,
        candidateCorps,
        exchangeRates,
        currentTurn,
        result.errors,
        dirtyFunds
      );
    } catch (err) {
      result.errors.push(`Rebalance quotes: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  mark("pass3-rebalance");
  // Pass 3b: cross-fund rebalancing market. Runs on the daily rebalance cadence
  // (when Pass 2 moves target weights), over NAV-ready funds only, so overweight
  // funds can sell directly to underweight fund buyers.
  if (shouldRunCrossFundRebalancing(currentTurn)) {
    try {
      await refreshDirtyFunds();
      const rebalFunds = [...settledFunds.values()].filter(
        (fund) =>
          fund.status === "active" &&
          fund.kind !== "bond" &&
          fund.mandate?.mode !== "picked_stocks" &&
          navReady.has(String(fund._id)) &&
          !queuedUnitsByFundId.has(fund._id.toString())
      );
      const crossPlans = planFundCrossRebalancing({
        funds: rebalFunds,
        corps: candidateCorps,
        exchangeRates,
        bondPrincipalByFundId,
      });

      if (crossPlans.length > 0) {
        const participants = crossPlans.flatMap((plan) => [plan.sellerFundId, plan.buyerFundId]);
        for (const id of participants) dirtyFunds.add(String(id));
        const crossResult: CrossRebalanceResult = await executeFundCrossRebalancing(
          db,
          crossPlans,
          currentTurn
        );
        if (!crossResult.transfers && !crossResult.errors.length) {
          for (const id of participants) dirtyFunds.delete(String(id));
        }
        result.crossFundTransfers = crossResult.transfers;
        if (crossResult.errors.length > 0) {
          result.errors.push(...crossResult.errors);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`Cross-fund rebalancing: ${message}`);
    }
  }

  mark("pass3b-crossFund");
  const redemptionStartedAt = performance.now();
  // Pass 3c: pay redemptions and snapshot after cross-fund market settles.
  await refreshDirtyFunds();
  funds = redemptionServiceFundIds.flatMap((id) => {
    const fund = settledFunds.get(String(id));
    return fund ? [fund] : [];
  });
  const fundSnapshots: CronFundSnapshot[] = [];
  const fundsById = new Map(funds.map((f) => [f._id.toString(), f]));
  const claimsPerPass = options?.queuedRedemptionClaimsPerPass ?? QUEUED_REDEMPTION_CLAIMS_PER_PASS;
  const claimOrder = orderQueuedRedemptionFunds(
    funds.map((f) => f._id.toString()).filter((id) => queuedUnitsByFundId.has(id)),
    claimsPerPass,
    currentTurn
  );
  const redemptionFailedFundIds = new Set<string>();
  let claimsLeft = claimsPerPass;
  let queuedFundsLeft = claimOrder.length;
  const holdingCorpIds = new Map(
    claimOrder.flatMap((fundId) =>
      (fundsById.get(fundId)?.holdings ?? []).map(
        (holding) => [String(holding.corporationId), holding.corporationId] as const
      )
    )
  );
  const [redemptionPassContext, corps, pools] = await Promise.all([
    claimOrder.length > 0
      ? prepareQueuedRedemptionPass(
          db,
          claimOrder.map((id) => fundsById.get(id)!),
          forexEnabled,
          undefined,
          loadPassAudit,
          exchangeRates
        )
      : undefined,
    holdingCorpIds.size > 0
      ? corporationsCollection<CorpQuoteRow>(db)
          .find(
            { _id: { $in: [...holdingCorpIds.values()] } },
            {
              projection: {
                _id: 1,
                name: 1,
                sharePrice: 1,
                fundamentalSharePrice: 1,
                publicFloat: 1,
                totalShares: 1,
                liquidCurrencyCode: 1,
                countryId: 1,
                shareBuybackMode: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
    holdingCorpIds.size > 0 ? loadEquityPoolsByCurrency(db) : Promise.resolve(new Map()),
  ]);
  if (redemptionPassContext) {
    redemptionPassContext.corpById = new Map(corps.map((corp) => [String(corp._id), corp]));
    redemptionPassContext.holderLocks = new KeyedQueue();
    redemptionPassContext.payoutWave = createQueuedPayoutWave(
      db,
      redemptionPassContext.holderLocks,
      deferReporting,
      claimOrder
    );
    redemptionPassContext.equityLiquidityLocks = new KeyedQueue();
    redemptionPassContext.equityPools = pools;
    redemptionPassContext.bondLiquidity = lazyRedemptionBondLiquidity(
      db,
      claimOrder.map((id) => fundsById.get(id)!._id)
    );
    redemptionPassContext.fxByCurrency = ratesByCurrency;
    redemptionPassContext.turn = currentTurn;
    redemptionPassContext.deferReporting = deferReporting;
  }
  const claimAllotments = new Map<string, number>();
  for (const fundId of claimOrder) {
    const queued = redemptionPassContext?.pendingByFundId.get(fundId)?.length ?? 0;
    const allotted = Math.min(queued, queuedRedemptionClaimShare(claimsLeft, queuedFundsLeft));
    claimAllotments.set(fundId, allotted);
    claimsLeft -= allotted;
    queuedFundsLeft--;
  }
  if (redemptionPassContext)
    await prepareUpfrontRedemptionLiquidity(
      db,
      claimOrder.map((id) => fundsById.get(id)!),
      claimAllotments,
      forexEnabled,
      currentTurn,
      redemptionPassContext
    );
  const activeRedemptions = new Set<Promise<void>>();
  const redemptionOutcomes = await Promise.allSettled(
    claimOrder.map(async (fundId) => {
      while (activeRedemptions.size >= REDEMPTION_FINALIZATION_LANES)
        await Promise.race(activeRedemptions);
      const work = processQueuedRedemptions(
        db,
        fundsById.get(fundId)!,
        forexEnabled,
        currentTurn,
        true,
        { claimsLeft: claimAllotments.get(fundId) ?? 0 },
        redemptionPassContext
      );
      const settled = work.then(
        () => undefined,
        () => undefined
      );
      activeRedemptions.add(settled);
      try {
        return { fundId, paid: await work };
      } finally {
        activeRedemptions.delete(settled);
      }
    })
  );
  const changedRedemptionFundIds = new Set<string>();
  for (const [index, outcome] of redemptionOutcomes.entries()) {
    const fundId = claimOrder[index];
    if (outcome.status === "fulfilled") {
      result.redemptionsPaid += outcome.value.paid;
      const fund = fundsById.get(fundId)!;
      const mayHaveLiquidated =
        (claimAllotments.get(fundId) ?? 0) > 0 &&
        (queuedUnitsByFundId.get(fundId) ?? 0) * fund.quotedNav > fund.cashAnchor &&
        (fund.holdings.length > 0 || fund.kind === "bond");
      if (outcome.value.paid > 0 || mayHaveLiquidated) changedRedemptionFundIds.add(fundId);
    } else {
      result.errors.push(
        `Fund ${fundsById.get(fundId)!.slug}: ${outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)}`
      );
      redemptionFailedFundIds.add(fundId);
      changedRedemptionFundIds.add(fundId);
    }
  }
  const snapshotsStartedAt = performance.now();
  recordPhaseSubstep(
    "pass3c-redemptions+snapshot.redemptions",
    snapshotsStartedAt - redemptionStartedAt
  );
  const settledRedemptionFunds =
    currentTurn > 0
      ? new Map(
          (
            await listFundsByIds(
              db,
              funds
                .filter((fund) => changedRedemptionFundIds.has(String(fund._id)))
                .map((fund) => fund._id)
            )
          ).map((fund) => [fund._id.toString(), fund])
        )
      : new Map<string, IndexFund>();
  for (const [id, fund] of settledRedemptionFunds) settledFunds.set(id, fund);
  for (const fund of funds) {
    // A failed redemption pass skips the fund's snapshot, as before.
    if (redemptionFailedFundIds.has(fund._id.toString())) continue;
    try {
      const changedByRedemption = changedRedemptionFundIds.has(fund._id.toString());
      if (currentTurn > 0) {
        const finalFund = changedByRedemption
          ? (settledRedemptionFunds.get(fund._id.toString()) ?? null)
          : fund;
        if (finalFund) {
          const holdingValue = computeHoldingsValueAnchor(finalFund);
          fundSnapshots.push({
            fundId: finalFund._id,
            turn: currentTurn,
            quotedNav: finalFund.quotedNav,
            unitSupply: finalFund.unitSupply,
            cashAnchor: finalFund.cashAnchor,
            totalHoldingsValueAnchor: holdingValue,
            backingRatio: finalFund.backingRatio ?? 1,
            ...(currentTurn % 4 === 0 ? { targetConstituents: finalFund.targetConstituents } : {}),
            createdAt: new Date(),
          });
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`Fund ${fund.slug}: ${message}`);
    }
  }

  const publishSnapshots = () => publishFundSnapshots(db, fundSnapshots);
  if (deferReporting && fundSnapshots.length)
    deferAfterTurn("indexFunds.snapshots", publishSnapshots);
  const snapshotWork = deferReporting
    ? undefined
    : publishSnapshots().catch((err: unknown) => {
        result.errors.push(`Fund snapshots: ${err instanceof Error ? err.message : String(err)}`);
      });
  recordPhaseSubstep(
    "pass3c-redemptions+snapshot.snapshots",
    performance.now() - snapshotsStartedAt
  );
  mark("pass3c-redemptions+snapshot");
  // Step 6: one NPP cohort invests each turn with its full interval budget.
  const { processNPPFundInvestments, NPP_FUND_INVESTMENT_INTERVAL } =
    await import("@/lib/indexFunds/nppInvesting");
  const nppCohortInterval = Math.max(
    1,
    Math.floor(options?.nppCohortInterval ?? NPP_FUND_INVESTMENT_INTERVAL)
  );
  const runNppInvesting = currentTurn > 0 && options?.nppInvestingEnabled !== false;
  const activeFunds = [...settledFunds.values()].filter((fund) => fund.status === "active");
  if (runNppInvesting && !completedSubhourStep("nppFundInvesting")) {
    try {
      const nppResult = await processNPPFundInvestments(db, {
        currentTurn,
        budgetMultiplier: options?.nppBudgetMultiplier ?? NPP_FUND_INVESTMENT_INTERVAL,
        cohortInterval: nppCohortInterval,
        preloaded: {
          activeFunds,
          gameConfig: liquidityConfig,
          ledgerShadow: liquidityConfig?.ledgerShadow === true,
          thresholds: bondDeployThresholds,
          turnLengthMinutes,
          ratesByCurrency,
        },
      });
      result.nppsProcessed = nppResult.nppsProcessed;
      result.nppInvested = nppResult.totalInvested;
      const changed = [
        ...(nppResult.subscriptionDeltas ?? []).map(({ fundId }) => fundId),
        ...(nppResult.redemptionFundIds ?? []),
      ];
      for (const id of changed) {
        if (settledFunds.get(id)?.sponsorCorporationId) dirtyFunds.add(id);
      }
      if (nppResult.errors.length > 0) {
        result.errors.push(...nppResult.errors);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`NPP investing: ${message}`);
    }
  }
  mark("step6-nppInvesting");

  await Promise.all([
    (async () => {
      try {
        const { chargeSponsorExpenseFees } =
          await import("@/lib/indexFunds/sponsorship/expenseFees");
        await refreshDirtyFunds();
        const feeFunds = [...settledFunds.values()].filter((fund) => fund.status === "active");
        const fees = await chargeSponsorExpenseFees(db, feeFunds, currentTurn, {
          txThresholds: bondDeployThresholds,
          exchangeRates,
          bondPrincipalByFundId: await refreshFeeBondPrincipal(
            db,
            feeFunds,
            exchangeRates,
            bondPrincipalByFundId,
            changedRedemptionFundIds
          ),
        });
        result.expenseFeesCharged = fees.fundsCharged;
        result.expenseFeeAnchor = fees.totalFeeAnchor;
      } catch (err) {
        result.errors.push(`Expense fees: ${err instanceof Error ? err.message : String(err)}`);
      }
    })(),
    (async () => {
      try {
        const { advanceWindDowns } = await import("@/lib/indexFunds/sponsorship/windUp");
        const windDown = await advanceWindDowns(db, currentTurn, { forexEnabled });
        result.windDownsAdvanced = windDown.fundsProcessed;
        result.windDownsCompleted = windDown.fundsCompleted;
        if (windDown.errors.length > 0) result.errors.push(...windDown.errors);
      } catch (err) {
        result.errors.push(`Wind-up: ${err instanceof Error ? err.message : String(err)}`);
      }
    })(),
  ]);
  mark("step7-sponsorship");

  // Step 8: refresh bounded executable equity quotes after every other fund
  // mutation has settled. Disabling the gate cancels and refunds prior bids in
  // the same pass, providing an immediate rollback path.
  try {
    if (refreshEquityQuotes && !completedSubhourStep("equityLiquidity")) {
      const liquidity = await refreshFundEquityLiquidityQuotes({
        db,
        turn: currentTurn,
        exchangeRates,
        candidateCorps,
        bondDeployThresholds,
        turnLengthMinutes,
        equityLiquidityEnabled,
      });
      result.equityLiquidityQuotePairs = liquidity.quotePairs;
      result.equityLiquidityDepthAnchor = liquidity.depthAnchor;
    } else if (!equityLiquidityEnabled) {
      // Cancel stale quotes immediately when the facility is disabled.
      await refreshEquityLiquidityFacility({
        db,
        turn: currentTurn,
        enabled: false,
        funds: [],
        listings: [],
        totalListings: 0,
        thresholds: bondDeployThresholds,
        turnLengthMinutes,
        ratesByCurrency,
      });
    }
  } catch (err) {
    result.errors.push(`Equity liquidity: ${err instanceof Error ? err.message : String(err)}`);
  }
  mark("step8-equityLiquidity");
  await snapshotWork;
  if (!deferReporting && crossFundBondResults.size)
    await flushTurnFinancialLog(db, "fund", currentTurn);

  if (timingOn) {
    const total = passTimings.reduce((s, [, ms]) => s + ms, 0);
    console.log(`[indexfund-timing] total=${total}ms ${JSON.stringify(passTimings)}`);
  }

  return result;
}
