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
 *   Step 6: NPP fund investing, throttled by NPP_FUND_INVESTMENT_INTERVAL.
 *   Step 7: sponsored expense fees and wind-down.
 *
 * The HTTP
 * route `/api/cron/index-fund` is a manual/debug entry point and is not
 * registered in `src/lib/cron.ts`.
 */

import { withBondPoolLedgerSnapshot } from "@/lib/bonds/marketPoolLedger";
import {
  recoverAllQueuedPayouts,
  queuedRedemptionHolderKey,
  loadQueuedPayoutAuditContext,
} from "./queuedPayoutSettlement";
import { recoverAllFundFloatSettlements } from "./fundFloatSettlement";
import { type FloatAuditContext } from "./fundFloatTradePlan";
export { executeFundShareBuy, type FundShareBuyBatch } from "./fundFloatBuyExecution";
import {
  processQueuedRedemptions,
  prepareQueuedRedemptionPass,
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
import type { Db } from "mongodb";
import type { IndexFund, IndexFundTransaction } from "@/lib/db/types";
import {
  listFundsByIds,
  listActiveFunds,
  listServiceableFunds,
  updateFundNav,
  updateFundNavsBulk,
  type FundNavUpdate,
  insertFundSnapshotsBulk,
  setFundStatus,
  insertFundTransactionsBulk,
} from "@/lib/indexFunds/fundQueries";
import { calculateBackingRatio } from "@/lib/indexFunds/unitAccounting";
import { loadActiveWaiverIds, resolveDueListingPetitions } from "./petitions/service";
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
import { deployBondReserveFromCash } from "@/lib/indexFunds/fundBondReserve";
import { lazyFundBondCandidates } from "@/lib/bonds/fundBondCandidates";
import { loadBondPoolsByCurrency } from "@/lib/bonds/marketPool";
import type { BondMarketPool } from "@/lib/db/types";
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
  applyMarkToMarketIfNeeded,
  shouldRebalanceIndexFundConstituents,
  shouldRunCrossFundRebalancing,
  rebalanceFundToTarget,
  rebalanceConstituents,
  type FundCronResult,
} from "./fundCronRebalance";
import { loadEquityPoolsByCurrency } from "@/lib/equities/marketPool";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { isStaggeredTurn } from "@/lib/turn/staggerPhase";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { emitTxBulk, type TxInput } from "@/lib/financialTxLog/emit";
import type { EquityMarketPool, ShareOrder } from "@/lib/db/types";
import { workerConfig } from "@/lib/config/worker";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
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
    await updateFundNavsBulk(
      db,
      ready.map((p) => ({ fundId: p.fund._id, update: p.navUpdate }))
    );
  } catch {
    for (const p of ready) {
      try {
        await updateFundNav(db, p.fund._id, p.navUpdate);
      } catch (err) {
        failed.set(p.fund._id.toString(), err instanceof Error ? err.message : String(err));
      }
    }
  }
  const statusFailed = new Map<string, string>();
  for (const p of ready) {
    if (!p.statusChange || failed.has(p.fund._id.toString())) continue;
    try {
      if (p.statusChange.reason) {
        await setFundStatus(db, p.fund._id, p.statusChange.status, p.statusChange.reason);
      } else {
        await setFundStatus(db, p.fund._id, p.statusChange.status);
      }
    } catch (err) {
      statusFailed.set(p.fund._id.toString(), err instanceof Error ? err.message : String(err));
    }
  }
  return prepared.map((p): NavPreparation => {
    if (p.kind !== "ready") return p;
    const id = p.fund._id.toString();
    const message = failed.get(id) ?? statusFailed.get(id);
    return message === undefined ? p : { kind: "error", error: `Fund ${p.fund.slug}: ${message}` };
  });
}

/**
 * Run the full index-fund cron cycle.
 *
 * Pass 1 marks holdings and recomputes NAV; Pass 2 recomputes constituents
 * on the financial-day cadence; Pass 3 two-sided rebalances (including float
 * buys); Pass 3b cross-fund market; Pass 3c redemptions and snapshot;
 * Step 6 NPP investing (throttled by NPP_FUND_INVESTMENT_INTERVAL); Step 7
 * sponsored fees and wind-down.
 */
export interface IndexFundCronOptions {
  currentTurn?: number;
  heavyPassCadence?: "alternating" | "every-turn";
  /** Test seam: claim budget for the queued-redemption pass. */
  queuedRedemptionClaimsPerPass?: number;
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
  const { deployBondReserves, refreshEquityQuotes } = getIndexFundHeavyPasses(options);

