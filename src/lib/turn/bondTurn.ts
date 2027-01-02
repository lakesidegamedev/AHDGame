import { readSovereignActionCandidates } from "./bondTurnSovereignChecks";
import {
  loadActiveBondInputs,
  loadBondCorporations,
  loadFrozenBondQuotes,
  publishBondMarketUpdates,
} from "./bondTurnInputs";
import { bondIncomeCredits, bondIncomePayees, convertBondIncome } from "./bondTurnIncome";
import { loadIncomePayoutReferenceContext } from "@/lib/budget/incomePayoutContext";
import { batchSovereignMaturityRefunding } from "@/lib/bonds/sovereignMaturityRefunding";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { runtimeConfig } from "@/lib/config/runtime";
import {
  bondSettlementComponents,
  packBondSettlementComponents,
} from "./rules/bondSettlementComponents";
import { logger } from "@/lib/observability/logger";
import { sovereignCouponClaimsCollection } from "@/lib/db/repositories/sovereignCouponClaims";
import type { SovereignCouponClaimRecord } from "@/lib/banking/sovereignCouponPrefetch";
import { frozenBondTurnInput, settleBondTurnBatches } from "./frozenBondTurnInput";
import { hasNegativeBondIssuer } from "./bondTurnDefaultGate";
import { withTurnValueSettlement, readTurnValueSettlement } from "./withTurnValueSettlement";
import { recordBondCouponFees } from "./bondCouponFeeHistory";
import { readFundedBankMaturityCash } from "./bondTurnBankMaturityCash";
/**
 * Bond turns settle coupons and principal while preserving holder denominations.
 * processBondTurn shares one monetary quote snapshot across payout conversions.
 */
import { loadPoolCashPerFaceByCountry } from "@/lib/bonds/sovereignPrimarySettlement";
import { recordPhaseSubstep, substepMarker } from "@/lib/observability/phaseSubsteps";
import { withSettlementReadSnapshot } from "@/lib/banking/settlementReadSnapshot";
import {
  withSovereignPricingSnapshot,
  invalidateSovereignPricingSnapshot,
} from "@/lib/bonds/sovereignPricingSnapshot";
import { roundedAggregateCredit } from "@/lib/bonds/rules/roundedAggregateCredit";
import {
  loadSovereignMaturityWave,
  planSovereignMaturityWave,
  prepareSovereignPublicFloatNovationWave,
} from "@/lib/bonds/sovereignMaturityWave";
import { loadSovereignMaturityLiveTargets } from "@/lib/bonds/sovereignMaturityPayoutTargets";
import {
  applyNovatedWaveResidualsAndMaturedFace,
  attachNovationQuotesToBonds,
} from "@/lib/bonds/publicFloatSovereignNovation";
import { getDb } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import type { Bond, Corporation, CentralBank, GameConfig } from "@/lib/db/types";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { BOND_DEFAULT_CREDIT_PENALTY_TURNS } from "@/lib/constants/bonds";
import {
  getNationalBudgetId,
  isCorporateBond,
  issueScheduledSovereignBondSeries,
} from "@/lib/bonds/sovereign";
import {
  prefetchSovereignCountryMaturityState,
  settleSovereignBondMaturityBond,
  type SovereignCountryMaturityPrefetch,
} from "@/lib/bonds/sovereignMaturityBond";
import { callExcessCashSovereignBonds } from "@/lib/bonds/sovereignEarlyCall";
import {
  settleFundedSovereignMaturityWaves,
  settleSovereignMaturityWaves,
} from "@/lib/bonds/sovereignMaturityBatch";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getGameState } from "@/lib/gameState";
import {
  upcomingSovereignFace,
  SOVEREIGN_ISSUANCE_INTERVAL_TURNS,
} from "@/lib/bonds/rules/sovereignCash";
import { loadResetTreasuryCashTargetsFromGameState } from "@/lib/resetFinance/treasuryTarget";
import { distributeConversionSpreadsBatch } from "@/lib/currency/marketMaker";
import { creditIncomeAfterTax } from "@/lib/budget/incomePayout";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { fireBondDefaultPulse } from "@/lib/corporations/sentimentEvents";
import { processSovereignImfFacilityPayments } from "@/lib/sovereignDefault/imfSovereignFacilityTurn";
import { processSovereignRecoveryTurn } from "@/lib/sovereignDefault/recovery/recoveryTurn";
import { processSovereignLegislativeTurn } from "@/lib/sovereignDefault/legislative/legislativeTurn";
import { processCrisisAutoActions } from "@/lib/sovereignDefault/crisisAutoAction";
import {
  coverBondShortfallsFromEscrow,
  filterInsolventCorps,
  resolveBondCurrency,
  rollbackDefaultedIssuerMaturityFlows,
  indexActiveCorporateBondsByIssuer,
  type BondMaturityFlow,
} from "./bondTurnHelpers";
import {
  deferTurnFinancialLog,
  emitBondTurnLedger,
  prepareBondTurnLedger,
  snapshotBondHistory,
  type PartialTxEntry,
} from "./bondTurnLedger";
import { autoResolveLingeringDefaults, loadLingeringDefaultIds } from "./bondTurnAutoResolve";
import { loadBondPoolLedgerContext } from "@/lib/bonds/marketPoolLedger";
import { creditBondPool } from "@/lib/bonds/marketPool";
import { processBondMarketPoolTurn } from "@/lib/bonds/marketPoolTurn";
import { placeUnsoldBondUnits, settlePlacementProceeds } from "@/lib/bonds/primaryMarket";
import { readCapturedSovereignIssuance } from "./bondTurnIssuance";
import { payNppBondReturns, type NppBondReturns } from "./nppBondCash";
import { KeyedQueue, runInLanes } from "@/lib/turn/settlementLanes";
import type { BondTurnResult, SovereignMaturityPlan } from "./bondTurnTypes";
import { accrueBondCoupons, bankPropBookCouponCashOps } from "./bondTurnCoupons";
import { resolveBondMaturitiesAndDefaults, payMaturedBonds } from "./bondTurnMaturities";
import { loadExpectedInflationByCountryForBonds } from "@/lib/bonds/expectedInflationSpread";
import { createSovereignMaturityPlanner } from "./bondTurnSovereignPlan";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { buildPrimeRateByCountry } from "@/lib/centralBank/helpers";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { newScandal } from "@/lib/corporations/board/scandals";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import type { Document } from "mongodb";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";

/** Concurrent sovereign maturity settlements; one Treasury still runs one at a time. */
const SOVEREIGN_MATURITY_LANES = 12;
const CORPORATE_SETTLEMENT_LANES = 8;

async function waitForBondWork<const T extends readonly unknown[]>(
  inputs: T
): Promise<{
  -readonly [K in keyof T]: Awaited<T[K]>;
}> {
  try {
    return await Promise.all(inputs);
  } catch (error) {
    // Report failure only after all started settlement writes have drained.
    await Promise.allSettled(inputs);
    throw error;
  }
}

export type { BondTurnResult } from "./bondTurnTypes";

