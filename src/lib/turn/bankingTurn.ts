import { settleDepositInterestWave } from "@/lib/banking/depositInterestWave";
import { ensureFunds, getInsuredCaps } from "@/lib/banking/insurance";
import {
  BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX,
  BANK_MONEY_MOVE_OPEN_INDEX,
  BANK_MONEY_MOVE_UNPROJECTED_APPLIED_INDEX,
} from "@/lib/banking/bankMoneyMoveIndexes";
import type {
  BankPassResult,
  BankPassStage,
  BankPassCaches,
  DepositTaker,
} from "@/lib/banking/processBank";
import {
  publishBankWave,
  settleInsurancePremiumWave,
  processOneBank,
} from "@/lib/banking/processBank";
import {
  BANK_CHARTER_ONLY,
  settleDepositFlowWave,
  settleNpcBulkBookWave,
  loadBatchedDepositFlows,
  BROAD_MONEY_ONLY,
  loadNpcBulkInputs,
} from "@/lib/banking/npcBulkLoanService";
import {
  loadLegacyInterestAudit,
  loadLegacyInterestReceipts,
} from "@/lib/banking/legacyDepositInterest";
import { turnMoveKey } from "@/lib/banking/moneyMove";
import { loadBankPassLocksAndDepositors } from "./bankingPassLocks";

import { recordPhaseSubstep, substepMarker } from "@/lib/observability/phaseSubsteps";
import { interleaveByKey, KeyedQueue, runInLanes } from "@/lib/turn/settlementLanes";

import { resumeTreasuryReserveTransfers } from "@/lib/budget/treasuryReserveTransfer";
/**
 * Private banking each turn. processBankingTurn moves household deposits,
 * pays savings interest and services loans from their payers' available cash.
 * Discount-window interest remains due when proprietary trading is disabled.
 */

import { type Db } from "mongodb";
import { boundSession } from "@/lib/db/sessionDb";
import { assertTransactionSupportAtBoot } from "@/lib/db/transactionSupport";
import { withSettlementReadSnapshot } from "@/lib/banking/settlementReadSnapshot";
import { resumeReservePoolTransfers } from "@/lib/centralBank/reservePoolTransferCommands";
import { resumeMonetaryOperations } from "@/lib/moneySupply/monetaryOperationJournal";
import { resumeLiquidityAdvances } from "@/lib/moneySupply/liquidityAdvance";
import { MONETARY_OPERATION_COOLDOWN_TURNS } from "@/lib/moneySupply/operations";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { BankCharter, BankLoan } from "@/lib/db/types/bank";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";

import { getBankId } from "@/lib/centralBank/helpers";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { processBankTreasuryTurn } from "@/lib/banking/bankTreasury";
import { sweepCharteredBankLevy } from "./bankingLevySweep";
import { universalTaxesEnabled } from "@/lib/budget/taxSuiteFlag";

import { recoverBankingSettlements } from "@/lib/banking/recovery";

import {
  recordBankingStage,
  timedBankingStage,
  withBankingTelemetryBatch,
} from "@/lib/banking/telemetry";
import { SETTLEMENT_HISTORY_EXCLUDED } from "@/lib/banking/settlementHistory";
import { computeNpcDepositShare } from "@/lib/banking/deposits";
import { domesticDepositRetention } from "@/lib/centralBank/marketEffects";
import {
  bankingTurnPublicationFilter,
  loadInsurancePremiumReceiptsForTurn,
} from "@/lib/banking/insurancePremium";
import { unbookedSovereignAssetIncome } from "@/lib/banking/rules/sovereignClaims";
import { unbookedNamedLoanOriginationFees } from "@/lib/banking/rules/namedOriginationFees";
import { maybeAutoUpstreamBankProfit } from "@/lib/banking/bankCash";
import { effectiveNpcDefaultRatePercent, npcBulkInstalment } from "@/lib/banking/rules/loans";
import { npcBulkCashUnit } from "@/lib/banking/rules/npcBulkCash";

import { settleTransition } from "@/lib/banking/settlementJournal";

import { effectiveBankRatesFromPrime } from "@/lib/banking/rates";

import { savingsApyPercent } from "@/lib/currency/rules/savingsInterest";
import { loadCentralBankPricingAdjustment } from "@/lib/monetaryPolicy/centralBankPricing";
import { emitTxBulk, loadTxThresholds } from "@/lib/financialTxLog/emit";
import { loadIncomePayoutReferenceContext } from "@/lib/budget/incomePayoutContext";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";

import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import { isNamedLendingCharter } from "@/lib/banking/charterKinds";
import { charterCapabilities, charterMay } from "@/lib/banking/rules/capabilities";

import { processDeadBankLoans, readMoneyTargetBalance } from "@/lib/banking/deadBankLoans";
import {
  serviceNamedLoanBook,
  servicePlayerLoan,
  type LoanServiceResult,
} from "@/lib/banking/namedLoanBook";
import { loanCharterEpoch } from "@/lib/banking/loanEpoch";
import { type MoneyTarget } from "@/lib/banking/moneyMove";
import { getCreditBand } from "@/lib/banking/rules/creditBands";
import { ZERO_BANKING_TURN_SUMMARY, type BankingTurnSummary } from "@/lib/turn/bankingTurnSummary";
import { serviceInterbankAndCbMargin } from "./bankingInterbankTurn";
import { processIorbPayouts } from "@/lib/banking/iorbTurn";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { serviceSba } from "@/lib/banking/sbaTurn";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import type { Document } from "mongodb";