  try {
    await recoverAllFundFloatSettlements(db);
    result.redemptionsPaid += (await recoverAllQueuedPayouts(db, currentTurn)).recovered;
  } catch (error) {
    result.errors.push(
      `Fund settlement recovery: ${error instanceof Error ? error.message : String(error)}`
    );
    // Do not reprice or trade against a fund whose original payout is incomplete.
    return result;
  }

  // Env-gated pass-level timing (SIM_CORP_TIMING=1), same mechanism as the
  // corporation/NPP turn phases - zero-cost when off.
  const timingOn = workerConfig.simCorpTiming();
  const passTimings: Array<[string, number]> = [];
  let _tPrev = timingOn ? Date.now() : 0;
  // Always feeds the persisted phase sub-steps.
  const steps = substepMarker();
  const mark = (label: string): void => {
    steps.mark(label);
    if (!timingOn) return;
    const nowMs = Date.now();
    passTimings.push([label, nowMs - _tPrev]);
    _tPrev = nowMs;
  };

  const liquidityConfig = await gameConfigCollection(db).findOne(
    { _id: "default" },
    {
      projection: {
        indexFundBondLiquidityEnabled: 1,
        domesticSovereignBondCoverageEnabled: 1,
        equityLiquidityFacilityEnabled: 1,
      },
    }
  );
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
  const [forexEnabled, exchangeRates, candidateCorps, serviceableFunds] = await Promise.all([
    isForexEnabled(),
    loadExchangeRates(db),
    loadIndexFundCandidateCorporations(db),
    listServiceableFunds(db),
  ]);
  const floatCorps = candidateCorps.filter((corp) => (corp.publicFloat ?? 0) > 0);
  const absorptionRemainingByCorpId = new Map(
    floatCorps.map((corp) => [
      corp._id.toString(),
      calculateHourlyPublicFloatAbsorptionCap({
        totalShares: corp.totalShares,
        publicFloat: corp.publicFloat ?? 0,
      }),
    ])
  );
  const redemptionServiceFundIds = serviceableFunds.map((fund) => fund._id);
  // A background country's national index is cash marked to its
  // output index by the macro kernel: it owns no equities or bonds, so it
  // skips NAV, bond deployment and rebalancing and is only served below for
  // its redemption queue and snapshot.
  let funds = serviceableFunds.filter((fund) => !fund.nationalIndex);
  // Load valuation side ledgers once before Pass 1 so NAV includes committed
  // bid escrow and counts queued redemption units as the claims they are.
  const [
    openOrdersEscrowByFundId,
    queuedUnitsByFundId,
    initialBondPrincipalByFundId,
    bondDeployThresholds,
    turnLengthMinutes,
    bondSettleInTransaction,
  ] = await Promise.all([
    loadOpenOrdersEscrowByFundId(db, redemptionServiceFundIds),
    loadQueuedRedemptionUnitsByFundId(db, redemptionServiceFundIds),
    sumFundBondHoldingsByFundId(db, funds, exchangeRates),
    loadTxThresholds(db),
    loadTurnLengthMinutes(db),
    assertTransactionSupportAtBoot().catch(() => false),
  ]);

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
        const workingFund = await applyMarkToMarketIfNeeded(
          db,
          fund,
          candidateCorps,
          exchangeRates
        );

        const bondPrincipalAnchor =
          initialBondPrincipalByFundId.get(workingFund._id.toString()) ?? 0;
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