/** Settle bond income and maturities, reprice active series and resolve defaults. */
export async function processBondTurn(
  turn: number,
  config?: BondTurnConfig
): Promise<BondTurnResult> {
  const db = await getDb();
  const previous = await readTurnValueSettlement<BondTurnResult>(db, "bond-turn-complete", turn);
  if (previous.applied) {
    deferTurnFinancialLog(db, "bond", turn);
    return previous.result!;
  }
  try {
    const result = await withSovereignPricingSnapshot(() =>
      withSettlementReadSnapshot(() => processBondTurnInScope(db, turn, previous.worldId, config))
    );
    const completed = await withTurnValueSettlement(
      db,
      "bond-turn-complete",
      turn,
      async () => result,
      { sourceKey: String(turn), expectedWorldId: previous.worldId }
    );
    deferTurnFinancialLog(db, "bond", turn);
    deferAfterTurn("bondTurn.frozenInputCleanup", async () => {
      await bankMoneyMovesCollection(db).deleteMany({
        kind: "frozen-bond-turn-input",
        turn,
        worldId: previous.worldId,
      });
    });
    return completed;
  } catch (error) {
    const winner = await readTurnValueSettlement<BondTurnResult>(db, "bond-turn-complete", turn);
    if (winner.applied && winner.worldId === previous.worldId) return winner.result!;
    throw error;
  }
}

type BondTurnConfig = Pick<
  GameConfig,
  | "treasuryCashLedgerEnabled"
  | "fiscalScaleStage"
  | "sovereignRolloverConsolidationEnabled"
  | "sovereignEarlyCallEnabled"
  | "consumerInflationExpectationsEnabled"
  | "bondPoolDepositAllocationEnabled"
> & {
  captureSovereignCashProceeds?: boolean;
};

function deferBondHistory({
  fundedCouponCash,
  couponClaimsByBond,
  ...snapshot
}: Omit<Parameters<typeof snapshotBondHistory>[0], "activeBonds"> & {
  activeBonds: Pick<Bond, "_id" | "marketPrice" | "issuedAtTurn">[];
  fundedCouponCash: boolean;
  couponClaimsByBond: ReadonlyMap<string, number>;
}) {
  const { db, turn } = snapshot;
  deferAfterTurn("bondTurn.bondHistory", async () => {
    const settledCouponClaims = await withTurnValueSettlement(
      db,
      "bond-paid-coupons",
      turn,
      async (tx) => {
        const paid = new Map(couponClaimsByBond);
        if (fundedCouponCash) {
          const rows = await sovereignCouponClaimsCollection<SovereignCouponClaimRecord>(tx)
            .find(
              { $or: [{ settledTurn: turn }, { lastPartialTurn: turn }] },
              {
                projection: {
                  settledTurn: 1,
                  lastPartialTurn: 1,
                  lastPartialAmountLocal: 1,
                  finalInstallmentLocal: 1,
                  "claim.bondId": 1,
                  "claim.amountLocal": 1,
                  "claim.anchorRate": 1,
                  bondAmountsAnchor: 1,
                },
                batchSize: 500,
              }
            )
            .toArray();
          for (const row of rows) {
            const { claim } = row;
            if (!Number.isFinite(claim.anchorRate) || claim.anchorRate <= 0)
              throw new Error("Paid sovereign coupon valuation is invalid");
            const paidThisTurnLocal =
              row.settledTurn === turn
                ? (row.finalInstallmentLocal ?? claim.amountLocal)
                : row.lastPartialTurn === turn
                  ? (row.lastPartialAmountLocal ?? 0)
                  : 0;
            if (!(paidThisTurnLocal > 0) || !(claim.amountLocal > 0)) continue;
            const share = Math.min(1, paidThisTurnLocal / claim.amountLocal);
            for (const part of row.bondAmountsAnchor ?? [
              { bondId: claim.bondId, amountAnchor: claim.amountLocal / claim.anchorRate },
            ])
              paid.set(part.bondId, (paid.get(part.bondId) ?? 0) + part.amountAnchor * share);
          }
        }
        return [...paid];
      }
    );

    await snapshotBondHistory({
      ...snapshot,
      activeBonds: snapshot.activeBonds as Bond[],
      paidInterestAnchorByBond: new Map(settledCouponClaims),
    });
  });
}