// Re-exported for the turn's tests and dashboards; defined in the rules zone.
export { ARREARS_DEFAULT_TURNS, MAX_NPC_FLOW_PER_TURN_FRACTION } from "@/lib/banking/rules/loans";

export type { BankingTurnSummary } from "@/lib/turn/bankingTurnSummary";

const indexedMoneyMoveDbs = new WeakSet<Db>();

function ensureBankMoneyMoveOpenIndex(db: Db): void {
  if (indexedMoneyMoveDbs.has(db)) return;
  indexedMoneyMoveDbs.add(db);
  const collection = bankMoneyMovesCollection(db);
  if (typeof collection.createIndex !== "function") return;
  void Promise.all([
    collection.createIndex(BANK_MONEY_MOVE_OPEN_INDEX.keys, BANK_MONEY_MOVE_OPEN_INDEX.options),
    collection.createIndex(
      BANK_MONEY_MOVE_UNPROJECTED_APPLIED_INDEX.keys,
      BANK_MONEY_MOVE_UNPROJECTED_APPLIED_INDEX.options
    ),
    collection.createIndex(
      BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX.keys,
      BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX.options
    ),
  ]).catch(() => indexedMoneyMoveDbs.delete(db));
}

/**
 * Private-bank deposit flows, deposit interest (paid from bank cash), player
 * loan servicing, and NPC bulk book. Runs immediately after savingsInterestTurn.
 *
 * `turn` is the in-flight turn number from the registry (`newTurn`). gameState
 * `currentTurn` is only advanced after all phases finish, so callers must pass
 * the turn explicitly for idempotency keys.
 */
export interface BankingTurnOptions {
  /**
   * By default, one cohort read for the per-bank deposit-ceiling sectors and one
   * thresholds read per turn, instead of one of each per bank. Reads only, and
   * every value is the one the per-bank path would have fetched.
   */
  batchPerBankReads?: boolean;
  /** Turn-cached mechanical law levers per country (0 extra DB queries). */
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
}

export async function processBankingTurn(
  db: Db,
  turn: number,
  options: BankingTurnOptions | ReadonlyMap<string, Partial<LawLevers>> = {}
): Promise<BankingTurnSummary> {
  const normalizedOptions: BankingTurnOptions =
    "get" in options && typeof options.get === "function"
      ? { lawLeversByCountry: options }
      : (options as BankingTurnOptions);
  ensureBankMoneyMoveOpenIndex(db);
  // Every settlement in the pass bumps the turn's banking telemetry document.
  // Unbatched, that was about 150 concurrent increments on one document per
  // turn; batched, one write when the pass ends. Counts are unchanged.
  return withSettlementReadSnapshot(() =>
    withBankingTelemetryBatch(db, turn, async () => {
      const result = await runBankingTurn(db, turn, normalizedOptions);
      await serviceSba(db, turn);
      return result;
    })
  );
}