  // Pass 1b: deploy bond reserves in the original stable fund order. Funds
  // compete for shared public float, so the loop stays sequential; the issue
  // read, the rating table and the pool snapshot are loaded once for the pass
  // and followed with each settled purchase, instead of one scan per fund.
  const bondCandidates = lazyFundBondCandidates(db);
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
        const bondDeploy = await deployBondReserveFromCash(
          db,
          preparation.fund,
          preparation.bondPrincipalAnchor,
          {
            liquidityTargetEnabled: bondLiquidityEnabled,
            turn: currentTurn,
            thresholds: bondDeployThresholds,
            turnLengthMinutes,
            settleInTransaction: bondSettleInTransaction,
            bondCandidates,
            bondPools,
            fxRates: loadBondFxRates,
            ledgerSink: bondLedgerEntries,
          }
        );
        if (bondDeploy.deployedAnchor > 0) {
          result.bondDeployments++;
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

  // Publish every deployed fund's NAV in one read and one bulk write.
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
  for (const fund of await listActiveFunds(db)) {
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

  // A7 part 2: settle every petition whose deadline has passed BEFORE the
  // screen runs, so a waiver granted this turn is honoured by this turn's
  // rebalance rather than sitting inert until the next one.
  try {
    await resolveDueListingPetitions(db, currentTurn);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result.errors.push(`Listing petitions: ${message}`);
  }
  const waivedIds = await loadActiveWaiverIds(db, currentTurn);

  // One bulk insert for every fund's rebalance record instead of one per fund.
  const rebalanceRecords: Omit<IndexFundTransaction, "_id">[] = [];
  for (const fund of funds) {
    // Bond funds hold no equities, so they are never due.
    if (!rebalanceDue(fund)) continue;

    try {
      const outcome = await rebalanceConstituents(
        db,
        fund,
        candidateCorps,
        exchangeRates,
        currentTurn,
        waivedIds,
        rebalanceRecords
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
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`Fund ${fund.slug} rebalance: ${message}`);
    }
  }

  try {
    await insertFundTransactionsBulk(db, rebalanceRecords);
  } catch (err) {
    result.errors.push(`Rebalance records: ${err instanceof Error ? err.message : String(err)}`);
  }

  mark("pass2-targetWeights+absorb");
  // Pass 3: two-sided rebalance toward target weights (sell overweight, buy underweight).
  // This only runs after target weights are recomputed; otherwise funds can churn
  // the same holdings every turn and repeatedly hit short-window order flow.
  const capRemainingByCorpId = new Map(absorptionRemainingByCorpId);
  if (rebalancedFundIds.size > 0) {
    const rebalancing = (await listActiveFunds(db)).filter((fund) => {
      const id = String(fund._id);
      return navReady.has(id) && rebalancedFundIds.has(id) && !queuedUnitsByFundId.has(id);
    });
    // One bond scan and one audit-context load for the whole pass. Float trades
    // settle equities only and the audit inputs are fixed for the turn, so
    // neither can change between funds.
    let bondPrincipalByFundId: Map<string, number> | undefined;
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
      [bondPrincipalByFundId, sharedAudit, equityPools, openBidsByFundId] = await Promise.all([
        sumFundBondHoldingsByFundId(db, rebalancing, exchangeRates),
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
    for (const fund of rebalancing) {
      try {
        const r = await rebalanceFundToTarget(
          db,
          fund,
          candidateCorps,
          exchangeRates,
          capRemainingByCorpId,
          currentTurn,
          {
            audit: sharedAudit,
            bondPrincipalAnchor: bondPrincipalByFundId?.get(fund._id.toString()),
            ...(equityPools ? { equityPools } : {}),
            resolveSellTurn,
            ...(openBidsByFundId
              ? { openBids: openBidsByFundId.get(fund._id.toString()) ?? [] }
              : {}),
            resolveSellRates,
            ...(options?.reuseRebalanceReads !== false
              ? {
                  txThresholds: bondDeployThresholds,
                  turnLengthMinutes,
                }
              : {}),
          }
        );
        result.floatPurchases += r.buys;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result.errors.push(`Fund ${fund.slug} rebalance: ${message}`);
      }
    }
  }

  mark("pass3-rebalance");
  // Pass 3b: cross-fund rebalancing market. Runs on the daily rebalance cadence
  // (when Pass 2 moves target weights), over NAV-ready funds only, so overweight
  // funds can sell directly to underweight fund buyers.
  if (shouldRunCrossFundRebalancing(currentTurn)) {
    try {
      const rebalFunds = (await listActiveFunds(db)).filter(
        (fund) =>
          fund.kind !== "bond" &&
          fund.mandate?.mode !== "picked_stocks" &&
          navReady.has(String(fund._id)) &&
          !queuedUnitsByFundId.has(fund._id.toString())
      );
      const bondPrincipalByFundId = await sumFundBondHoldingsByFundId(
        db,
        rebalFunds,
        exchangeRates
      );

      const crossPlans = planFundCrossRebalancing({
        funds: rebalFunds,
        corps: candidateCorps,
        exchangeRates,
        bondPrincipalByFundId,
      });

      if (crossPlans.length > 0) {
        const crossResult: CrossRebalanceResult = await executeFundCrossRebalancing(
          db,
          crossPlans,
          currentTurn
        );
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
  funds = await listFundsByIds(db, redemptionServiceFundIds);
  // Snapshots are upserts keyed by (fund, turn); one bulk write replaces one per fund.
  const fundSnapshots: Parameters<typeof insertFundSnapshotsBulk>[1] = [];
  // One claim budget for the whole pass, split evenly over the funds still
  // waiting so an early fund's queue cannot starve the rest. Claims a fund does
  // not use roll forward to the funds after it. Funds are served in stable-id
  // order rotated by turn, so with more queued funds than claims the funds left
  // out this turn are first in line on a later one. Snapshots below keep the
  // original fund order.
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
  // Queue rows, holder documents, rates and the audit context for every fund
  // this pass will serve: one read each, instead of one set per fund.
  const redemptionPassContext =
    claimOrder.length > 0
      ? await prepareQueuedRedemptionPass(
          db,
          claimOrder.flatMap((fundId) => {
            const fund = fundsById.get(fundId);
            return fund ? [fund] : [];
          }),
          forexEnabled,
          undefined,
          loadPassAudit
        )
      : undefined;
  const allClaimsFit =
    claimOrder.reduce(
      (count, fundId) => count + (redemptionPassContext?.pendingByFundId.get(fundId)?.length ?? 0),
      0
    ) <= claimsPerPass;
  // When the budget covers every queued row, each fund can claim its own rows
  // while a shared holder still waits for the prior fund's settlement.
  // Budgeted passes keep their rotated claim order and roll unused claims on.
  const activeRedemptions = new Set<Promise<void>>();
  const settlementByHolder = new Map<string, Promise<void>>();
  const redemptionOutcomes: Array<Promise<{ paid: number } | { error: string; fundId: string }>> =
    [];
  for (const fundId of claimOrder) {
    const fund = fundsById.get(fundId)!;
    const holders = new Set(
      redemptionPassContext?.pendingByFundId.get(fundId)?.map(queuedRedemptionHolderKey)
    );
    const predecessors = new Set(
      [...holders].flatMap((key) => {
        const settlement = settlementByHolder.get(key);
        return settlement ? [settlement] : [];
      })
    );
    if (predecessors.size > 0) await Promise.all(predecessors);
    if (activeRedemptions.size >= REDEMPTION_FINALIZATION_LANES)
      await Promise.race(activeRedemptions);

    const allotted = allClaimsFit
      ? (redemptionPassContext?.pendingByFundId.get(fundId)?.length ?? 0)
      : queuedRedemptionClaimShare(claimsLeft, queuedFundsLeft);
    const share = { claimsLeft: allotted };
    queuedFundsLeft--;
    let finishClaims!: () => void;
    const claimsFinished = new Promise<void>((resolve) => {
      finishClaims = resolve;
    });
    const outcome = processQueuedRedemptions(
      db,
      fund,
      forexEnabled,
      currentTurn,
      true,
      share,
      redemptionPassContext,
      finishClaims
    )
      .then((paid) => ({ paid }))
      .catch((err) => ({
        fundId,
        error: `Fund ${fund.slug}: ${err instanceof Error ? err.message : String(err)}`,
      }))
      .finally(finishClaims);
    redemptionOutcomes.push(outcome);
    const settlement = outcome.then(() => {
      activeRedemptions.delete(settlement);
      for (const key of holders) {
        if (settlementByHolder.get(key) === settlement) settlementByHolder.delete(key);
      }
    });
    activeRedemptions.add(settlement);
    for (const key of holders) settlementByHolder.set(key, settlement);

    if (!allClaimsFit) {
      await claimsFinished;
      claimsLeft -= allotted - share.claimsLeft;
    }
  }
  for (const outcome of await Promise.all(redemptionOutcomes)) {
    if ("paid" in outcome) result.redemptionsPaid += outcome.paid;
    else {
      result.errors.push(outcome.error);
      redemptionFailedFundIds.add(outcome.fundId);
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
                .filter((fund) => queuedUnitsByFundId.has(fund._id.toString()))
                .map((fund) => fund._id)
            )
          ).map((fund) => [fund._id.toString(), fund])
        )
      : new Map<string, IndexFund>();
  for (const fund of funds) {
    // A failed redemption pass skips the fund's snapshot, as before.
    if (redemptionFailedFundIds.has(fund._id.toString())) continue;
    try {
      // `funds` was just re-read above and nothing writes between, so a fund
      // with no queued units snapshots that document. A fund the redemption
      // processor could have mutated is read once for the whole batch, above,
      // instead of one round trip inside this loop per fund.
      const hasQueuedRedemptions = queuedUnitsByFundId.has(fund._id.toString());
      if (currentTurn > 0) {
        const finalFund = hasQueuedRedemptions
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
            targetConstituents: finalFund.targetConstituents,
            createdAt: new Date(),
          });
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`Fund ${fund.slug}: ${message}`);
    }
  }

  try {
    await insertFundSnapshotsBulk(db, fundSnapshots);
  } catch (err) {
    result.errors.push(`Fund snapshots: ${err instanceof Error ? err.message : String(err)}`);
  }

  recordPhaseSubstep(
    "pass3c-redemptions+snapshot.snapshots",
    performance.now() - snapshotsStartedAt
  );
  mark("pass3c-redemptions+snapshot");
  // Step 6: NPP fund investments (GDP-proportional budget allocation).
  // Throttled to every NPP_FUND_INVESTMENT_INTERVAL turns - the biggest
  // per-turn write-volume phase - investing that many turns' worth at once so
  // net investment is unchanged (see processNPPFundInvestments's budget-
  // multiplier). Turn <= 0 (ad-hoc callers/tests) always runs at multiplier 1.
  const { processNPPFundInvestments, NPP_FUND_INVESTMENT_INTERVAL } =
    await import("@/lib/indexFunds/nppInvesting");
  const runNppInvesting = currentTurn <= 0 || currentTurn % NPP_FUND_INVESTMENT_INTERVAL === 0;
  if (runNppInvesting) {
    try {
      const nppResult = await processNPPFundInvestments(db, {
        currentTurn,
        budgetMultiplier: currentTurn > 0 ? NPP_FUND_INVESTMENT_INTERVAL : 1,
      });
      result.nppsProcessed = nppResult.nppsProcessed;
      result.nppInvested = nppResult.totalInvested;
      if (nppResult.errors.length > 0) {
        result.errors.push(...nppResult.errors);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push(`NPP investing: ${message}`);
    }
  }
  mark("step6-nppInvesting");

  // Step 7 (A5): sponsored funds. Fees are charged AFTER NAV has been remarked
  // this pass, so AUM is the current value rather than last turn's. Wind-downs
  // run last because completing one deletes the fund from every earlier pass's
  // working set.
  try {
    const { chargeSponsorExpenseFees } = await import("@/lib/indexFunds/sponsorship/expenseFees");
    const activeFunds = await listActiveFunds(db);
    const fees = await chargeSponsorExpenseFees(db, activeFunds, currentTurn);
    result.expenseFeesCharged = fees.fundsCharged;
    result.expenseFeeAnchor = fees.totalFeeAnchor;
  } catch (err) {
    result.errors.push(`Expense fees: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const { advanceWindDowns } = await import("@/lib/indexFunds/sponsorship/windUp");
    const windDown = await advanceWindDowns(db, currentTurn, { forexEnabled });
    result.windDownsAdvanced = windDown.fundsProcessed;
    result.windDownsCompleted = windDown.fundsCompleted;
    if (windDown.errors.length > 0) result.errors.push(...windDown.errors);
  } catch (err) {
    result.errors.push(`Wind-up: ${err instanceof Error ? err.message : String(err)}`);
  }
  mark("step7-sponsorship");

  // Step 8: refresh bounded executable equity quotes after every other fund
  // mutation has settled. Disabling the gate cancels and refunds prior bids in
  // the same pass, providing an immediate rollback path.
  try {
    if (refreshEquityQuotes) {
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
      const fxByCurrency = new Map<CurrencyCode, number>(
        Object.entries(exchangeRates)
          .filter(([, rate]) => typeof rate === "number" && rate > 0)
          .map(([code, rate]) => [code as CurrencyCode, rate as number])
      );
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
      });
      result.equityLiquidityQuotePairs = liquidity.quotePairsPlaced;
      result.equityLiquidityDepthAnchor = liquidity.bidDepthAnchor + liquidity.askDepthAnchor;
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
      });
    }
  } catch (err) {
    result.errors.push(`Equity liquidity: ${err instanceof Error ? err.message : String(err)}`);
  }
  mark("step8-equityLiquidity");

  if (timingOn) {
    const total = passTimings.reduce((s, [, ms]) => s + ms, 0);
    console.log(`[indexfund-timing] total=${total}ms ${JSON.stringify(passTimings)}`);
  }

  return result;
}