async function processBondTurnInScope(
  db: Awaited<ReturnType<typeof getDb>>,
  turn: number,
  worldId: string,
  config?: BondTurnConfig
): Promise<BondTurnResult> {
  const steps = substepMarker();
  const now = new Date();
  // Start sovereign-crisis reads immediately; they overlap issuance and pool
  // loading and are only consumed after recovery finishes.
  const sovereignActionCandidates = readSovereignActionCandidates(db);
  void sovereignActionCandidates.catch(() => undefined);
  const [forexEnabled, gameState] = await Promise.all([isForexEnabled(), getGameState(db)]);
  const corporationActionsPaused = gameState?.corporationActionsPaused === true;
  const captureSovereignCashProceeds = config?.captureSovereignCashProceeds === true;

  const [, , poolLedgerContext, resetTreasuryTargets] = await Promise.all([
    corporationsCollection(db).updateMany(
      { bondDefaultCreditPenaltyUntilTurn: { $lte: turn } },
      { $unset: { bondDefaultCreditPenaltyUntilTurn: "" }, $set: { updatedAt: now } }
    ),
    issueScheduledSovereignBondSeries(db, turn, now, { preset: gameState?.preset }),
    loadBondPoolLedgerContext(db, turn),
    config?.treasuryCashLedgerEnabled === true
      ? loadResetTreasuryCashTargetsFromGameState(db, gameState)
      : new Map(),
  ]);
  steps.mark("sovereignIssuance");
  // Snapshot new at-par issuance before the placement sweep can add cash to
  // those same bonds. Reconcile tranches convert existing debt, not proceeds.
  const atParIssues: { countryId: string; face: number }[] = [];
  const [issued, treasuryCashRateRows] = await Promise.all([
    captureSovereignCashProceeds
      ? bondsCollection(db)
          .find(
            { issuerType: "sovereign", issuedAtTurn: turn, reconcile: { $ne: true } },
            { projection: { countryId: 1, totalIssued: 1 } }
          )
          .toArray()
      : [],
    config?.treasuryCashLedgerEnabled === true && !poolLedgerContext
      ? exchangeRatesCollection<{ currencyCode: string; rate: number }>(db)
          .find({}, { projection: { currencyCode: 1, rate: 1 }, batchSize: 500 })
          .toArray()
      : null,
  ]);
  for (const bond of issued) {
    if (!bond.countryId || !Number.isSafeInteger(bond.totalIssued) || bond.totalIssued < 0) {
      throw new Error("Sovereign cash capture found an invalid at-par issue");
    }
    atParIssues.push({ countryId: bond.countryId, face: bond.totalIssued });
  }
  // Funded Treasury cash needs a currency valuation even when shadow-ledger
  // publication is off. Keep this additional read strictly behind its flag.
  const treasuryCashRates = treasuryCashRateRows
    ? new Map(treasuryCashRateRows.map((rate) => [rate.currencyCode, rate.rate]))
    : null;
  const authoritativeRates = poolLedgerContext?.rates ?? treasuryCashRates;
  const beforeRecoveryWrite = waitForBondWork([
    processBondMarketPoolTurn(
      db,
      turn,
      now,
      poolLedgerContext,
      {
        treasuryCashLedgerEnabled: config?.treasuryCashLedgerEnabled,
        resetTreasuryTargets,
      },
      {
        depositAllocationEnabled: config?.bondPoolDepositAllocationEnabled === true,
        preset: gameState?.preset,
      }
    ),
    processSovereignImfFacilityPayments(db, turn),
  ]).then(() => {
    steps.mark("marketPools+imfPayments");
  });
  await waitForBondWork([
    beforeRecoveryWrite,
    processSovereignRecoveryTurn(db, turn, beforeRecoveryWrite),
  ]);
  steps.mark("sovereignRecovery");
  // Auto-repudiate countries whose executive decision window has expired
  // (crisisAutoActionAt <= now AND sovereignCrisisState === "crisisPending").
  // Must run before legislativeTurn so countries resolved here are not double-processed.
  const actions = await sovereignActionCandidates;
  if (actions.crisis) await processCrisisAutoActions(db, Date.now(), turn);
  steps.mark("crisisAutoActions");
  if (actions.legislative) await processSovereignLegislativeTurn(db, Date.now(), turn);
  if (config?.treasuryCashLedgerEnabled === true && config?.sovereignEarlyCallEnabled === true) {
    await callExcessCashSovereignBonds(db, turn, resetTreasuryTargets);
  }
  invalidateSovereignPricingSnapshot();
  steps.mark("sovereignLegislative");

  let prefetchedBonds: Bond[] | undefined;
  let prefetchedCorps: ReturnType<typeof loadBondCorporations> | undefined;
  const lingeringDefaults = corporationActionsPaused
    ? undefined
    : loadLingeringDefaultIds(db, turn);
  void lingeringDefaults?.catch(() => undefined);
  const [activeBonds, centralBanks, funds, pricing, expectedInflationByCountry] =
    await waitForBondWork([
      frozenBondTurnInput(
        db,
        "bonds",
        turn,
        (tx) => loadActiveBondInputs(tx, turn, config?.treasuryCashLedgerEnabled === true),
        worldId,
        (bonds) => {
          prefetchedCorps = loadBondCorporations(db, bonds);
          void prefetchedCorps.catch(() => undefined);
          prefetchedBonds = bonds;
        }
      ),
      centralBanksCollection(db)
        .find({})
        .project<Pick<CentralBank, "_id" | "countryId" | "primeRate" | "monetaryAuthorityId">>({
          countryId: 1,
          primeRate: 1,
          monetaryAuthorityId: 1,
        })
        .toArray(),
      indexFundsCollection<Document>(db)
        .find({}, { projection: { anchorCurrencyCode: 1, name: 1 }, batchSize: 500 })
        .toArray(),
      loadFrozenBondQuotes(db, turn, worldId, forexEnabled, gameState?.euroMonetaryUnion),
      config?.consumerInflationExpectationsEnabled === true
        ? loadExpectedInflationByCountryForBonds(db)
        : Promise.resolve(undefined),
    ]);
  steps.mark("load.frozenActiveBonds");

  // Legacy bridge funding must commit before holder credits escape.
  if (gameState?.preset === "1991-default") {
    const { processLegacyFederationServiceTurn } =
      await import("@/lib/world/succession/legacyServiceTurn");
    await processLegacyFederationServiceTurn(db, turn, now, activeBonds);
    const { processContinuingFederationServiceTurn } =
      await import("@/lib/world/succession/continuingServiceTurn");
    await processContinuingFederationServiceTurn(db, turn, now, activeBonds);
  }

  if (activeBonds.length === 0) {
    await recordBondCouponFees(db, turn, new Map(), new Map(), new Map());
    const flows = captureSovereignCashProceeds
      ? await readCapturedSovereignIssuance(db, turn, config?.treasuryCashLedgerEnabled === true, {
          atParIssues,
          placements: [],
        })
      : null;
    return {
      bondsProcessed: 0,
      couponsPaid: 0,
      bondsMatured: 0,
      bondsDefaulted: 0,
      totalCouponsPaid: 0,
      bondHistorySnapshots: 0,
      bondsAutoRestructured: 0,
      bondsAutoRefinanced: 0,
      ...(flows
        ? {
            sovereignCashProceedsByCountry: Object.fromEntries(
              Object.entries(flows).map(([countryId, flow]) => [countryId, flow.cash])
            ),
            sovereignDebtFaceIssuedByCountry: Object.fromEntries(
              Object.entries(flows).map(([countryId, flow]) => [countryId, flow.face])
            ),
            sovereignCouponPaidByCountry: {},
            sovereignServiceAlreadyFunded: config?.treasuryCashLedgerEnabled === true,
            sovereignMaturityCashPaidByCountry:
              config?.treasuryCashLedgerEnabled === true
                ? await readFundedBankMaturityCash(db, turn)
                : {},
            sovereignDebtFaceRetiredByCountry: {},
          }
        : {}),
    };
  }

  const sovereignMaturityCandidateIds = new Set<string>();
  const dueSovereignBonds: Bond[] = [];
  const corpIdSet = new Set<string>();
  const treasuryCashEnabled = config?.treasuryCashLedgerEnabled === true;
  for (const bond of activeBonds) {
    if (isCorporateBond(bond)) {
      corpIdSet.add(bond.corporationId.toString());
    } else if (bond.issuerType === "sovereign" && !bond.defaulted && turn >= bond.maturityTurn) {
      sovereignMaturityCandidateIds.add(bond._id.toHexString());
      if (
        treasuryCashEnabled &&
        bond.countryId &&
        !bond.holders.some((holder) => holder.bankTreasuryTradeId)
      ) {
        dueSovereignBonds.push(bond);
      }
    }
  }
  const ledgerInputs = prepareBondTurnLedger(db, activeBonds);
  void ledgerInputs.catch(() => undefined);

  const corpIds = [...corpIdSet];
  // Placements can add Treasury cash before maturity settlement.
  const faceDue = config?.treasuryCashLedgerEnabled
    ? upcomingSovereignFace(activeBonds, turn + SOVEREIGN_ISSUANCE_INTERVAL_TURNS)
    : undefined;
  const placementStartedAt = performance.now();
  const placementWork = placeUnsoldBondUnits(db, turn, now, faceDue).finally(() => {
    recordPhaseSubstep("load.placeUnsold.work", performance.now() - placementStartedAt);
  });
  const maturityInputs = Promise.all([
    loadSovereignMaturityWave(db, dueSovereignBonds, placementWork, resetTreasuryTargets, faceDue),
    dueSovereignBonds.length > 0
      ? loadPoolCashPerFaceByCountry(db, config?.fiscalScaleStage)
      : new Map<string, number>(),
  ]);
  void maturityInputs.catch(() => undefined);
  const corpsStartedAt = performance.now();
  const corporationsWork = frozenBondTurnInput<Corporation>(
    db,
    "corporations",
    turn,
    (tx) =>
      activeBonds === prefetchedBonds && prefetchedCorps
        ? prefetchedCorps
        : loadBondCorporations(tx, activeBonds),
    worldId
  ).finally(() => {
    recordPhaseSubstep("load.corporations.frozenInput", performance.now() - corpsStartedAt);
  });
  const [corporations, placement] = await waitForBondWork([corporationsWork, placementWork]);
  const { quoteContext, fxByCurrency, spreadStrengths } = pricing;
  steps.mark("load.corporationsAndPricing");
  const corpMap = new Map(corporations.map((c) => [c._id.toString(), c]));
  const natcorpIds = new Set(
    corporations.filter((c) => !!c.countryOwnerId).map((c) => c._id.toString())
  );
  const activeCorporateBondsByIssuer = indexActiveCorporateBondsByIssuer(activeBonds);
  const cbByCountry = new Map(
    [...buildPrimeRateByCountry(centralBanks)].map(([countryId, primeRate]) => [
      countryId,
      { _id: countryId, countryId, primeRate },
    ])
  );

  // Newly placed units start earning after the servicing snapshot.
  steps.mark("load.placeUnsold");
  if (placement.unitsPlaced > 0) {
    await settlePlacementProceeds(db, placement, fxByCurrency, now);
  }
  steps.mark("loadAndPlacement");

  // Track payments - currency-aware for forex support.
  // `amountAnchor` is ₳ (bond face × units for maturity, or perTurnCouponPayment × units for
  // coupons - both in anchor units). Character / imperial balances live in
  // currencyBalances.personal.<code> per-currency post-forex, so convert via the bond's
  // own denomination FX rate before tagging (Task-18B: `bond.currencyCode` is canonical).
  const charPayments = new Map<string, Map<CurrencyCode, number>>();
  function addCharPayment(charIdStr: string, amountAnchor: number, bondCurrency: CurrencyCode) {
    const fxRate = fxByCurrency.get(bondCurrency);
    const localAmount =
      Number.isFinite(fxRate) && fxRate && fxRate > 0 ? amountAnchor * fxRate : amountAnchor;
    if (!charPayments.has(charIdStr)) {
      charPayments.set(charIdStr, new Map());
    }
    const currMap = charPayments.get(charIdStr)!;
    currMap.set(bondCurrency, (currMap.get(bondCurrency) ?? 0) + localAmount);
  }
  const imperialPayments = new Map<string, Map<CurrencyCode, number>>();
  function addImperialPayment(
    imperialIdStr: string,
    amountAnchor: number,
    bondCurrency: CurrencyCode
  ) {
    const fxRate = fxByCurrency.get(bondCurrency);
    const localAmount =
      Number.isFinite(fxRate) && fxRate && fxRate > 0 ? amountAnchor * fxRate : amountAnchor;
    if (!imperialPayments.has(imperialIdStr)) {
      imperialPayments.set(imperialIdStr, new Map());
    }
    const currMap = imperialPayments.get(imperialIdStr)!;
    currMap.set(bondCurrency, (currMap.get(bondCurrency) ?? 0) + localAmount);
  }
  const fundPaymentsAnchor = new Map<string, number>(); // fundId -> coupon/maturity (₳)
  function addFundPayment(fundIdStr: string, paymentAnchor: number): number {
    if (paymentAnchor <= 0) return 0;
    const previous = fundPaymentsAnchor.get(fundIdStr) ?? 0;
    fundPaymentsAnchor.set(fundIdStr, previous + paymentAnchor);
    return roundedAggregateCredit(previous, paymentAnchor);
  }
  // v3 autonomous NPP bondholders: coupon/maturity are INVESTMENT returns, so
  // they accumulate in ₳ (anchor) and credit the personal forex account
  // (`nppInvestmentCashAnchor`) - NOT the campaign war chest. No LoC garnish /
  // national accounting (mirrors the NPP investment-account isolation).
  const nppPaymentsAnchor = new Map<string, number>(); // nppId -> coupon/maturity (₳)
  const nppReturnKinds = new Map<string, NppBondReturns>();
  function addNppPayment(
    nppIdStr: string,
    amountAnchor: number,
    _bondCurrency: CurrencyCode,
    kind: "coupon" | "maturity"
  ) {
    if (amountAnchor <= 0) return;
    nppPaymentsAnchor.set(nppIdStr, (nppPaymentsAnchor.get(nppIdStr) ?? 0) + amountAnchor);
    const returns = nppReturnKinds.get(nppIdStr) ?? { total: 0, coupon: 0, maturity: 0 };
    returns.total = nppPaymentsAnchor.get(nppIdStr)!;
    returns[kind] += amountAnchor;
    nppReturnKinds.set(nppIdStr, returns);
  }
  const corpPayments = new Map<string, number>(); // corporationId (holder) -> coupon amount (₳)
  // Bank prop-book bond coupons (₳), keyed by the bank corporation id. These are
  // credited to `bankCharter.cashReserves` below, never to `liquidCapital`.
  const bankCouponPayments = new Map<string, number>();
  const corpCouponCosts = new Map<string, number>(); // corporationId (issuer) -> total coupon cost (₳)
  // Maturity face-value flows pre-computed in Phase 1.5 so they enter the
  // unified pre-default delta (Phase 2) instead of the post-default Phase 5.
  // Tracked per-bond as well so a newly-defaulted issuer's maturity flows can
  // be rolled back (Phase 3.5) - the bond becomes defaulted, not matured, and
  // holders never actually receive face value.
  const corpMaturityIncome = new Map<string, number>(); // holder corp -> face value (₳)
  const corpMaturityCost = new Map<string, number>(); // issuer corp -> face value (₳)
  const bondMaturityFlows: BondMaturityFlow[] = [];
  const bondOps: {
    updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> };
  }[] = [];
  const maturedBonds: Bond[] = [];
  const defaultedCorps = new Set<string>();
  // Collected to insertMany once after all phases - avoids N concurrent
  // insertOne fan-out per matured/due-soon bond.
  const notifications: NotificationInput[] = [];

  // Tx log entry accumulators (resolved to names + emitted after all phases;
  // see PartialTxEntry in ./bondTurnLedger for the charId/isImperial shape).
  const txBondEntries: PartialTxEntry[] = [];
  const govCouponByCountry = new Map<string, { total: number; currency: CurrencyCode }>();
  const sovereignMaturityCashPaidByCountry = new Map<string, number>();
  const sovereignDebtFaceRetiredByCountry = new Map<string, number>();
  // Fund-holder coupon/maturity rows are fund-subject legs: book them against fund:<id> (the stock-checked cash account), not a phantom corporation:<fundId>. One projected read: funds are few and currency is stable mid-turn.
  const fundCurrencyById = new Map(
    funds.map((f) => [
      String(f._id),
      typeof f.anchorCurrencyCode === "string" ? f.anchorCurrencyCode : "",
    ])
  );
  function fundLedgerCurrency(fundIdStr: string): CurrencyCode | null {
    const ccy = fundCurrencyById.get(fundIdStr);
    return ccy ? (ccy as CurrencyCode) : null;
  }

  const preparedMaturities = maturityInputs.then(
    async ([maturityWave, poolCashPerFaceByCountry]) => {
      const { buildSovereignMaturityPlan } = createSovereignMaturityPlanner({
        gameState,
        authoritativeRates,
        maturityWave,
        poolCashPerFaceByCountry,
        fxByCurrency,
        forexEnabled,
        turn,
        now,
        corpMap,
        fundLedgerCurrency,
      });

      const { maturityPlans, waveLegs } = planSovereignMaturityWave(
        dueSovereignBonds,
        buildSovereignMaturityPlan
      );
      // One read per holder kind for the whole wave, not one per bond.
      const liveTargets =
        waveLegs.length === 0 ? undefined : await loadSovereignMaturityLiveTargets(db, waveLegs);
      return { maturityWave, maturityPlans, liveTargets };
    }
  );
  void preparedMaturities.catch(() => undefined);
  // Cash owed to each currency's bond market pool for the units it holds
  // (`publicFloat`). Issuers already pay for those units: corporate coupon and
  // maturity cost below count float units, and the sovereign budget carries
  // them in debtInterest. Before the pool existed that money vanished.
  const poolCreditsLocal = new Map<CurrencyCode, { couponsIn: number; maturitiesIn: number }>();
  function addPoolCredit(
    currency: CurrencyCode,
    kind: "couponsIn" | "maturitiesIn",
    local: number
  ) {
    if (!(local > 0)) return;
    const row = poolCreditsLocal.get(currency) ?? { couponsIn: 0, maturitiesIn: 0 };
    row[kind] += local;
    poolCreditsLocal.set(currency, row);
  }

  const couponClaimsByBond = new Map<string, number>();
  let couponsPaid = 0;
  let totalCouponsPaid = 0;

  // FX spreads skimmed from corp holders' foreign-currency coupon income - same
  // rate players pay on auto_coupon conversion. Distributed to the CB system
  // after balances settle (skimmed before crediting so it can't push a corp
  // negative or affect the default check). fee is denominated in the bond currency.
  const corpCouponSpreadFees: Array<{
    fromCurrency: CurrencyCode;
    toCurrency: CurrencyCode;
    fee: number;
  }> = [];

  ({ totalCouponsPaid, couponsPaid } = accrueBondCoupons({
    activeBonds,
    config,
    fxByCurrency,
    addCharPayment,
    txBondEntries,
    turn,
    now,
    addImperialPayment,
    addFundPayment,
    fundLedgerCurrency,
    corpMap,
    forexEnabled,
    gameState,
    spreadStrengths,
    corpPayments,
    bankCouponPayments,
    corpCouponSpreadFees,
    addNppPayment,
    totalCouponsPaid,
    couponsPaid,
    addPoolCredit,
    corpCouponCosts,
    govCouponByCountry,
    couponClaimsByBond,
  }));

  // Bank prop-book coupons: the units were bought out of `bankCharter.cashReserves`,
  // so the coupon returns to those reserves and is published through the charter's
  // paid-coupon counter, not to `liquidCapital`. A bank whose charter is no longer
  // active has no reserve account to receive it, so its coupon falls back to
  // company cash instead of being dropped.
  const { ops: bankCouponOps, uncredited: unbankedCouponIncome } = bankPropBookCouponCashOps({
    bankCouponPayments,
    corpMap,
    fxByCurrency,
    now,
  });
  for (const [bankIdStr, amountAnchor] of unbankedCouponIncome) {
    corpPayments.set(bankIdStr, (corpPayments.get(bankIdStr) ?? 0) + amountAnchor);
  }

  const couponPayees = bondIncomePayees(charPayments, imperialPayments);
  const couponIncomeReference =
    typeof db.client?.startSession === "function" && couponPayees.size
      ? loadIncomePayoutReferenceContext(db, [...couponPayees.values()], turn)
      : undefined;
  void couponIncomeReference?.catch(() => undefined);

  // Net incoming maturities against issuer costs before testing solvency.
  for (const bond of activeBonds) {
    if (bond.defaulted) continue;
    if (turn < bond.maturityTurn) continue;

    const bondCcy = resolveBondCurrency(bond);
    const bondFxRate = fxByCurrency.get(bondCcy) ?? 1;
    const faceValueUnitAnchor = corpCapitalToAnchor(BOND_UNIT_FACE_VALUE, bondCcy, bondFxRate);

    const flow: BondMaturityFlow = {
      bond,
      issuerCostAnchor: 0,
      holderCorpCreditsAnchor: new Map(),
    };

    // Holder credits - corp holders only. Char/imperial maturity payouts stay
    // in Phase 5 since they don't participate in the corp default check.
    for (const holder of bond.holders) {
      if (!holder.corporationId) continue;
      // With the funded cash ledger enabled, sovereign maturity income is
      // delivered by its frozen per-bond receipt below. Do not optimistically
      // credit it before that receipt's Treasury debit has landed.
      if (
        config?.treasuryCashLedgerEnabled === true &&
        sovereignMaturityCandidateIds.has(bond._id.toHexString())
      )
        continue;
      const creditAnchor = holder.units * faceValueUnitAnchor;
      if (creditAnchor <= 0) continue;
      const key = holder.corporationId.toString();
      flow.holderCorpCreditsAnchor.set(
        key,
        (flow.holderCorpCreditsAnchor.get(key) ?? 0) + creditAnchor
      );
      corpMaturityIncome.set(key, (corpMaturityIncome.get(key) ?? 0) + creditAnchor);
    }

    // Issuer debit - corporate bonds only. Sovereign maturity is settled
    // separately (settleSovereignBondMaturity in Phase 5) and doesn't touch
    // a corporation's liquidCapital.
    if (isCorporateBond(bond)) {
      const totalUnitsOutstanding =
        bond.holders.reduce((sum, h) => sum + h.units, 0) + bond.publicFloat;
      const totalCostAnchor = totalUnitsOutstanding * faceValueUnitAnchor;
      flow.issuerCostAnchor = totalCostAnchor;
      const issuerKey = bond.corporationId.toString();
      corpMaturityCost.set(issuerKey, (corpMaturityCost.get(issuerKey) ?? 0) + totalCostAnchor);
    }

    bondMaturityFlows.push(flow);
  }

  // Net (income − cost) is computed in ₳ then converted to each corp's
  // liquidCapital currency. State-owned corporations pay their coupons and
  // maturities like any other issuer; a shortfall leaves their balance
  // negative (they are exempt from default detection below).
  const allCorpDeltaIds = new Set<string>([
    ...corpCouponCosts.keys(),
    ...corpPayments.keys(),
    ...corpMaturityCost.keys(),
    ...corpMaturityIncome.keys(),
  ]);
  const corpDeltaOps = [];
  for (const corpIdStr of allCorpDeltaIds) {
    // `corp` may be either an issuer (in corpCouponCosts/corpMaturityCost) or
    // a pure holder (only in corpPayments/corpMaturityIncome) - the FX path
    // is the same: convert the net ₳ delta into the corp's liquidCapital
    // currency before $inc.
    const corp = corpMap.get(corpIdStr);

    const couponCostAnchor = corpCouponCosts.get(corpIdStr) ?? 0;
    const maturityCostAnchor = corpMaturityCost.get(corpIdStr) ?? 0;
    const incomeAnchor =
      (corpPayments.get(corpIdStr) ?? 0) + (corpMaturityIncome.get(corpIdStr) ?? 0);

    const netAnchor = incomeAnchor - couponCostAnchor - maturityCostAnchor;
    if (netAnchor === 0) continue;

    const localDelta = anchorToCorpCapital(
      netAnchor,
      resolveCorpLiquidCurrencyCode(corp),
      fxRateForCorpFromMap(corp, fxByCurrency)
    );
    corpDeltaOps.push({
      updateOne: {
        filter: { _id: new ObjectId(corpIdStr) },
        update: { $inc: { liquidCapital: localDelta }, $set: { updatedAt: now } },
      },
    });
  }
  // Bank prop-book coupon legs were planned straight after accrual so a lapsed
  // charter's coupon could be returned to company cash before this settlement.
  await waitForBondWork([
    corpDeltaOps.length > 0
      ? settleBondTurnBatches(
          db,
          "corporations",
          turn,
          corpDeltaOps,
          (tx, ops) => corporationsCollection(tx).bulkWrite(ops),
          CORPORATE_SETTLEMENT_LANES
        )
      : undefined,
    bankCouponOps.length > 0
      ? settleBondTurnBatches(
          db,
          "corporations-bank-coupons",
          turn,
          bankCouponOps,
          (tx, ops) => corporationsCollection(tx).bulkWrite(ops),
          CORPORATE_SETTLEMENT_LANES
        )
      : undefined,
  ]);
  // Coupon-fee history covers every coupon income leg, bank holdings included.
  const couponIncomeForFees = new Map(corpPayments);
  for (const [bankIdStr, amountAnchor] of bankCouponPayments) {
    couponIncomeForFees.set(bankIdStr, (couponIncomeForFees.get(bankIdStr) ?? 0) + amountAnchor);
  }

  steps.mark("couponsAndMaturities");

  // Continue contractual payments during a pause, but defer default detection
  // and its escrow mitigation until issuers can earn operating income again.
  const components = bondSettlementComponents(
    corpIds,
    bondMaturityFlows.map((flow) => ({
      issuer: String(flow.bond.corporationId),
      holders: [...flow.holderCorpCreditsAnchor.keys()],
    }))
  );
  const issuerIds = new Set(corpIds);
  const maturityFlowsByIssuer = new Map<string, number[]>();
  for (const [index, flow] of bondMaturityFlows.entries()) {
    const id = String(flow.bond.corporationId);
    const flows = maturityFlowsByIssuer.get(id) ?? [];
    flows.push(index);
    maturityFlowsByIssuer.set(id, flows);
  }
  const canDefault =
    !corporationActionsPaused &&
    (await hasNegativeBondIssuer(
      db,
      corpIds.filter((id) => !natcorpIds.has(id))
    ));
  const defaultBatches = (canDefault ? packBondSettlementComponents(components) : []).map(
    (ids, index) => ({
      ids,
      index,
    })
  );
  const defaultsByBatch: string[][] = [];
  // A connected component includes every issuer and holder a rollback can write.
  await runInLanes(defaultBatches, CORPORATE_SETTLEMENT_LANES, async ({ ids, index }) => {
    const componentIssuers = ids.filter((id) => issuerIds.has(id) && !natcorpIds.has(id));
    const componentFlows = ids
      .flatMap((id) => maturityFlowsByIssuer.get(id) ?? [])
      .sort((a, b) => a - b)
      .map((index) => bondMaturityFlows[index]);
    defaultsByBatch[index] = await withTurnValueSettlement(
      db,
      "bond-default-cascade",
      turn,
      async (db) => {
        const defaultedCorps = new Set<string>();
        if (corporationActionsPaused && componentIssuers.length > 0) {
          logger.info("bondTurn", "Default detection paused; contractual payments remain active", {
            issuers: componentIssuers.length,
          });
        }
        if (!corporationActionsPaused && componentIssuers.length > 0) {
          const updatedCorps = await (
            await getCorporationsCollection(db)
          )
            .find({
              _id: { $in: componentIssuers.map((id) => new ObjectId(id)) },
              liquidCapital: { $lt: 0 },
            })
            .project<{ _id: ObjectId; liquidCapital: number; shareEscrowBalance?: number }>({
              _id: 1,
              liquidCapital: 1,
              shareEscrowBalance: 1,
            })
            .toArray();

          // Bonds-only escrow fallback: a corp that went negative on bond obligations
          // may cover the shortfall from a positive buyback escrow before defaulting.
          const negativeNonNatcorp = updatedCorps.filter(
            (corp) => corp.liquidCapital < 0 && !natcorpIds.has(corp._id.toString())
          );
          const stillNegative = await coverBondShortfallsFromEscrow(db, negativeNonNatcorp, now);

          // SOLVENCY GATE. `liquidCapital < 0` is a liquidity snapshot, not
          // insolvency: a corp that converted cash into plant is short of cash by
          // construction, not unable to pay. The test is whether the corp's assets
          // could cover its debt on the SAME exit basis the restructure planner uses
          // to decide what to sell. If restructuring could have covered the debt, the
          // corp was illiquid, not insolvent, and the ladder should not start. A corp
          // whose assets fall short is insolvent and defaults as before.
          //
          // An illiquid corp still cannot spend what it does not have, so it is under
          // real pressure; it is simply not liquidated over a cash dip.
          //
          // Scope: initial detection only. Cascade defaults (Phase 3.5) are a
          // counterparty genuinely failing to pay, so they are left untouched.
          const solvencyChecked = await filterInsolventCorps(db, stillNegative, {
            corpMap,
            fxByCurrency,
            centralBanks,
            activeBonds,
          });
          for (const idStr of solvencyChecked) {
            defaultedCorps.add(idStr);
          }
        }

        // Mutates `defaultedCorps` with cascade-defaulted holder corps; see
        // rollbackDefaultedIssuerMaturityFlows in ./bondTurnHelpers for the full
        // optimistic-write reversal + cascade semantics.

        await rollbackDefaultedIssuerMaturityFlows({
          db,
          bondMaturityFlows: componentFlows,
          defaultedCorps,
          corpMap,
          natcorpIds,
          fxByCurrency,
          now,
        });

        return [...defaultedCorps];
      },
      { sourceKey: `${turn}:${ids[0]}` }
    );
  });
  for (const ids of defaultsByBatch) for (const id of ids) defaultedCorps.add(id);

  // Run once after cascade resolution so initial + cascaded defaults all get
  // the same `bondDefaultCreditPenaltyUntilTurn` treatment.
  const creditPenaltyOps = [];
  for (const corpIdStr of defaultedCorps) {
    const c = corpMap.get(corpIdStr);
    if (!c) continue;
    const nextUntil = turn + BOND_DEFAULT_CREDIT_PENALTY_TURNS;
    const prevUntil = c.bondDefaultCreditPenaltyUntilTurn ?? 0;
    const newUntil = Math.max(prevUntil, nextUntil);
    if (newUntil > prevUntil) {
      creditPenaltyOps.push({
        updateOne: {
          filter: { _id: new ObjectId(corpIdStr) },
          update: { $set: { bondDefaultCreditPenaltyUntilTurn: newUntil, updatedAt: now } },
        },
      });
      c.bondDefaultCreditPenaltyUntilTurn = newUntil;
    }
  }
  if (creditPenaltyOps.length > 0) {
    await (await getCorporationsCollection(db)).bulkWrite(creditPenaltyOps, { ordered: false });
  }

  let bondsMatured = 0;
  let bondsDefaulted = 0;
  const newlyDefaultedIssuerCorpIds = new Set<string>();

  ({ bondsDefaulted, bondsMatured } = resolveBondMaturitiesAndDefaults({
    activeBonds,
    corpMap,
    defaultedCorps,
    turn,
    bondOps,
    now,
    bondsDefaulted,
    newlyDefaultedIssuerCorpIds,
    maturedBonds,
    config,
    sovereignMaturityCandidateIds,
    bondsMatured,
    cbByCountry,
    expectedInflationByCountry,
    activeCorporateBondsByIssuer,
    fxByCurrency,
    natcorpIds,
    notifications,
  }));

  await runInLanes(
    [...newlyDefaultedIssuerCorpIds],
    CORPORATE_SETTLEMENT_LANES,
    async (issuerCorpId) => {
      await withTurnValueSettlement(
        db,
        "bond-default-sentiment",
        turn,
        async (tx) => {
          await fireBondDefaultPulse(tx, issuerCorpId);
          if (ObjectId.isValid(issuerCorpId)) {
            await corporationsCollection(tx).updateOne(
              { _id: new ObjectId(issuerCorpId) },
              newScandal(turn)
            );
          }
          return true;
        },
        { sourceKey: `${turn}:${issuerCorpId}` }
      );
    }
  );

  steps.mark("defaultsAndRollback");

  const maturitySteps = substepMarker();
  const { maturityWave, maturityPlans, liveTargets } = await preparedMaturities;
  const { budgetsWithBankClaims } = maturityWave;
  const lock = new KeyedQueue();
  const preFrozenNovationQuotes =
    config?.sovereignRolloverConsolidationEnabled !== false
      ? await prepareSovereignPublicFloatNovationWave(
          db,
          dueSovereignBonds,
          maturityPlans,
          maturityWave,
          turn,
          now
        )
      : new Map<string, NonNullable<Bond["sovereignMaturityClaim"]>>();
  const waveBonds = attachNovationQuotesToBonds(dueSovereignBonds, preFrozenNovationQuotes);

  const settleDueSovereignBond = (
    bond: Bond,
    plan: SovereignMaturityPlan,
    countryPrefetch?: SovereignCountryMaturityPrefetch
  ): Promise<PartialTxEntry[] | null> => {
    if (!bond.countryId) return Promise.resolve(null);
    const countryId = bond.countryId;
    const bondCcy = resolveBondCurrency(bond);
    const budgetId = getNationalBudgetId(countryId);
    const { holderLegs, bankUnits } = plan;
    // Every document this maturity writes. Bonds of one country share its
    // Treasury, and a holder can sit on several countries' bonds; the queue
    // runs those in bond order while unrelated countries settle at once.
    const keys = [
      `federalBudget:${budgetId}`,
      `bonds:${bond._id.toHexString()}`,
      ...holderLegs.map((leg) => `${leg.collection}:${String(leg.filter._id)}`),
    ];
    // Bank claims in one currency share an insurance fund.
    if (bankUnits > 0 || budgetsWithBankClaims.has(budgetId))
      keys.push(`bankSovereignClaims:${bondCcy}`);
    return lock.run(keys, () =>
      settleSovereignBondMaturityBond({
        db,
        bond,
        plan,
        turn,
        now,
        countryId,
        budgetId,
        bondCcy,
        budgetsWithBankClaims,
        liveTargets,
        maturityWave,
        countryPrefetch,
        frozenQuote: preFrozenNovationQuotes.get(bond._id.toHexString()),
        consolidateRollover: config?.sovereignRolloverConsolidationEnabled !== false,
      })
    );
  };
  maturitySteps.mark("maturitySettlement.prepare");
  const waveSettlement = await settleSovereignMaturityWaves(db, {
    turn,
    now,
    dueSovereignBonds: waveBonds,
    maturityPlans,
    wave: maturityWave,
    liveTargets,
    lock,
    lanes: SOVEREIGN_MATURITY_LANES,
  });
  maturitySteps.mark("maturitySettlement.waves");
  const settledSovereign = waveSettlement.settled;
  const adjustedMaturedBonds = applyNovatedWaveResidualsAndMaturedFace(
    waveBonds,
    maturedBonds,
    preFrozenNovationQuotes,
    settledSovereign,
    (id) => maturityPlans.get(id)?.treasuryValuation.anchorRate
  );
  const perBondIds = new Set(waveSettlement.perBond.map(({ _id }) => String(_id)));
  const perBond = waveBonds.filter(({ _id }) => perBondIds.has(String(_id)));
  if (config?.sovereignRolloverConsolidationEnabled !== false)
    await batchSovereignMaturityRefunding(db, perBond, maturityPlans, maturityWave, turn, now);
  maturitySteps.mark("maturitySettlement.refunding");
  const fundedPerBond = await settleFundedSovereignMaturityWaves(db, {
    turn,
    now,
    perBond,
    maturityPlans,
    wave: maturityWave,
    liveTargets,
    lock,
    lanes: SOVEREIGN_MATURITY_LANES,
  });
  maturitySteps.mark("maturitySettlement.fundedWaves");
  for (const [bondId, entries] of fundedPerBond.settled) settledSovereign.set(bondId, entries);
  const remainingByCountry = new Map<string, Bond[]>();
  for (const bond of fundedPerBond.remaining) {
    const key = bond.countryId ?? "";
    const group = remainingByCountry.get(key);
    if (group) group.push(bond);
    else remainingByCountry.set(key, [bond]);
  }
  await runInLanes(
    [...remainingByCountry.entries()],
    SOVEREIGN_MATURITY_LANES,
    async ([countryId, bonds]) => {
      const firstCountryId = bonds[0]?.countryId;
      const budgetId = firstCountryId ? getNationalBudgetId(firstCountryId) : "";
      const needsBankRead =
        Boolean(countryId) &&
        (budgetsWithBankClaims.has(budgetId) ||
          bonds.some((bond) => (maturityPlans.get(bond._id.toHexString())?.bankUnits ?? 0) > 0));
      const countryPrefetch = needsBankRead
        ? await prefetchSovereignCountryMaturityState(db, {
            budgetId,
            bonds,
            resetTarget: maturityWave.resetTreasuryTargets?.get(countryId),
          })
        : countryId
          ? {}
          : undefined;
      for (const bond of bonds) {
        settledSovereign.set(
          bond._id.toHexString(),
          await settleDueSovereignBond(
            bond,
            maturityPlans.get(bond._id.toHexString())!,
            countryPrefetch
          )
        );
      }
    }
  );

  maturitySteps.mark("maturitySettlement.remainingBonds");
  ({ bondsMatured } = await payMaturedBonds({
    maturedBonds: adjustedMaturedBonds,
    config,
    sovereignMaturityCandidateIds,
    settledSovereign,
    txBondEntries,
    bondsMatured,
    fxByCurrency,
    addPoolCredit,
    addCharPayment,
    turn,
    now,
    addImperialPayment,
    addFundPayment,
    fundLedgerCurrency,
    corpMap,
    addNppPayment,
    natcorpIds,
    notifications,
    poolLedgerContext,
    gameState,
    authoritativeRates,
    db,
    sovereignMaturityCashPaidByCountry,
    sovereignDebtFaceRetiredByCountry,
  }));

  maturitySteps.mark("maturitySettlement.payment");
  steps.mark("maturitySettlement");

  const fundPaymentOps = [...fundPaymentsAnchor]
    .filter(([, amountAnchor]) => amountAnchor > 0)
    .map(([fundIdStr, amountAnchor]) => ({
      updateOne: {
        filter: { _id: new ObjectId(fundIdStr) },
        update: {
          $inc: { cashAnchor: Math.round(amountAnchor * 100) / 100 },
          $set: { updatedAt: now },
        },
      },
    }));

  // Coupons are taxable earnings; maturity principal is neither taxed nor
  // garnished as income. Both destinations share an atomic net credit.
  const payoutCredits = bondIncomeCredits(
    txBondEntries,
    charPayments,
    imperialPayments,
    forexEnabled
  );
  const referenceContext = payoutCredits.every(({ characterId, ownerCollection }) =>
    couponPayees.has(`${ownerCollection}:${characterId}`)
  )
    ? await couponIncomeReference
    : undefined;
  const charNameById = new Map<string, string>();
  const couponCharIdSet = new Set<string>(charPayments.keys());
  for (const entry of txBondEntries) {
    if (entry.subjectType === "character" && !entry.isImperial && entry.charId) {
      couponCharIdSet.add(entry.charId);
    }
  }
  const couponCharIds = Array.from(couponCharIdSet, (id) => new ObjectId(id));
  const couponCharsPromise =
    couponCharIds.length === 0
      ? Promise.resolve([])
      : getCharactersCollection(db).then((collection) =>
          collection
            .find(
              { _id: { $in: couponCharIds } },
              {
                projection: forexEnabled
                  ? { _id: 1, name: 1, countryId: 1, homeCurrency: 1 }
                  : { _id: 1, name: 1 },
                batchSize: 500,
              }
            )
            .toArray()
        );
  void couponCharsPromise.catch(() => undefined);
  // Each group owns separate payout accounts. The ledger rows use distinct receipts.
  const [netCredits, , , , , couponChars] = await waitForBondWork([
    creditIncomeAfterTax(db, "bonds", turn, now, payoutCredits, { referenceContext }),
    publishBondMarketUpdates(db, bondOps),
    waitForBondWork(
      [...poolCreditsLocal].map(([currency, credit]) =>
        withTurnValueSettlement(
          db,
          "bond-pool-payout",
          turn,
          async (tx) => {
            await creditBondPool(tx, currency, credit.couponsIn, "couponsIn", now, {
              ledgerContext: poolLedgerContext,
            });
            await creditBondPool(tx, currency, credit.maturitiesIn, "maturitiesIn", now, {
              ledgerContext: poolLedgerContext,
            });
            return true;
          },
          { sourceKey: `${turn}:${currency}` }
        )
      )
    ),
    fundPaymentOps.length > 0
      ? settleBondTurnBatches(
          db,
          "funds",
          turn,
          fundPaymentOps,
          (tx, ops) => indexFundsCollection<Document>(tx).bulkWrite(ops, { ordered: false }),
          CORPORATE_SETTLEMENT_LANES
        )
      : undefined,
    nppPaymentsAnchor.size > 0
      ? settleBondTurnBatches(
          db,
          "npp-holders",
          turn,
          [...nppReturnKinds],
          (tx, rows) => payNppBondReturns(tx, new Map(rows), turn, now),
          CORPORATE_SETTLEMENT_LANES
        )
      : undefined,
    couponCharsPromise,
  ]);
  for (const credit of netCredits)
    (credit.ownerCollection === "characters" ? charPayments : imperialPayments)
      .get(credit.characterId.toHexString())
      ?.set(credit.currency, credit.net);
  const charById = new Map(couponChars.map((char) => [char._id.toString(), char]));
  for (const [id, char] of charById) charNameById.set(id, char.name);
  if (forexEnabled)
    await convertBondIncome(db, turn, charPayments, charById, quoteContext, gameState?.preset);

  steps.mark("couponAndMaturityCredits");

  const couponFeesByCorp = new Map<string, number>();
  for (const entry of txBondEntries) {
    const fee = entry.meta?.fxSpreadAnchor;
    if (
      entry.type === "bond_coupon" &&
      entry.subjectType === "corporation" &&
      entry.subjectId &&
      typeof fee === "number" &&
      Number.isFinite(fee) &&
      fee >= 0
    ) {
      const id = entry.subjectId.toString();
      couponFeesByCorp.set(id, (couponFeesByCorp.get(id) ?? 0) + fee);
    }
  }
  let bondHistorySnapshots = 0;
  const reportSteps = [
    [
      "tail.bondHistory",
      async () => {
        const cadence = Math.max(1, Number(runtimeConfig.bondHistoryEveryTurns()) || 4);
        if (turn % cadence !== 0) return;
        const priceByBondId = new Map<string, number>();
        const maturedIds = new Set<string>();
        for (const op of bondOps) {
          const id = op.updateOne.filter._id as ObjectId | undefined;
          const set = op.updateOne.update.$set as Record<string, unknown> | undefined;
          if (!id || !set) continue;
          if (typeof set.marketPrice === "number")
            priceByBondId.set(id.toString(), set.marketPrice);
          if (set.matured === true) maturedIds.add(id.toString());
        }
        for (const [bondId, entries] of settledSovereign) if (entries) maturedIds.add(bondId);
        const snapshotBonds = activeBonds
          .filter(({ _id }) => !maturedIds.has(_id.toString()))
          .map(({ _id, marketPrice, issuedAtTurn }) => ({ _id, marketPrice, issuedAtTurn }));
        bondHistorySnapshots = snapshotBonds.length;
        deferBondHistory({
          db,
          activeBonds: snapshotBonds,
          priceByBondId,
          fxByCurrency,
          turn,
          now,
          cadence,
          fundedCouponCash: config?.treasuryCashLedgerEnabled === true,
          couponClaimsByBond,
        });
      },
    ],
    [
      "tail.financialLog",
      () =>
        emitBondTurnLedger({
          db,
          txBondEntries,
          prepared: ledgerInputs,
          govCouponByCountry,
          fxByCurrency,
          turn,
          now,
          corpNameById: new Map([...corpMap].map(([id, corp]) => [id, corp.name])),
          charNameById,
          fundNameById: new Map(
            funds.map((fund) => [fund._id.toString(), String(fund.name ?? "")])
          ),
        }),
    ],
    [
      "tail.couponFees",
      () => recordBondCouponFees(db, turn, couponFeesByCorp, couponIncomeForFees, corpCouponCosts),
    ],
    [
      "tail.fxFees",
      async () => {
        if (corpCouponSpreadFees.length === 0) return;
        await withTurnValueSettlement(db, "bond-fx-fees", turn, async (tx) => {
          await distributeConversionSpreadsBatch(
            tx,
            corpCouponSpreadFees.map(({ fromCurrency, toCurrency, fee }) => ({
              fromCurrency,
              toCurrency,
              fee: Math.round(fee),
            }))
          );
          return true;
        });
      },
    ],
  ] as const;
  const reporting = runInLanes(reportSteps, reportSteps.length, async ([name, report]) => {
    const started = performance.now();
    await report();
    recordPhaseSubstep(name, performance.now() - started);
  }).then(() => {
    steps.mark("tail.reporting");
    if (notifications.length)
      deferAfterTurn("bondTurn.notifications", () => createNotifications(notifications));
    steps.mark("tail.notify");
  });

  // Paused corporation actions suspend the CEO deadline for curing defaults.
  const [autoResolved, sovereignFlows, bankCash] = await waitForBondWork([
    corporationActionsPaused
      ? { bondsAutoRestructured: 0, bondsAutoRefinanced: 0 }
      : autoResolveLingeringDefaults({ db, turn, now, lingeringDefaults }),
    captureSovereignCashProceeds
      ? readCapturedSovereignIssuance(db, turn, config?.treasuryCashLedgerEnabled === true, {
          atParIssues,
          placements: [...placement.sovereignFaceByCountry].map(([countryId, row]) => ({
            countryId,
            face: row.face,
            cashPaid: row.cashPaid,
          })),
        })
      : null,
    captureSovereignCashProceeds && config?.treasuryCashLedgerEnabled === true
      ? readFundedBankMaturityCash(db, turn)
      : null,
    reporting,
  ]);
  const { bondsAutoRestructured, bondsAutoRefinanced } = autoResolved;
  steps.mark("tail.autoResolveDefaults");
  if (bankCash) {
    for (const [country, amount] of Object.entries(bankCash)) {
      sovereignMaturityCashPaidByCountry.set(
        country,
        (sovereignMaturityCashPaidByCountry.get(country) ?? 0) + amount
      );
    }
  }

  steps.mark("snapshotsLedgerNotify");
  return {
    bondsProcessed: activeBonds.length,
    couponsPaid,
    bondsMatured,
    bondsDefaulted,
    totalCouponsPaid: Math.round(totalCouponsPaid * 100) / 100,
    bondHistorySnapshots,
    bondsAutoRestructured,
    bondsAutoRefinanced,
    ...(sovereignFlows
      ? {
          sovereignCashProceedsByCountry: Object.fromEntries(
            Object.entries(sovereignFlows).map(([countryId, flow]) => [countryId, flow.cash])
          ),
          sovereignDebtFaceIssuedByCountry: Object.fromEntries(
            Object.entries(sovereignFlows).map(([countryId, flow]) => [countryId, flow.face])
          ),
          sovereignCouponPaidByCountry: Object.fromEntries(
            [...govCouponByCountry].map(([countryId, row]) => [countryId, row.total])
          ),
          sovereignServiceAlreadyFunded: config?.treasuryCashLedgerEnabled === true,
          ...(config?.treasuryCashLedgerEnabled === true && resetTreasuryTargets.size > 0
            ? {
                sovereignResetTreasuryCashSettledByCountry: Object.fromEntries(
                  [...resetTreasuryTargets.keys()].map((countryId) => [countryId, 1])
                ),
              }
            : {}),
          sovereignMaturityCashPaidByCountry: Object.fromEntries(
            sovereignMaturityCashPaidByCountry
          ),
          sovereignDebtFaceRetiredByCountry: Object.fromEntries(sovereignDebtFaceRetiredByCountry),
        }
      : {}),
  };
}