async function runBankingTurn(
  db: Db,
  turn: number,
  options: BankingTurnOptions = {}
): Promise<BankingTurnSummary> {
  // Persisted per-stage timings and round trips for this phase (#2689).
  const steps = substepMarker();
  const [policy] = await Promise.all([
    loadBankingPolicy(db),
    resumeReservePoolTransfers(db),
    resumeMonetaryOperations(db, MONETARY_OPERATION_COOLDOWN_TURNS),
    resumeLiquidityAdvances(db, MONETARY_OPERATION_COOLDOWN_TURNS),
    resumeTreasuryReserveTransfers(db),
  ]);
  steps.mark("resume");
  if (!policy.privateBanking) {
    const recovered = await recoverBankingSettlements(db, turn, policy);
    return {
      ...ZERO_BANKING_TURN_SUMMARY,
      recovery: {
        resumedSettlements: recovered.resumedSettlements.length,
        stillPartial: recovered.stillPartial.length,
        estatesRecovered: recovered.estatesRecovered.length,
        estatesStillResolving: recovered.estatesStillResolving.length,
      },
    };
  }
  // Finish last turn's unfinished business before any new flow: a settlement
  // that crashed between two legs, an estate claimed and never settled. Doing
  // it first means nothing below builds on money still in flight.
  const [centralBankPricing, recovered] = await Promise.all([
    loadCentralBankPricingAdjustment(db, turn),
    recoverBankingSettlements(db, turn, policy),
  ]);
  steps.mark("recovery");
  const recovery = {
    resumedSettlements: recovered.resumedSettlements.length,
    stillPartial: recovered.stillPartial.length,
    estatesRecovered: recovered.estatesRecovered.length,
    estatesStillResolving: recovered.estatesStillResolving.length,
  };

  // Bank rates and the savings APY use the same central bank snapshot.
  type CbLite = Pick<
    CentralBank,
    | "_id"
    | "primeRate"
    | "inflationHistory"
    | "externalBroadMoney"
    | "chairInfamy"
    | "bankReserveRequirement"
    | "iorbRate"
    | "discountWindowSpreadPp"
  >;
  // EVERY active charter, not only the deposit takers. The old query filtered
  // on retail/universal, so an investment bank's named loans were originated
  // (lending.ts allows it) and then never serviced: no interest, no principal,
  // no arrears, forever. Deposit and household-funding stages still run only
  // for deposit-taking charters; loan servicing runs for any charter with a
  // loan book.
  const [corps, banks] = await Promise.all([
    // The banking stages read the charter, cash and deposit book. The
    // settlement stamps on the same document are most of its bytes and are
    // only read by the journal, under its own projection.
    corporationsCollection(db)
      .find(
        { "bankCharter.status": "active" },
        { projection: SETTLEMENT_HISTORY_EXCLUDED, batchSize: 500 }
      )
      .toArray(),
    centralBanksCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            primeRate: 1,
            inflationHistory: { $slice: -1 },
            externalBroadMoney: 1,
            chairInfamy: 1,
            bankReserveRequirement: 1,
            iorbRate: 1,
            discountWindowSpreadPp: 1,
          },
          batchSize: 500,
        }
      )
      .toArray() as Promise<CbLite[]>,
  ]);
  const cbById = new Map<string, CbLite>();
  for (const b of banks) {
    cbById.set(typeof b._id === "string" ? b._id : String(b._id), b);
  }

  const depositTakers: DepositTaker[] = [];
  const loanBookOnly: LoanBookOnlyBank[] = [];
  for (const corp of corps) {
    const charter = corp.bankCharter;
    if (!charter || !charterMay(charter, "serviceLoanBook")) continue;
    if (charter.lastBankingTurn === turn) continue;
    if (charterMay(charter, "acceptNpcFunding")) {
      const cb = cbById.get(getBankId(getCountryIdForCurrency(charter.currency)));
      const rates = effectiveBankRatesFromPrime(charter, cb?.primeRate);
      depositTakers.push({ corp, charter, rates });
    } else {
      loanBookOnly.push({ corp, charter });
    }
  }

  const resolveCbApy = (currency: CurrencyCode): number => {
    const bankId = getBankId(getCountryIdForCurrency(currency));
    const cb = cbById.get(bankId);
    const prime =
      typeof cb?.primeRate === "number" && Number.isFinite(cb.primeRate) ? cb.primeRate : 0;
    const inflation = cb?.inflationHistory?.at(-1)?.rate ?? 0;
    return savingsApyPercent(prime, inflation, centralBankPricing.depositBonusPercentPoints);
  };

  const premiumReceiptPromise = loadInsurancePremiumReceiptsForTurn(
    db,
    depositTakers.map((row) => ({
      bankId: row.corp._id,
      charteredTurn: row.charter.charteredTurn ?? 0,
    })),
    turn
  );

  // Competing deposit shares once per currency, among the deposit takers.
  const byCurrency = new Map<CurrencyCode, DepositTaker[]>();
  for (const row of depositTakers) {
    const c = row.charter.currency as CurrencyCode;
    const list = byCurrency.get(c) ?? [];
    list.push(row);
    byCurrency.set(c, list);
  }
  const lawLeversByCountry = options.lawLeversByCountry;
  const insuredCapPromise = getInsuredCaps(db, [...byCurrency.keys()], lawLeversByCountry);
  const insuranceFundPromise = insuredCapPromise.then((caps) => ensureFunds(db, caps));
  const npcShareByBankId = new Map<string, number>();
  for (const [currency, peers] of byCurrency) {
    const shares = computeNpcDepositShare(
      peers.map((p) => ({
        bankId: p.corp._id.toString(),
        effectiveDepositRatePercent: p.rates.depositRatePercent,
        confidenceBand: p.charter.warningBand,
      })),
      resolveCbApy(currency)
    );
    // B4 market effect: deposit flight. When the currency's central bank is
    // discredited, NPC households move part of their savings into foreign
    // currency, so domestic banks capture a smaller share. The rest is not
    // destroyed, it simply stays outside the domestic banks, so the money
    // supply books still balance. Floored, and exactly 1 for a clean bank.
    const retention = domesticDepositRetention(
      cbById.get(getBankId(getCountryIdForCurrency(currency)))?.chairInfamy ?? 0
    );
    for (const s of shares) {
      npcShareByBankId.set(s.bankId, s.share * retention);
    }
  }

  const summary: BankingTurnSummary = { ...ZERO_BANKING_TURN_SUMMARY, recovery };
  steps.mark("load");

  const passCaches: BankPassCaches = {
    npcShareByBankId,
    cbById,
    premiumReceiptByKey: new Map(),
    npcLoanInterestEntries: [],
    namedLoanEntries: [],
    lawLeversByCountry,
  };
  const depositSteps = substepMarker();
  // Recovery is complete. These applied move ids are independent of
  // depositor, loan and policy reads. Keep the same barrier before writes.
  const parallelReads =
    options.batchPerBankReads !== false && depositTakers.length > 0 && !boundSession(db);
  const deliveredFlows = parallelReads ? loadBatchedDepositFlows(db, turn) : undefined;
  void deliveredFlows?.catch(() => undefined);
  const batchCashSupport =
    parallelReads &&
    depositTakers.length > 1 &&
    typeof db.client?.startSession === "function" &&
    assertTransactionSupportAtBoot().catch(() => false);
  let referenceContextPromise: ReturnType<typeof loadIncomePayoutReferenceContext> | undefined;
  const locksPromise = loadBankPassLocksAndDepositors(
    db,
    turn,
    depositTakers,
    policy.savingsAccounts === "authoritative"
      ? (depositors) => {
          if (!depositors.length) return;
          referenceContextPromise = loadIncomePayoutReferenceContext(
            db,
            depositors.map(({ _id }) => ({ characterId: _id, ownerCollection: "characters" })),
            turn
          );
          void referenceContextPromise.catch(() => undefined);
        }
      : undefined
  );
  let locksAndDepositors: Awaited<typeof locksPromise>;
  if (options.batchPerBankReads !== false && depositTakers.length > 0) {
    const [
      cohortLocks,
      sectors,
      txThresholds,
      eraUnitScale,
      legacyReceipts,
      turnLengthMinutes,
      npcBulkInputs,
      premiumReceipts,
    ] = await Promise.all([
      locksPromise,
      corporateSectorsCollection(db)
        .find(
          {
            corporationId: { $in: depositTakers.map((row) => row.corp._id) },
            sectorType: "financial",
          },
          {
            projection: {
              corporationId: 1,
              capitalStock: 1,
              revenue: 1,
              strategyId: 1,
              sectorType: 1,
            },
            batchSize: 500,
          }
        )
        .toArray(),
      loadTxThresholds(db),
      loadWorldEraUnitScale(db),
      policy.savingsAccounts !== "authoritative"
        ? loadLegacyInterestReceipts(
            db,
            depositTakers.map(({ corp }) => turnMoveKey("deposit-interest", String(corp._id), turn))
          )
        : undefined,
      policy.savingsAccounts === "authoritative" ? loadTurnLengthMinutes(db) : undefined,
      // Deposit funding and named loan servicing do not write household tranches.
      loadNpcBulkInputs(
        db,
        turn,
        depositTakers.map(({ corp, charter }) => ({
          bankId: corp._id,
          charteredTurn: charter.charteredTurn,
        }))
      ),
      premiumReceiptPromise,
    ]);
    locksAndDepositors = cohortLocks;
    passCaches.premiumReceiptByKey = premiumReceipts;
    passCaches.npcBulkInputsByBank = npcBulkInputs;
    passCaches.turnLengthMinutes = turnLengthMinutes;
    passCaches.initializedInsuranceFunds = new Set();
    passCaches.legacyInterestReceipts = legacyReceipts;
    if (legacyReceipts) {
      let audit: ReturnType<typeof loadLegacyInterestAudit> | undefined;
      passCaches.loadLegacyInterestAudit = () =>
        (audit ??= loadLegacyInterestAudit(db, [...byCurrency.keys()], txThresholds));
    }
    passCaches.namedLoansByBank = locksAndDepositors.namedLoansByBank;
    passCaches.loanBorrowers = locksAndDepositors.loanBorrowers;
    const byBank = new Map<string, CorporateSector[]>();
    for (const row of depositTakers) byBank.set(row.corp._id.toString(), []);
    for (const sector of sectors) {
      const id = sector.corporationId?.toString();
      if (!id) continue;
      const list = byBank.get(id) ?? [];
      list.push(sector);
      byBank.set(id, list);
    }
    passCaches.depositCeilingSectorsByBankId = byBank;
    passCaches.txThresholds = txThresholds;
    passCaches.eraUnitScale = eraUnitScale;
  } else {
    const [cohortLocks, premiumReceipts] = await Promise.all([locksPromise, premiumReceiptPromise]);
    locksAndDepositors = cohortLocks;
    passCaches.premiumReceiptByKey = premiumReceipts;
  }
  passCaches.depositorsByBankKey = locksAndDepositors.depositorsByBankKey;
  passCaches.borrowerKeysByBank = locksAndDepositors.borrowerKeysByBank;
  if (policy.savingsAccounts === "authoritative") passCaches.depositInterestEntries = [];
  const [insuredCaps, insuranceFunds, referenceContext, deliveredDepositFlows, canBatchCash] =
    await Promise.all([
      insuredCapPromise,
      insuranceFundPromise,
      referenceContextPromise,
      deliveredFlows ?? (depositTakers.length && loadBatchedDepositFlows(db, turn)),
      batchCashSupport,
    ]);
  passCaches.referenceContext = referenceContext;
  passCaches.insuredCapByCurrency = new Map(insuredCaps);
  passCaches.insuranceFundByCurrency = new Map(insuranceFunds);
  const stageLocks = new KeyedQueue();
  if (deliveredDepositFlows) passCaches.deliveredDepositFlows = deliveredDepositFlows;
  const addResult = (bankResult: BankPassResult) => {
    summary.banksProcessed += 1;
    summary.depositInterestPaid += bankResult.depositInterestPaid;
    summary.depositInterestShortfall += bankResult.depositInterestShortfall;
    summary.loanInterestCollected += bankResult.loanInterestCollected;
    summary.loanPrincipalRepaid += bankResult.loanPrincipalRepaid;
    summary.defaultsWrittenOff += bankResult.defaultsWrittenOff;
    summary.npcDepositDelta += bankResult.npcDepositDelta;
    summary.npcBulkShortfall += bankResult.npcBulkShortfall;
    summary.premiumShortfall += bankResult.premiumShortfall;
  };
  const bankLocks = new KeyedQueue();
  const borrowerTails = new Map<string, Promise<void>>();
  const orderedBanks = interleaveByKey(depositTakers, (row) => row.charter.currency).map((row) => {
    const id = String(row.corp._id);
    const borrowerKeys = locksAndDepositors.borrowerKeysByBank.get(id) ?? [];
    const ready = Promise.all(borrowerKeys.map((key) => borrowerTails.get(key)));
    const { promise, resolve: release } = Promise.withResolvers<void>();
    for (const key of borrowerKeys) borrowerTails.set(key, promise);
    return {
      row,
      id,
      release,
      stages: processOneBank(db, turn, row, passCaches, policy, stageLocks, { ready, release }),
    };
  });
  depositSteps.mark("depositTakers.reads");
  const borrowerLocks = new KeyedQueue();
  const borrowerInputs = (async () => {
    // Lock borrowers across the live loan-book pass and the dead-bank batch.
    // The dead-bank batch can debit a borrower without invoking its per-loan callback.
    const borrowerRows =
      loanBookOnly.length > 0
        ? await bankLoansCollection<BankLoan>(db)
            .find(
              {
                status: { $in: ["current", "arrears"] },
                lastProcessedTurn: { $ne: turn },
                borrowerType: { $in: ["character", "corporation"] },
              },
              {
                batchSize: 4_000,
                projection: { _id: 0, bankCorporationId: 1, borrowerId: 1, borrowerType: 1 },
              }
            )
            .toArray()
        : [];
    const loanBookIds = new Set(loanBookOnly.map((row) => String(row.corp._id)));
    const activeBankIds = new Set(corps.map((corp) => String(corp._id)));
    const borrowerKeysByBank = new Map<string, string[]>();
    const deadBorrowerKeys: string[] = [];
    for (const loan of borrowerRows) {
      if (!loan.borrowerId) continue;
      const key = `${loan.borrowerType === "character" ? "characters" : "corporations"}:${loan.borrowerId}`;
      const bankId = String(loan.bankCorporationId);
      if (loanBookIds.has(bankId)) {
        const keys = borrowerKeysByBank.get(bankId) ?? [];
        keys.push(key);
        borrowerKeysByBank.set(bankId, keys);
      } else if (!activeBankIds.has(bankId)) deadBorrowerKeys.push(key);
    }
    return { borrowerKeysByBank, deadBorrowerKeys };
  })();
  void borrowerInputs.catch(() => undefined);
  const startDeadBankWork = async () => {
    const { deadBorrowerKeys } = await borrowerInputs;
    const started = performance.now();
    const work = borrowerLocks.run(deadBorrowerKeys, () =>
      processDeadBankLoans(
        db,
        turn,
        async (loan, bank, target, trackInsuranceRecovery, txEntries, prefetch) => {
          const bankLevers = lawLeversByCountry?.get(getCountryIdForCurrency(bank.currency));
          if (loan.borrowerType === "npcBulk") {
            const recovered = await serviceDeadNpcBulkLoan(
              db,
              turn,
              loan,
              bank.currency,
              target,
              trackInsuranceRecovery,
              prefetch?.householdPool,
              prefetch?.householdCashUnit,
              lawLever(bankLevers, "defaultRecoveryMult")
            );
            return {
              collected: recovered.collected,
              interestCollected: recovered.interest,
              principalRepaid: recovered.principal,
              writtenOff: recovered.writtenOff,
              ...(recovered.replayed ? { replayed: true } : {}),
            };
          }
          const serviced = await servicePlayerLoan(
            db,
            turn,
            bank.corporationId,
            loan,
            bank.currency,
            bank.name,
            target,
            trackInsuranceRecovery,
            txEntries,
            prefetch?.borrower,
            lawLever(bankLevers, "bankruptcyGraceTurns")
          );
          return {
            collected: serviced.bankCredit,
            interestCollected: serviced.interestCollected,
            principalRepaid: serviced.principalRepaid,
            writtenOff: serviced.writtenOff,
            paidLocal: serviced.paidLocal,
            replayed: serviced.replayed,
            partial: serviced.partial,
          };
        }
      )
    );
    return work.finally(() => {
      const ms = performance.now() - started;
      recordBankingStage(db, turn, "deadBankLoans", ms);
      recordPhaseSubstep("loanBookOnly.deadBanks", ms);
    });
  };
  const startLoanBookWork = async () => {
    const { borrowerKeysByBank } = await borrowerInputs;
    const started = performance.now();
    return runInLanes(loanBookOnly, BANKING_LANES, (row) =>
      borrowerLocks.run(borrowerKeysByBank.get(String(row.corp._id)) ?? [], async () => {
        const loanResult = await processLoanBookOnlyBank(db, turn, row, lawLeversByCountry);
        if (!loanResult) return;
        summary.banksProcessed += 1;
        summary.loanInterestCollected += loanResult.interestCollected;
        summary.loanPrincipalRepaid += loanResult.principalRepaid;
        summary.defaultsWrittenOff += loanResult.writtenOff;
      })
    ).finally(() => recordPhaseSubstep("loanBookOnly.liveBanks", performance.now() - started));
  };
  let loanBookWork: ReturnType<typeof startLoanBookWork> | undefined;
  let deadBankWork: ReturnType<typeof startDeadBankWork> | undefined;
  const [depositTakerOutcome] = await Promise.allSettled([
    (async () => {
      type StagedBank = (typeof orderedBanks)[number] & { current?: BankPassStage };
      const banks: StagedBank[] = orderedBanks;
      const advance = async (bank: StagedBank) => {
        const next = await bank.stages.next();
        bank.current = next.done ? undefined : next.value;
        if (next.done) {
          bank.release();
          addResult(next.value);
        }
      };
      await runInLanes(banks, BANKING_LANES, advance);
      const depositFlowRequests = banks.flatMap(({ current }) =>
        current?.stage === "depositFlow" && current.request ? [current.request] : []
      );
      await stageLocks.run(
        depositFlowRequests.map(({ cbDocId }) => `centralBanks:${cbDocId}`),
        () => settleDepositFlowWave(db, turn, depositFlowRequests, !!canBatchCash)
      );
      const activeDepositTakers = banks.filter(({ current }) => current);
      await runInLanes(activeDepositTakers, BANKING_LANES, advance);
      depositSteps.mark("depositTakers.depositFlows");
      const earning = activeDepositTakers.filter(
        ({ current }) => current?.stage === "depositInterest"
      );
      const interest = earning.flatMap(({ current }) =>
        current?.stage === "depositInterest" ? [current.request] : []
      );
      await settleDepositInterestWave(db, turn, interest, referenceContext, !!canBatchCash);
      await runInLanes(earning, BANKING_LANES, advance);
      depositSteps.mark("depositTakers.interest");
      const premiumStages = banks.flatMap(({ current }) =>
        current?.stage === "premium" ? [current] : []
      );
      const premiumResults = await settleInsurancePremiumWave(
        db,
        turn,
        premiumStages.map(({ request }) => request),
        passCaches.insuranceFundByCurrency!,
        !!canBatchCash
      );
      premiumStages.forEach(({ apply }, i) => apply(premiumResults[i]!));
      depositSteps.mark("depositTakers.premiums");
      const active = banks.filter(({ current }) => current?.stage === "premium");
      await runInLanes(active, BANKING_LANES, async (bank) => {
        try {
          await bankLocks.run(locksAndDepositors.bankKeysByBank.get(bank.id) ?? [], () =>
            advance(bank)
          );
        } finally {
          bank.release();
        }
      });
      depositSteps.mark("depositTakers.namedLoans");
      const householdStages = active.flatMap(({ current }) =>
        current?.stage === "householdBook" ? [current] : []
      );
      const householdRequests = householdStages.map(({ request }) => request);
      const householdResults = await stageLocks.run(
        householdRequests.map(({ state }) => `centralBanks:${state.cbDocId}`),
        () => settleNpcBulkBookWave(db, turn, householdRequests, !!canBatchCash)
      );
      householdStages.forEach(({ apply }, i) => apply(householdResults[i]!));
      await runInLanes(active, BANKING_LANES, advance);
      depositSteps.mark("depositTakers.householdLoans");
      const publications = active.flatMap(({ current }) =>
        current?.stage === "publication" ? [current] : []
      );
      loanBookWork = startLoanBookWork();
      void loanBookWork.catch(() => undefined);
      deadBankWork = startDeadBankWork();
      void deadBankWork.catch(() => undefined);
      if (options.batchPerBankReads !== false && publications.length)
        await publishBankWave(db, turn, publications);
      else
        await runInLanes(publications, BANKING_LANES, async ({ write, apply }) => {
          apply(
            (await corporationsCollection(db).updateOne(write.filter, write.update))
              .matchedCount === 1
          );
        });
      await runInLanes(active, BANKING_LANES, advance);
    })(),
  ]);
  const interestEntries = [
    ...(passCaches.depositInterestEntries ?? []),
    ...(passCaches.npcLoanInterestEntries ?? []),
    ...(passCaches.namedLoanEntries ?? []),
  ];
  const publishInterest = (async () => {
    if (interestEntries.length > 0)
      await emitTxBulk(
        db,
        interestEntries,
        passCaches.txThresholds ?? (await loadTxThresholds(db)),
        {
          turnLengthMinutes: passCaches.turnLengthMinutes,
        }
      );
  })();
  void publishInterest.catch(() => undefined);
  try {
    if (depositTakerOutcome.status === "rejected") {
      await Promise.allSettled([loanBookWork, deadBankWork]);
      throw depositTakerOutcome.reason;
    }

    depositSteps.mark("depositTakers.publication");
    steps.mark("depositTakers");

    const [loanBookOutcome, deadBankOutcome] = await Promise.allSettled([
      loanBookWork ?? startLoanBookWork(),
      deadBankWork ?? startDeadBankWork(),
    ]);
    if (loanBookOutcome.status === "rejected") throw loanBookOutcome.reason;
    if (deadBankOutcome.status === "rejected") throw deadBankOutcome.reason;
    const deadBankResult = deadBankOutcome.value;
    steps.mark("loanBookOnly");
    summary.deadBankLoansServiced = deadBankResult.loansServiced;
    summary.loanInterestCollected += deadBankResult.interestCollected;
    summary.loanPrincipalRepaid += deadBankResult.principalRepaid;
    summary.defaultsWrittenOff += deadBankResult.defaultsWrittenOff;
    summary.deadBankRecoveredToEstate = deadBankResult.recoveredToEstate;
    summary.deadBankRecoveredToInsurer = deadBankResult.recoveredToInsurer;
    steps.mark("deadBankLoans");

    // The levy writes only its own charter fields and the federal budget, none
    // of which the serialized cash-move stages touch, so it runs beside them.
    const bankLevy = universalTaxesEnabled()
      ? timedBankingStage(db, turn, "bankLevy", () => sweepCharteredBankLevy(db, turn))
      : undefined;
    if (bankLevy) void bankLevy.catch(() => undefined);

    await timedBankingStage(db, turn, "interbank", () =>
      serviceInterbankAndCbMargin(db, turn, summary, policy.propTrading, cbById)
    );
    steps.mark("interbank");

    await timedBankingStage(db, turn, "iorb", () => processIorbPayouts(db, turn, corps, cbById));
    steps.mark("iorb");

    if (policy.bankTreasury) {
      await timedBankingStage(db, turn, "bankTreasury", async () => {
        await processBankTreasuryTurn(db, turn, policy);
      });
    }
    steps.mark("bankTreasury");

    // The repair-queue count must see interbank and treasury receipts land, but
    // the levy never writes bankMoneyMoves, so the count overlaps it.
    const unfinishedCount = bankMoneyMovesCollection<Document>(db).countDocuments({
      status: "partial",
    });
    await bankLevy;
    summary.unfinishedSettlements = await unfinishedCount;
    steps.mark("unfinishedCount");

    return summary;
  } finally {
    await publishInterest;
  }
}

/** Concurrent bank passes; a shared document still orders them. */
const BANKING_LANES = 24;

type LoanBookOnlyBank = { corp: Corporation; charter: BankCharter };

/**
 * The banking pass for a charter that lends but takes no deposits (today: an
 * investment bank). No household funding, no deposit interest, no insurance
 * premium, no NPC book; just the named loans it has originated, serviced on
 * the same terms as any other lender's, and the same end-of-pass stamp.
 */
async function processLoanBookOnlyBank(
  db: Db,
  turn: number,
  row: LoanBookOnlyBank,
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<LoanServiceResult | null> {
  const { corp } = row;
  const live = await corporationsCollection(db).findOne({ _id: corp._id }, BANK_CHARTER_ONLY);
  const charter = live?.bankCharter;
  if (!isNamedLendingCharter(charter) || charter.lastBankingTurn === turn) return null;
  // Not the type guard: a deposit taker is handled by processOneBank, and the
  // guard's else branch would narrow the charter to never.
  if (charterCapabilities(charter).acceptNpcFunding.allowed) return null;

  const currency = charter.currency as CurrencyCode;
  const bankCountryId = corp.countryId ?? getCountryIdForCurrency(currency);
  const extraGraceTurns = lawLever(lawLeversByCountry?.get(bankCountryId), "bankruptcyGraceTurns");
  const serviced = await timedBankingStage(db, turn, "loanServicing", () =>
    serviceNamedLoanBook(
      db,
      turn,
      corp,
      currency,
      charter.charteredTurn,
      undefined,
      undefined,
      undefined,
      undefined,
      extraGraceTurns
    )
  );

  const corporations = corporationsCollection(db);
  let publicationCharter = charter;
  let publishedIncome = 0;
  let published = false;
  // bounded-cas-retry(maxAttempts=3): Retry only when the single bank charter publication compare-and-set loses a concurrent fee/income write.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      const latest = await corporations.findOne(
        { _id: corp._id },
        { projection: { countryId: 1, bankCharter: 1 } }
      );
      if (
        !isNamedLendingCharter(latest?.bankCharter) ||
        latest.bankCharter.charteredTurn !== charter.charteredTurn ||
        latest.bankCharter.currency !== charter.currency
      ) {
        return serviced;
      }
      if (latest.bankCharter.lastBankingTurn === turn) return serviced;
      publicationCharter = latest.bankCharter;
    }

    const unbooked = unbookedSovereignAssetIncome(publicationCharter);
    const namedOriginationFeesForTurn = unbookedNamedLoanOriginationFees(publicationCharter);
    const underwritingFeesForTurn =
      publicationCharter.lastBankingUnderwritingFeesTurn === turn
        ? (publicationCharter.lastBankingUnderwritingFees ?? 0)
        : 0;
    const bankingIncome =
      serviced.interestCollected -
      serviced.writtenOff +
      namedOriginationFeesForTurn +
      unbooked.couponIncome +
      unbooked.realizedGain +
      underwritingFeesForTurn;
    const publication = await corporations.updateOne(
      bankingTurnPublicationFilter({
        bankId: corp._id,
        countryId: corp.countryId,
        charteredTurn: charter.charteredTurn,
        currency,
        turn,
        observedIncomeTurn: publicationCharter.lastBankingIncomeTurn,
        observedSovereignCouponIncome: publicationCharter.lastBankingSovereignCouponIncome,
        observedTreasuryRealizedGain: publicationCharter.lastBankingTreasuryRealizedGain,
        observedSovereignCouponPaidLifetime: publicationCharter.sovereignCouponIncomePaidLifetime,
        observedSovereignCouponBookedLifetime:
          publicationCharter.sovereignCouponIncomeBookedLifetime,
        observedTreasuryGainPaidLifetime: publicationCharter.treasuryRealizedGainPaidLifetime,
        observedTreasuryGainBookedLifetime: publicationCharter.treasuryRealizedGainBookedLifetime,
        observedNamedLoanOriginationFeesPaidLifetime:
          publicationCharter.namedLoanOriginationFeesPaidLifetime,
        observedNamedLoanOriginationFeesBookedLifetime:
          publicationCharter.namedLoanOriginationFeesBookedLifetime,
        observedUnderwritingFeesTurn: publicationCharter.lastBankingUnderwritingFeesTurn,
        observedUnderwritingFees: publicationCharter.lastBankingUnderwritingFees,
      }),
      {
        $set: {
          // Cash and the loan book moved through their original receipts. An
          // end-of-pass snapshot must not overwrite a concurrent origination,
          // repayment or collateral recovery.
          "bankCharter.lastBankingTurn": turn,
          "bankCharter.lastBankingIncome": bankingIncome,
          "bankCharter.lastBankingIncomeTurn": turn,
          // No deposit base, so no deposit interest and no premium; the loan
          // split still applies for the console breakdown.
          "bankCharter.lastBankingDepositInterest": 0,
          "bankCharter.lastBankingLoanInterest": serviced.interestCollected,
          "bankCharter.lastBankingSovereignCouponIncome": unbooked.couponIncome,
          "bankCharter.lastBankingTreasuryRealizedGain": unbooked.realizedGain,
          "bankCharter.sovereignCouponIncomeBookedLifetime":
            publicationCharter.sovereignCouponIncomePaidLifetime ?? 0,
          "bankCharter.treasuryRealizedGainBookedLifetime":
            publicationCharter.treasuryRealizedGainPaidLifetime ?? 0,
          "bankCharter.lastBankingLoanOriginationFees": namedOriginationFeesForTurn,
          "bankCharter.lastBankingNamedLoanOriginationFees": namedOriginationFeesForTurn,
          "bankCharter.namedLoanOriginationFeesBookedLifetime":
            publicationCharter.namedLoanOriginationFeesPaidLifetime ?? 0,
          "bankCharter.lastBankingUnderwritingFees": underwritingFeesForTurn,
          "bankCharter.lastBankingUnderwritingFeesTurn": turn,
          "bankCharter.lastBankingInterbankInterestPaid": 0,
          "bankCharter.lastBankingInterbankInterestReceived": 0,
          "bankCharter.lastBankingFacilityInterest": 0,
          "bankCharter.lastBankingInsurancePremium": 0,
          "bankCharter.lastBankingWriteoffs": serviced.writtenOff,
          updatedAt: new Date(),
        },
      }
    );
    if (publication.matchedCount > 0) {
      published = true;
      publishedIncome = bankingIncome;
      break;
    }
  }
  if (!published) {
    throw new Error(`Bank ${corp._id.toHexString()} income publication changed too often`);
  }
  if ((publicationCharter.autoUpstreamPercent ?? 0) > 0) {
    await maybeAutoUpstreamBankProfit(
      db,
      corp._id,
      turn,
      publishedIncome,
      publicationCharter.autoUpstreamPercent
    );
  }
  return serviced;
}

/**
 * The per-loan path for one household tranche of a wound-up bank. The batch
 * takes the same decision through `npcBulkInstalment`; this stays for a
 * tranche the pooled debit could not carry, and for the tests that compare the
 * two.
 */
export async function serviceDeadNpcBulkLoan(
  db: Db,
  turn: number,
  loan: BankLoan,
  currency: CurrencyCode,
  creditTarget: MoneyTarget,
  trackInsuranceRecovery: boolean,
  preloadedHouseholdPool?: number,
  preloadedCashUnit?: number,
  defaultRecoveryMult = 1
): Promise<{
  collected: number;
  interest: number;
  principal: number;
  writtenOff: number;
  replayed?: boolean;
  partial?: boolean;
}> {
  const empty = { collected: 0, interest: 0, principal: 0, writtenOff: 0 };
  if (loan.lastProcessedTurn === turn) return empty;

  const cbDocId = getBankId(getCountryIdForCurrency(currency));
  const cb =
    preloadedHouseholdPool === undefined
      ? await centralBanksCollection(db).findOne({ _id: cbDocId }, BROAD_MONEY_ONLY)
      : undefined;
  const pool =
    preloadedHouseholdPool === undefined
      ? Math.max(0, cb?.externalBroadMoney ?? 0)
      : Math.max(0, preloadedHouseholdPool);
  const defaultRate = effectiveNpcDefaultRatePercent(
    getCreditBand(loan.creditBand).defaultRatePercent,
    defaultRecoveryMult
  );
  const cashUnit =
    preloadedCashUnit !== undefined
      ? preloadedCashUnit
      : npcBulkCashUnit(pool, await readMoneyTargetBalance(db, creditTarget));
  const instalment = npcBulkInstalment({
    outstanding: loan.outstanding ?? 0,
    ratePercent: loan.ratePercent ?? 0,
    defaultRatePercent: defaultRate,
    currency,
    householdPool: pool,
    cashUnit,
  });
  const { principal, interest, writtenOff, outstanding, collected } = instalment;
  const key = `npc-loan-service:${loan._id.toString()}:${turn}`;
  const settled = await settleTransition(db, {
    key,
    kind: "npc_loan_service",
    turn,
    currency,
    legs:
      collected > 0
        ? [
            {
              kind: "debit",
              amount: collected,
              collection: "centralBanks",
              filter: { _id: cbDocId, externalBroadMoney: { $gte: collected } },
              path: "externalBroadMoney",
              note: "NPC household repayment leaves the central bank household pool",
            },
            {
              kind: "credit",
              amount: collected,
              collection: creditTarget.collection,
              filter: creditTarget.filter,
              path: creditTarget.path,
              note: creditTarget.note,
            },
          ]
        : [],
    projections: [
      {
        collection: "bankLoans",
        filter: { _id: loan._id, lastProcessedTurn: { $ne: turn } },
        update: {
          $set: {
            outstanding,
            principal: Math.max(loan.principal ?? 0, outstanding),
            status: outstanding <= 0 ? "repaid" : "current",
            lastProcessedTurn: turn,
          },
        },
        note: "the resolved charter's household tranche follows its repayment",
      },
      ...(trackInsuranceRecovery && creditTarget.collection === "depositInsuranceFunds"
        ? [
            {
              collection: "depositInsuranceFunds",
              filter: creditTarget.filter,
              update: { $inc: { measuredRecoveriesSincePricingStart: collected } },
              note: "Record borrower cash recovered for a measured resolved insurance claim",
            },
          ]
        : []),
    ],
    event: {
      kind: "loan.paid",
      command: "bank.household.service",
      amount: collected,
      meta: { borrowerType: "npcBulk", charteredTurn: loanCharterEpoch(loan) },
    },
  });
  if (settled.status === "partial" || settled.status === "rejected" || settled.error) {
    throw new Error(settled.error ?? "Resolved household loan recovery could not settle");
  }
  if (settled.status === "replayed") return { ...empty, replayed: true };
  return { collected, interest, principal, writtenOff };
}
