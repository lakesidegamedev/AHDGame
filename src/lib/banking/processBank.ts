import type { DepositInterestRequest } from "./depositInterestWave";
import { representedCashDelta } from "@/lib/banking/rules/representedCashDelta";
import { KeyedQueue } from "@/lib/turn/settlementLanes";
import {
  type DepositFlowRequest,
  type NpcBulkBookRequest,
  type NpcBulkResult,
  requireFreshBankStageKeys,
  insertBankStageAliases,
  BankStageBatchGuardMiss,
  type NpcBulkInput,
} from "@/lib/banking/npcBulkLoanService";

import { creditIncomeAfterTax } from "@/lib/budget/incomePayout";
import type { IncomePayoutReferenceContext } from "@/lib/budget/incomePayoutContext";

import type { AnyBulkWriteOperation, ObjectId, Db, UpdateOneModel } from "mongodb";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { isDuplicateKeyError } from "@/lib/api/errors";
import { depositInsuranceFundsCollection } from "@/lib/db/repositories/depositInsuranceFunds";
import { createHash } from "node:crypto";
import { forgetSettlementTarget } from "@/lib/banking/settlementReadSnapshot";
import type { BankingTransition } from "@/lib/banking/rules/boundary";

import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { BankCharter, BankLoan, DepositInsuranceFund } from "@/lib/db/types/bank";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { getBankId } from "@/lib/centralBank/helpers";
import { type BankingPolicySnapshot } from "@/lib/banking/policy";

import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";

import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { recordBankingStage } from "@/lib/banking/telemetry";

import { equityCappedDepositCeiling } from "@/lib/banking/deposits";

import {
  bankingTurnPublicationFilter,
  insurancePremiumBasisForTurn,
  insurancePremiumReceiptKey,
  settleInsurancePremiumForTurn,
  type FrozenInsurancePremiumReceipt,
  type SettleInsurancePremiumInput,
  type SettleInsurancePremiumResult,
} from "@/lib/banking/insurancePremium";
import {
  computeEvidenceBasedPremiumAnnualRate,
  computeInsurancePremium,
} from "@/lib/banking/rules/insurance";
import { unbookedSovereignAssetIncome } from "@/lib/banking/rules/sovereignClaims";
import { unbookedNamedLoanOriginationFees } from "@/lib/banking/rules/namedOriginationFees";
import { maybeAutoUpstreamBankProfit } from "@/lib/banking/bankCash";
import { npcFlowDelta, perTurnInterest } from "@/lib/banking/rules/loans";
import { npcBulkCashUnit, truncateNpcBulkCash } from "@/lib/banking/rules/npcBulkCash";
import {
  settleLegacyDepositInterest,
  type loadLegacyInterestAudit,
  type loadLegacyInterestReceipts,
} from "@/lib/banking/legacyDepositInterest";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { oid } from "@/lib/banking/rules/boundary";
import { playerDepositRatePercent } from "@/lib/banking/rates";
import { depositCeilingFromSectors, getBankDepositCeiling } from "@/lib/banking/capacityAllocation";
import { roundSavingsAmount } from "@/lib/currency/rules/savingsInterest";

import { emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import { isDepositTakingCharter } from "@/lib/banking/charterKinds";

import { getCashReserves, bankEquity } from "@/lib/banking/bankCash";

import { serviceNamedLoanBook } from "@/lib/banking/namedLoanBook";

import { defaultReserveRequirement } from "@/lib/banking/rules/reserves";
import { turnMoveKey } from "@/lib/banking/moneyMove";

import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";

export type DepositTaker = {
  corp: Corporation;
  charter: BankCharter;
  rates: { depositRatePercent: number; lendingRatePercent: number };
};

export type BankPassCaches = {
  referenceContext?: IncomePayoutReferenceContext;
  deliveredDepositFlows?: ReadonlySet<string>;
  depositInterestEntries?: TxInput[];
  npcLoanInterestEntries?: TxInput[];
  namedLoanEntries?: TxInput[];
  borrowerKeysByBank?: ReadonlyMap<string, readonly string[]>;
  namedLoansByBank?: ReadonlyMap<string, readonly BankLoan[]>;
  loanBorrowers?: import("@/lib/turn/bankingPassLocks").PreloadedLoanBorrowers;
  eraUnitScale?: number;
  npcShareByBankId: Map<string, number>;
  premiumReceiptByKey: Map<string, FrozenInsurancePremiumReceipt>;
  initializedInsuranceFunds?: Set<CurrencyCode>;
  insuredCapByCurrency?: ReadonlyMap<CurrencyCode, number>;
  insuranceFundByCurrency?: Map<CurrencyCode, DepositInsuranceFund>;
  cbById: Map<
    string,
    Pick<
      CentralBank,
      "_id" | "primeRate" | "inflationHistory" | "externalBroadMoney" | "bankReserveRequirement"
    >
  >;
  /** Batched mode: financial sectors per deposit taker, read once for the cohort. */
  depositCeilingSectorsByBankId?: ReadonlyMap<
    string,
    readonly Pick<CorporateSector, "capitalStock" | "revenue" | "strategyId" | "sectorType">[]
  >;
  /** Batched mode: the turn's transaction-log thresholds, read once. */
  txThresholds?: TxThresholds;
  turnLengthMinutes?: number;
  npcBulkInputsByBank?: ReadonlyMap<string, NpcBulkInput>;
  legacyInterestReceipts?: Awaited<ReturnType<typeof loadLegacyInterestReceipts>>;
  loadLegacyInterestAudit?: () => ReturnType<typeof loadLegacyInterestAudit>;
  /** Batched mode: player depositors keyed by `<currency>:<bankIdHex>`, preloaded with lock keys. */
  depositorsByBankKey?: ReadonlyMap<
    string,
    readonly {
      _id: ObjectId;
      name?: string;
      currencyBalances?: { savings?: Partial<Record<CurrencyCode, number>> };
    }[]
  >;
  /** Turn-cached mechanical law levers per country (0 extra DB queries). */
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
};

export type BankPassResult = {
  loanOriginationFeesCollected: number;
  depositInterestPaid: number;
  depositInterestShortfall: number;
  loanInterestCollected: number;
  loanPrincipalRepaid: number;
  defaultsWrittenOff: number;
  npcDepositDelta: number;
  npcBulkShortfall: number;
  premiumShortfall: number;
  insurancePremiumPaid: number;
  bankingIncome: number;
};

export type BankPassStage =
  | { stage: "depositFlow"; request?: DepositFlowRequest }
  | { stage: "depositInterest"; request: DepositInterestRequest }
  | {
      stage: "premium";
      request: PremiumRequest;
      apply: (result: SettleInsurancePremiumResult) => void;
    }
  | { stage: "householdBook"; request: NpcBulkBookRequest; apply: (result: NpcBulkResult) => void }
  | { stage: "publication"; write: UpdateOneModel<Corporation>; apply: (matched: boolean) => void };

export async function* processOneBank(
  db: Db,
  turn: number,
  row: DepositTaker,
  caches: BankPassCaches,
  policy: BankingPolicySnapshot,
  stageLocks: KeyedQueue = new KeyedQueue(),
  loanStage?: { ready: Promise<unknown>; release: () => void }
): AsyncGenerator<BankPassStage, BankPassResult, void> {
  const { corp, charter, rates } = row;
  const currency = charter.currency as CurrencyCode;
  const bankIdHex = corp._id.toString();
  const result: BankPassResult = {
    loanOriginationFeesCollected: 0,
    depositInterestPaid: 0,
    depositInterestShortfall: 0,
    loanInterestCollected: 0,
    loanPrincipalRepaid: 0,
    defaultsWrittenOff: 0,
    npcDepositDelta: 0,
    npcBulkShortfall: 0,
    premiumShortfall: 0,
    insurancePremiumPaid: 0,
    bankingIncome: 0,
  };

  // Re-check idempotency against live doc (concurrent / retry safety).
  const live =
    caches.namedLoansByBank !== undefined
      ? corp
      : await corporationsCollection(db).findOne(
          { _id: corp._id },
          { projection: { liquidCapital: 1, bankCharter: 1, countryId: 1 } }
        );
  if (!live?.bankCharter || live.bankCharter.lastBankingTurn === turn) {
    return result;
  }
  if (!isDepositTakingCharter(live.bankCharter)) {
    return result;
  }

  let cashReserves = getCashReserves(live.bankCharter);
  let npcDeposits = Math.max(0, live.bankCharter.npcDeposits ?? 0);
  let totalLoans = Math.max(0, live.bankCharter.totalLoans ?? 0);
  // Once the currency's savings accounts are the book of record, the player
  // balances held here arrived as cash (the holder change moved the backing)
  // and the bank owes them exactly as it owes the household book: reserves,
  // equity, the ceiling and the loan capacity all count them from this turn.
  const playerDepositsAreLiabilities = savingsReadsAuthoritative(policy, currency);
  const sheetOptions = { playerDepositsAreLiabilities };
  const bankCountryId = live.countryId ?? getCountryIdForCurrency(currency);
  const countryLevers = caches.lawLeversByCountry?.get(bankCountryId);
  const depositInsuranceMult = lawLever(countryLevers, "depositInsuranceMult");
  const bankruptcyGraceTurns = lawLever(countryLevers, "bankruptcyGraceTurns");
  const defaultRecoveryMult = lawLever(countryLevers, "defaultRecoveryMult");

  // (a) Player depositors, loaded once. The total here and the interest pass
  // in (c) below use the same rows (NPC flow in (b) does not touch player
  // savings, so reading them up front is equivalent). When the pass already
  // preloaded depositors alongside lock keys, reuse that snapshot directly.
  const preloadedDepositors = caches.depositorsByBankKey?.get(`${currency}:${bankIdHex}`);
  const depositors =
    preloadedDepositors ??
    (await charactersCollection(db)
      .find({ [`currencyBalances.savingsHolder.${currency}`]: bankIdHex })
      // `name` is projected for the interest ledger legs in (c): the alternative
      // is one lookup per depositor per bank per turn.
      .project({ _id: 1, name: 1, [`currencyBalances.savings.${currency}`]: 1 })
      .toArray());
  const depositorNameById = new Map(
    depositors.map((ch) => [ch._id.toString(), ch.name ?? "Depositor"])
  );
  const playerDeposits = depositors.reduce((sum, ch) => {
    const bal = ch.currencyBalances?.savings?.[currency] ?? 0;
    return sum + (typeof bal === "number" && Number.isFinite(bal) && bal > 0 ? bal : 0);
  }, 0);

  // Deposit ceiling from financial-sector capacity × branch share. Caps NPC
  // target (and therefore inflow). Outflow always allowed. Player deposits
  // alone above the ceiling are grandfathered: NPC target contribution → 0.
  const preloadedSectors = caches.depositCeilingSectorsByBankId?.get(bankIdHex);
  const capacityCeiling = preloadedSectors
    ? depositCeilingFromSectors(
        live.bankCharter,
        preloadedSectors,
        caches.eraUnitScale ?? (await loadWorldEraUnitScale(db))
      )
    : await getBankDepositCeiling(db, {
        ...corp,
        bankCharter: live.bankCharter,
        liquidCapital: live.liquidCapital,
      });
  // Capacity sizes the ceiling, but a bank may only anchor a deposit base it has
  // the capital to stand behind. Cap the ceiling at a leverage multiple of book
  // equity so an undercapitalized bank cannot grow or maintain a base far
  // larger than its capital. Negative equity drives this to 0,
  // and the normal per-turn NPC outflow then unwinds the excess gradually.
  const depositCeiling = equityCappedDepositCeiling(
    capacityCeiling,
    bankEquity(live.bankCharter, sheetOptions)
  );
  const npcRoom = Math.max(0, depositCeiling - playerDeposits);

  // (b) NPC deposit flow - CB update first, then corp npcDeposits
  let stageStarted = Date.now();
  const stageDone = (
    stage: "funding" | "depositInterest" | "insurancePremium" | "loanServicing" | "householdBook"
  ) => {
    recordBankingStage(db, turn, stage, Date.now() - stageStarted);
    stageStarted = Date.now();
  };
  const cbDocId = getBankId(getCountryIdForCurrency(currency));
  const cb = caches.cbById.get(cbDocId);
  const openingPool = () =>
    typeof cb?.externalBroadMoney === "number" && Number.isFinite(cb.externalBroadMoney)
      ? Math.max(0, cb.externalBroadMoney)
      : 0;
  const share = caches.npcShareByBankId.get(bankIdHex) ?? 0;
  const planDepositFlow = (externalBroadMoney: number) => {
    const targetNpc = Math.min(share * externalBroadMoney, npcRoom);
    // Leave withdrawals the vault cannot cover on the depositor book.
    const delta = truncateNpcBulkCash(
      Math.max(npcFlowDelta(npcDeposits, targetNpc), -Math.floor(cashReserves * 100) / 100),
      npcBulkCashUnit(cashReserves, externalBroadMoney)
    );
    if (!delta) return null;
    const inflow = delta > 0;
    const transition: BankingTransition = {
      key: turnMoveKey(inflow ? "npc-deposit-in" : "npc-deposit-out", bankIdHex, turn),
      kind: "npc_deposit_flow",
      turn,
      currency,
      legs: [
        {
          kind: inflow ? "debit" : "credit",
          amount: Math.abs(delta),
          collection: "centralBanks",
          filter: { _id: cbDocId },
          path: "externalBroadMoney",
          note: inflow ? "households move money into the bank" : "households take money out",
        },
        {
          kind: inflow ? "credit" : "debit",
          amount: Math.abs(delta),
          collection: "corporations",
          filter: { _id: oid(bankIdHex), "bankCharter.status": "active" },
          path: "bankCharter.cashReserves",
          note: inflow ? "deposit arrives as vault cash" : "withdrawal leaves the vault",
        },
      ],
      projections: [
        {
          collection: "corporations",
          filter: { _id: oid(bankIdHex), "bankCharter.status": "active" },
          update: { $inc: { "bankCharter.npcDeposits": delta } },
          note: "household deposit aggregate follows the cash",
        },
      ],
      event: {
        kind: "account.deposited",
        command: "bank.household.flow",
        amount: delta,
        meta: { targetNpc, share },
      },
    };
    return { delta, transition };
  };
  const flowKeys = [
    turnMoveKey("npc-deposit-in", bankIdHex, turn),
    turnMoveKey("npc-deposit-out", bankIdHex, turn),
  ];
  const applyDepositFlow = (delta: number, cashApplied: boolean, depositsApplied: boolean) => {
    if (cashApplied) {
      cashReserves = Math.max(0, cashReserves + delta);
      if (cb) cb.externalBroadMoney = Math.max(0, openingPool() - delta);
      result.npcDepositDelta += delta;
    }
    if (depositsApplied) npcDeposits = Math.max(0, npcDeposits + delta);
  };
  const settleDepositFlow = async () => {
    const plan = planDepositFlow(openingPool());
    if (!plan) return;
    const flow = await settleTransition(db, plan.transition);
    applyDepositFlow(
      plan.delta,
      flow.status === "applied" && flow.appliedLegs.length === 2,
      flow.newlyAppliedProjections.includes(0)
    );
  };
  yield {
    stage: "depositFlow",
    request: flowKeys.some((key) => caches.deliveredDepositFlows?.has(key))
      ? undefined
      : {
          bankId: corp._id,
          cbDocId,
          currency,
          flowKeys,
          openingPool,
          plan: planDepositFlow,
          apply: (delta) => applyDepositFlow(delta, true, true),
          setOpeningPool: cb
            ? (pool) => {
                cb.externalBroadMoney = pool;
              }
            : undefined,
          fallback: settleDepositFlow,
        },
  };

  stageDone("funding");

  // (c) Deposit interest - player balances + npcDeposits, paid from cashReserves
  //
  // Pointer-model pricing: player savings never arrived as vault cash, so the
  // bank pays only the premium over the CB base APY; the base accrues to the
  // saver in savingsInterestTurn. Authoritative currencies keep the full rate
  // because the backing cash is in the vault and the liability is real.
  const cbApyDoc = caches.cbById.get(cbDocId);
  const cbApyPrime =
    typeof cbApyDoc?.primeRate === "number" && Number.isFinite(cbApyDoc.primeRate)
      ? cbApyDoc.primeRate
      : 0;
  const cbApyInflation = cbApyDoc?.inflationHistory?.at(-1)?.rate ?? 0;
  const playerRatePercent = playerDepositRatePercent(
    rates.depositRatePercent,
    playerDepositsAreLiabilities,
    cbApyPrime,
    cbApyInflation
  );
  type PlayerCredit = { characterId: ObjectId; interest: number };
  const playerCredits: PlayerCredit[] = [];
  let playerInterestDue = 0;
  for (const ch of depositors) {
    const bal = ch.currencyBalances?.savings?.[currency] ?? 0;
    if (!(bal > 0)) continue;
    const interest = perTurnInterest(bal, playerRatePercent, currency);
    if (interest <= 0) continue;
    playerCredits.push({ characterId: ch._id, interest });
    playerInterestDue += interest;
  }
  const npcInterestDue = perTurnInterest(npcDeposits, rates.depositRatePercent, currency);
  const totalInterestDue = playerInterestDue + npcInterestDue;

  const interestShortfall = Math.max(0, totalInterestDue - cashReserves);
  let interestScale = 1;
  if (totalInterestDue > cashReserves && totalInterestDue > 0) {
    interestScale = cashReserves / totalInterestDue;
    result.depositInterestShortfall += totalInterestDue - cashReserves;
  }

  const credits = playerCredits.flatMap((pc) => {
    const paid = roundSavingsAmount(pc.interest * interestScale, currency);
    return paid > 0 ? [{ pc, paid }] : [];
  });
  const playerInterestPaid = credits.reduce((sum, { paid }) => sum + paid, 0);
  // Persist the original allocation before paying any legacy saver. The shell
  // keeps recipient writes batched and recovery verifies every target receipt.
  const interestMoveKey = turnMoveKey("deposit-interest", bankIdHex, turn);
  let playerInterestSettled = 0;
  let playerInterestWithheld = 0;
  const netInterestByCharacter = new Map<string, number>();
  let legacyInterestDebit = 0;
  let legacyNewCredits = new Map<string, number>();
  let npcInterestPaid = roundSavingsAmount(npcInterestDue * interestScale, currency);

  const authoritativeInterest =
    policy.savingsAccounts === "authoritative" && playerInterestPaid > 0;
  let settledIncome: Awaited<ReturnType<typeof creditIncomeAfterTax>> | undefined;
  if (authoritativeInterest) {
    yield {
      stage: "depositInterest",
      request: {
        source: "bank-interest:" + bankIdHex,
        now: new Date(),
        credits: credits.map(({ pc, paid }) => ({
          characterId: pc.characterId,
          ownerCollection: "characters",
          currency,
          gross: paid,
          income: paid,
          destination: "currencyBalances.savings." + currency,
          interest: { authoritative: true, bankId: corp._id },
        })),
        apply: (paid) => {
          settledIncome = paid;
        },
      },
    };
  }

  await stageLocks.run(
    policy.savingsAccounts === "authoritative" && playerInterestPaid <= 0
      ? []
      : depositors.map((depositor) => `characters:${depositor._id}`),
    async () => {
      if (authoritativeInterest) {
        if (!settledIncome) throw new Error("Deposit interest wave did not settle");
        const withheld = settledIncome.reduce((sum, credit) => sum + credit.gross - credit.net, 0);
        for (const credit of settledIncome)
          netInterestByCharacter.set(credit.characterId.toHexString(), credit.net);
        playerInterestWithheld = withheld;
        cashReserves = Math.max(0, cashReserves - withheld);
        playerInterestSettled = playerInterestPaid;
        {
          const entries: TxInput[] = credits.map(({ pc, paid }) => ({
            type: "bank_deposit_interest" as const,
            turn,
            createdAt: new Date(),
            subjectType: "character" as const,
            subjectId: pc.characterId,
            subjectName: depositorNameById.get(pc.characterId.toString()) ?? "Depositor",
            amount: paid,
            currencyCode: currency,
            counterpartyType: "corporation" as const,
            counterpartyId: corp._id,
            counterpartyName: corp.name,
            meta: {
              ratePercent: playerRatePercent,
              retainedAsBacking: true,
              incomeTaxAtSource: true,
            },
          }));
          if (caches.depositInterestEntries) caches.depositInterestEntries.push(...entries);
          else
            await emitTxBulk(db, entries, caches.txThresholds ?? (await loadTxThresholds(db)), {
              turnLengthMinutes: caches.turnLengthMinutes,
            });
        }
      } else if (policy.savingsAccounts !== "authoritative") {
        const settled = await settleLegacyDepositInterest(
          db,
          {
            key: interestMoveKey,
            bankId: corp._id,
            bankName: corp.name,
            currency,
            charteredTurn: charter.charteredTurn,
            turn,
            npcInterestPaid,
            ratePercent: playerRatePercent,
            shortfall: interestShortfall,
            credits: credits.map(({ pc, paid }) => ({
              characterId: pc.characterId,
              amount: paid,
              name: depositorNameById.get(pc.characterId.toString()) ?? "Depositor",
            })),
          },
          {
            receipt: caches.legacyInterestReceipts
              ? (caches.legacyInterestReceipts.get(interestMoveKey) ?? null)
              : undefined,
            loadAudit: caches.loadLegacyInterestAudit,
          }
        );
        playerInterestSettled = settled.paid;
        playerInterestWithheld = settled.withheld ?? 0;
        legacyInterestDebit = settled.newlyDebited;
        legacyNewCredits = settled.newlyCredited;
        npcInterestPaid = settled.npcInterestPaid;
        result.depositInterestShortfall += settled.shortfall - interestShortfall;
        if (legacyInterestDebit > 0 || legacyNewCredits.size > 0)
          emitBankingAuditEvent(
            {
              kind: "account.interest_paid",
              command: "bank.turn.depositInterest",
              turn,
              outcome: "ok",
              bankId: bankIdHex,
              currency,
              amount: settled.paid,
              settlementId: interestMoveKey,
            },
            db
          );
      }
    }
  );

  const totalInterestPaid = playerInterestSettled + npcInterestPaid;
  if (totalInterestPaid > 0) {
    // Only the PLAYER half leaves the building. A player's interest is credited
    // to `currencyBalances.savings`, which is their own balance sheet, so the
    // cash goes with it. An NPC household's interest is credited to the account
    // it already holds AT this bank: the liability grows and the cash stays
    // exactly where it is.
    //
    // The player half already moved in the database above; this keeps the
    // in-memory figure the rest of the pass decides on in step with it. Under
    // the account model nothing left: the interest stayed in the vault as the
    // account's backing and the liability grew instead.
    if (policy.savingsAccounts !== "authoritative") {
      cashReserves = Math.max(0, cashReserves - legacyInterestDebit);
    }
    npcDeposits = Math.max(0, npcDeposits + npcInterestPaid);
    result.depositInterestPaid += totalInterestPaid;
  }

  stageDone("depositInterest");

  // (c2) Deposit insurance premium - after interest, before loan servicing.
  // insuredDeposits ≈ Σ min(playerBal, cap) + npcDeposits (NPC fully insured).
  const paidByCharId = new Map<string, number>();
  for (const { pc, paid } of credits) {
    const id = pc.characterId.toString();
    paidByCharId.set(
      id,
      policy.savingsAccounts === "authoritative"
        ? (netInterestByCharacter.get(id) ?? paid)
        : (legacyNewCredits.get(id) ?? 0)
    );
  }
  const storedReserveRatio = cb?.bankReserveRequirement;
  const reserveRatioRequired =
    caches.eraUnitScale === undefined
      ? undefined
      : typeof storedReserveRatio === "number" && Number.isFinite(storedReserveRatio)
        ? storedReserveRatio
        : defaultReserveRequirement(caches.eraUnitScale);
  const premiumBasis = await insurancePremiumBasisForTurn(db, {
    currency,
    depositorSavings: depositors.map((ch) => ({
      id: ch._id.toString(),
      balance: ch.currencyBalances?.savings?.[currency] ?? 0,
    })),
    interestPaidByDepositor: paidByCharId,
    npcDeposits,
    playerDepositsAreLiabilities,
    playerDeposits,
    playerInterestSettled: playerInterestSettled - playerInterestWithheld,
    cashReserves,
    reserveRatioRequired,
    insuredCap: caches.insuredCapByCurrency?.get(currency),
    depositInsuranceMult,
  });
  const premiumReceipt =
    caches.premiumReceiptByKey.get(
      insurancePremiumReceiptKey(corp._id, charter.charteredTurn ?? 0, turn)
    ) ?? null;
  const premiumInput: SettleInsurancePremiumInput = {
    bankId: corp._id,
    countryId: live.countryId,
    charteredTurn: charter.charteredTurn,
    currency,
    turn,
    insuredDeposits: premiumBasis.insuredDeposits,
    cashReserves,
    reserveRatioActual: premiumBasis.reserveRatioActual,
    reserveRatioRequired: premiumBasis.reserveRatioRequired,
  };
  const settlePremium = () =>
    settleInsurancePremiumForTurn(
      db,
      premiumInput,
      premiumReceipt,
      caches.initializedInsuranceFunds,
      caches.insuranceFundByCurrency
    );
  yield {
    stage: "premium",
    request: { input: premiumInput, receipt: premiumReceipt, fallback: settlePremium },
    apply: (premium) => {
      result.premiumShortfall += premium.shortfall;
      cashReserves = premium.cashReservesAfter ?? Math.max(0, cashReserves - premium.cashDebited);
      if (premium.applied) result.insurancePremiumPaid += premium.premiumPaid;
    },
  };

  stageDone("insurancePremium");

  // (d) Named loan servicing. Shared with the loan-book-only pass below.
  if (loanStage) await loanStage.ready;
  const namedBook = await stageLocks
    .run(caches.borrowerKeysByBank?.get(bankIdHex) ?? [], () =>
      serviceNamedLoanBook(
        db,
        turn,
        corp,
        currency,
        charter.charteredTurn,
        caches.txThresholds,
        caches.namedLoansByBank?.get(bankIdHex) ?? (caches.namedLoansByBank ? [] : undefined),
        caches.loanBorrowers,
        caches.namedLoanEntries,
        bankruptcyGraceTurns
      )
    )
    .finally(() => loanStage?.release());
  result.loanInterestCollected += namedBook.interestCollected;
  result.loanPrincipalRepaid += namedBook.principalRepaid;
  result.defaultsWrittenOff += namedBook.writtenOff;
  cashReserves += namedBook.bankCredit;
  totalLoans = Math.max(0, totalLoans + namedBook.totalLoansDelta);

  stageDone("loanServicing");

  // (e) NPC household loans. The book grows only from deposits actually held
  // by this bank after its reserve requirement. Rates set utilization, while
  // named loans consume the same capacity inside serviceNpcBulkBook.
  // Only cash-backed deposits can fund a loan; you cannot lend a pointer.
  const loanFundingCapacity =
    (npcDeposits + premiumBasis.playerCashDeposits) * (1 - premiumBasis.reserveRatioRequired);
  yield {
    stage: "householdBook",
    request: {
      bankId: corp._id,
      charteredTurn: charter.charteredTurn,
      currency,
      lendingRatePercent: rates.lendingRatePercent,
      state: {
        loanFundingCapacity,
        primeRatePercent: cb?.primeRate ?? 0,
        cashReserves,
        totalLoans,
        cbDocId,
        cb,
        bankName: corp.name,
        requiredReserves:
          (npcDeposits + premiumBasis.playerCashDeposits) * premiumBasis.reserveRatioRequired,
        lendingProfile: charter.lendingProfile,
        defaultRecoveryMult,
      },
      preloaded: caches.npcBulkInputsByBank?.get(bankIdHex),
      thresholds: caches.txThresholds,
      interestEntries: caches.npcLoanInterestEntries,
    },
    apply: (bulkResult) => {
      result.loanInterestCollected += bulkResult.interestCollected;
      result.loanOriginationFeesCollected += bulkResult.feesCollected;
      result.defaultsWrittenOff += bulkResult.writtenOff;
      result.npcBulkShortfall += bulkResult.shortfall;
    },
  };

  stageDone("householdBook");

  // (f) Recompute aggregates + stamp lastBankingTurn (END of bank pass)
  const finalPlayerDeposits = playerDeposits + playerInterestSettled - playerInterestWithheld;
  const totalDeposits = finalPlayerDeposits + npcDeposits;
  const baseBankingIncome =
    result.loanInterestCollected +
    result.loanOriginationFeesCollected -
    result.depositInterestPaid -
    result.insurancePremiumPaid -
    result.defaultsWrittenOff;
  let publicationCharter = live.bankCharter;
  let bankingIncome = baseBankingIncome;
  let sovereignCouponIncomeForTurn = 0;
  let treasuryRealizedGainForTurn = 0;
  let namedOriginationFeesForTurn = 0;
  let underwritingFeesForTurn = 0;
  let published = false;
  let superseded = false;
  const corporations = corporationsCollection(db);
  // bounded-cas-retry(maxAttempts=3): Retry only when the single bank charter publication compare-and-set loses a concurrent fee/income write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const unbooked = unbookedSovereignAssetIncome(publicationCharter);
    sovereignCouponIncomeForTurn = unbooked.couponIncome;
    treasuryRealizedGainForTurn = unbooked.realizedGain;
    namedOriginationFeesForTurn = unbookedNamedLoanOriginationFees(publicationCharter);
    underwritingFeesForTurn =
      publicationCharter.lastBankingUnderwritingFeesTurn === turn
        ? (publicationCharter.lastBankingUnderwritingFees ?? 0)
        : 0;
    const totalOriginationFeesForTurn =
      result.loanOriginationFeesCollected + namedOriginationFeesForTurn;
    bankingIncome =
      baseBankingIncome +
      namedOriginationFeesForTurn +
      sovereignCouponIncomeForTurn +
      treasuryRealizedGainForTurn +
      underwritingFeesForTurn;

    const filter = bankingTurnPublicationFilter({
      bankId: corp._id,
      countryId: live.countryId,
      charteredTurn: live.bankCharter.charteredTurn,
      currency,
      turn,
      observedIncomeTurn: publicationCharter.lastBankingIncomeTurn,
      observedSovereignCouponIncome: publicationCharter.lastBankingSovereignCouponIncome,
      observedTreasuryRealizedGain: publicationCharter.lastBankingTreasuryRealizedGain,
      observedSovereignCouponPaidLifetime: publicationCharter.sovereignCouponIncomePaidLifetime,
      observedSovereignCouponBookedLifetime: publicationCharter.sovereignCouponIncomeBookedLifetime,
      observedTreasuryGainPaidLifetime: publicationCharter.treasuryRealizedGainPaidLifetime,
      observedTreasuryGainBookedLifetime: publicationCharter.treasuryRealizedGainBookedLifetime,
      observedNamedLoanOriginationFeesPaidLifetime:
        publicationCharter.namedLoanOriginationFeesPaidLifetime,
      observedNamedLoanOriginationFeesBookedLifetime:
        publicationCharter.namedLoanOriginationFeesBookedLifetime,
      observedUnderwritingFeesTurn: publicationCharter.lastBankingUnderwritingFeesTurn,
      observedUnderwritingFees: publicationCharter.lastBankingUnderwritingFees,
    });
    const update = {
      $set: {
        // Cash is deliberately absent. Every movement in this pass now applies
        // its own guarded `$inc` through the money primitive, so writing the
        // in-memory figure here would silently overwrite anything that moved
        // concurrently and would resurrect money a failed leg never sent. What
        // is left are the derived aggregates, which are recomputed from the
        // ledgers each turn and are not balances anyone can claim.
        "bankCharter.npcDeposits": npcDeposits,
        "bankCharter.totalDeposits": totalDeposits,
        "bankCharter.depositCeiling": depositCeiling,
        "bankCharter.lastBankingTurn": turn,
        "bankCharter.lastBankingIncome": bankingIncome,
        "bankCharter.lastBankingIncomeTurn": turn,
        // The per-turn split behind the net above, so the console can show
        // interest paid vs earned from the ledger instead of estimating.
        // Interbank / facility legs land after this stamp and $inc both the
        // net and their own lines below, starting from zero here.
        "bankCharter.lastBankingDepositInterest": result.depositInterestPaid,
        "bankCharter.lastBankingLoanInterest": result.loanInterestCollected,
        "bankCharter.lastBankingSovereignCouponIncome": sovereignCouponIncomeForTurn,
        "bankCharter.lastBankingTreasuryRealizedGain": treasuryRealizedGainForTurn,
        "bankCharter.sovereignCouponIncomeBookedLifetime":
          publicationCharter.sovereignCouponIncomePaidLifetime ?? 0,
        "bankCharter.treasuryRealizedGainBookedLifetime":
          publicationCharter.treasuryRealizedGainPaidLifetime ?? 0,
        "bankCharter.lastBankingLoanOriginationFees": totalOriginationFeesForTurn,
        "bankCharter.lastBankingNamedLoanOriginationFees": namedOriginationFeesForTurn,
        "bankCharter.namedLoanOriginationFeesBookedLifetime":
          publicationCharter.namedLoanOriginationFeesPaidLifetime ?? 0,
        "bankCharter.lastBankingUnderwritingFees": underwritingFeesForTurn,
        "bankCharter.lastBankingUnderwritingFeesTurn": turn,
        "bankCharter.lastBankingInterbankInterestPaid": 0,
        "bankCharter.lastBankingInterbankInterestReceived": 0,
        "bankCharter.lastBankingFacilityInterest": 0,
        "bankCharter.lastBankingInsurancePremium": result.insurancePremiumPaid,
        "bankCharter.lastBankingWriteoffs": result.defaultsWrittenOff,
        updatedAt: new Date(),
      },
    };
    let matched = false;
    if (attempt === 0) {
      yield {
        stage: "publication",
        write: { filter, update },
        apply: (value) => {
          matched = value;
        },
      };
    } else {
      matched = (await corporations.updateOne(filter, update)).matchedCount === 1;
    }
    if (matched) {
      published = true;
      break;
    }
    const current = await corporations.findOne(
      { _id: corp._id },
      { projection: { countryId: 1, bankCharter: 1 } }
    );
    const latestCharter = current?.bankCharter;
    if (
      !latestCharter ||
      current?.countryId !== live.countryId ||
      latestCharter.status !== "active" ||
      latestCharter.charteredTurn !== live.bankCharter.charteredTurn ||
      latestCharter.currency !== currency
    ) {
      superseded = true;
      break;
    }
    if (latestCharter.lastBankingTurn === turn) {
      published = true;
      break;
    }
    publicationCharter = latestCharter;
  }
  if (!published && !superseded) {
    throw new Error(
      `Banking turn ${turn} could not publish for ${corp._id.toString()} after a concurrent charter update`
    );
  }

  result.loanOriginationFeesCollected += namedOriginationFeesForTurn;
  result.bankingIncome = bankingIncome;

  if (published && !superseded && (publicationCharter.autoUpstreamPercent ?? 0) > 0) {
    await maybeAutoUpstreamBankProfit(
      db,
      corp._id,
      turn,
      bankingIncome,
      publicationCharter.autoUpstreamPercent
    );
  }

  return result;
}

export async function publishBankWave(
  db: Db,
  turn: number,
  publications: Array<Extract<BankPassStage, { stage: "publication" }>>
) {
  if (!publications.length) return;
  const corporations = corporationsCollection(db);
  if (publications.length === 1) {
    const [{ write, apply }] = publications;
    apply((await corporations.updateOne(write.filter, write.update)).matchedCount === 1);
    return;
  }
  const { matchedCount } = await corporations.bulkWrite(
    publications.map(({ write }) => ({ updateOne: write })),
    { ordered: false }
  );
  if (matchedCount === publications.length) {
    for (const publication of publications) publication.apply(true);
    return;
  }
  const published = await corporations
    .find(
      {
        _id: { $in: publications.map(({ write }) => write.filter._id as ObjectId) },
        "bankCharter.lastBankingTurn": turn,
      },
      { projection: { _id: 1 } }
    )
    .toArray();
  const publishedIds = new Set(published.map(({ _id }) => String(_id)));
  for (const publication of publications)
    publication.apply(publishedIds.has(String(publication.write.filter._id)));
}

type PremiumRequest = {
  input: SettleInsurancePremiumInput;
  receipt: FrozenInsurancePremiumReceipt | null;
  fallback: () => Promise<SettleInsurancePremiumResult>;
};

export async function settleInsurancePremiumWave(
  db: Db,
  turn: number,
  requests: PremiumRequest[],
  funds: Map<CurrencyCode, DepositInsuranceFund>,
  canBatch: boolean
): Promise<SettleInsurancePremiumResult[]> {
  if (!requests.length) return [];
  const uniqueCurrencies = new Set(requests.map(({ input }) => input.currency));
  const insured = requests.flatMap((request, index) =>
    request.input.insuredDeposits > 0 ? [{ index, request }] : []
  );
  if (
    canBatch &&
    insured.length &&
    requests.every(
      ({ receipt, input }) => !receipt && (input.insuredDeposits <= 0 || funds.has(input.currency))
    )
  ) {
    const settled = await settlePremiumBatch(
      db,
      turn,
      funds,
      insured.map(({ request }) => request)
    );
    if (settled) {
      let i = 0;
      return Promise.all(
        requests.map(({ input, fallback }) =>
          input.insuredDeposits > 0 ? settled[i++]! : fallback()
        )
      );
    }
    if (uniqueCurrencies.size > 1) {
      const byCurrency = new Map<CurrencyCode, Array<{ index: number; request: PremiumRequest }>>();
      requests.forEach((request, index) => {
        const group = byCurrency.get(request.input.currency) ?? [];
        group.push({ index, request });
        byCurrency.set(request.input.currency, group);
      });
      const out = new Array<SettleInsurancePremiumResult>(requests.length);
      for (const group of byCurrency.values()) {
        const groupResults = await settleInsurancePremiumWave(
          db,
          turn,
          group.map(({ request }) => request),
          funds,
          canBatch
        );
        group.forEach(({ index }, i) => {
          out[index] = groupResults[i]!;
        });
      }
      return out;
    }
    const currency = requests[0]!.input.currency;
    const refreshed = await depositInsuranceFundsCollection(db).findOne({
      _id: currency,
    });
    if (refreshed) funds.set(currency, refreshed);
    else funds.delete(currency);
  }
  const results: SettleInsurancePremiumResult[] = [];
  for (const request of requests) results.push(await request.fallback());
  return results;
}

async function settlePremiumBatch(
  db: Db,
  turn: number,
  funds: Map<CurrencyCode, DepositInsuranceFund>,
  requests: PremiumRequest[]
): Promise<SettleInsurancePremiumResult[] | undefined> {
  const byCurrency = new Map<CurrencyCode, Array<{ index: number; request: PremiumRequest }>>();
  requests.forEach((request, index) => {
    const group = byCurrency.get(request.input.currency) ?? [];
    group.push({ index, request });
    byCurrency.set(request.input.currency, group);
  });
  const orderedPlans = new Array<{
    transition: BankingTransition;
    result: SettleInsurancePremiumResult;
  }>(requests.length);
  const fundOps: AnyBulkWriteOperation<DepositInsuranceFund>[] = [];
  const fundCommits: Array<{
    currency: CurrencyCode;
    fund: DepositInsuranceFund;
    closing: { balance: number; exposure: number; paid: number };
    paid: number;
    pricingEvidenceStartTurn: number;
    credit: number;
    groupRequests: PremiumRequest[];
  }> = [];
  const now = new Date();
  for (const [currency, group] of byCurrency) {
    const fund = funds.get(currency);
    if (!fund) return;
    const openingExposure = fund.insuredDepositExposureTurnsLifetime ?? 0;
    const openingPaid = fund.premiumsCollectedLifetime ?? 0;
    const closing = { balance: fund.balance, exposure: openingExposure, paid: openingPaid };
    const pricingEvidenceStartTurn = Math.min(fund.pricingEvidenceStartTurn ?? turn, turn);
    for (const [groupIndex, { index, request }] of group.entries()) {
      const { input } = request;
      const premiumBaseRate = computeEvidenceBasedPremiumAnnualRate({
        currentTurn: turn,
        firstMeasuredTurn:
          groupIndex === 0 ? (fund.pricingEvidenceStartTurn ?? turn) : pricingEvidenceStartTurn,
        insuredDepositTurns: closing.exposure,
        paidClaims: fund.measuredPaidClaimsSincePricingStart ?? 0,
        grossPayouts: fund.measuredGrossClaimsSincePricingStart ?? 0,
        recoveries: fund.measuredRecoveriesSincePricingStart ?? 0,
        fundBalance: closing.balance,
      });
      const premiumDue = computeInsurancePremium(
        input.insuredDeposits,
        input.reserveRatioActual,
        input.reserveRatioRequired,
        premiumBaseRate
      );
      const premiumPaid = Math.min(
        premiumDue,
        Number.isFinite(input.cashReserves) ? Math.max(0, input.cashReserves) : 0
      );
      const quote = {
        insuredDeposits: input.insuredDeposits,
        premiumPaid,
        premiumDue,
        shortfall: premiumDue - premiumPaid,
      };
      closing.balance += premiumPaid;
      closing.paid += premiumPaid;
      closing.exposure += input.insuredDeposits;
      const transition: BankingTransition = {
        key: insurancePremiumReceiptKey(input.bankId, input.charteredTurn, turn),
        kind: "insurance_premium",
        turn,
        currency,
        legs:
          premiumPaid > 0
            ? [
                {
                  kind: "debit",
                  amount: premiumPaid,
                  collection: "corporations",
                  filter: {
                    _id: input.bankId,
                    countryId: input.countryId === undefined ? { $exists: false } : input.countryId,
                    "bankCharter.status": "active",
                    "bankCharter.charteredTurn": input.charteredTurn,
                    "bankCharter.currency": currency,
                  },
                  path: "bankCharter.cashReserves",
                  note: "insurance premium leaves the original bank charter",
                },
                {
                  kind: "credit",
                  amount: premiumPaid,
                  collection: "depositInsuranceFunds",
                  filter: { _id: currency },
                  path: "balance",
                  note: "premium into the currency's insurance fund",
                },
              ]
            : [],
        projections: [],
        event: {
          kind: "account.withdrawn",
          command: "bank.insurance.premium",
          amount: premiumPaid,
          meta: {
            ...quote,
            reserveRatioActual: input.reserveRatioActual,
            reserveRatioRequired: input.reserveRatioRequired,
            premiumBaseRate,
            bankId: input.bankId.toString(),
            charteredTurn: input.charteredTurn,
            currency,
            countryIdWasPresent: input.countryId !== undefined,
            ...(input.countryId !== undefined ? { countryId: input.countryId } : {}),
          },
        },
      };
      orderedPlans[index] = {
        transition,
        result: { ...quote, cashDebited: premiumPaid, applied: true },
      };
    }
    const credit = closing.balance - fund.balance;
    const exposure = closing.exposure - openingExposure;
    const paid = closing.paid - openingPaid;
    if (
      fund.balance + credit !== closing.balance ||
      openingExposure + exposure !== closing.exposure ||
      openingPaid + paid !== closing.paid
    )
      return;
    const fundFilter = {
      _id: currency,
      balance: fund.balance,
      insuredDepositExposureTurnsLifetime: fund.insuredDepositExposureTurnsLifetime ?? {
        $exists: false,
      },
      premiumsCollectedLifetime: fund.premiumsCollectedLifetime ?? { $exists: false },
      pricingEvidenceStartTurn: fund.pricingEvidenceStartTurn ?? { $exists: false },
      measuredPaidClaimsSincePricingStart: fund.measuredPaidClaimsSincePricingStart ?? {
        $exists: false,
      },
      measuredGrossClaimsSincePricingStart: fund.measuredGrossClaimsSincePricingStart ?? {
        $exists: false,
      },
      measuredRecoveriesSincePricingStart: fund.measuredRecoveriesSincePricingStart ?? {
        $exists: false,
      },
    };
    fundOps.push({
      updateOne: {
        filter: {
          ...fundFilter,
          ...representedCashDelta("balance", credit),
          pendingMoneyMoveReceipt: { $exists: false },
          pendingSettlementProjection: { $exists: false },
        },
        update: {
          $inc: {
            insuredDepositExposureTurnsLifetime: exposure,
            ...(credit > 0
              ? { balance: credit, premiumsCollectedLifetime: paid, moneyMoveRevision: 1 }
              : {}),
          },
          $set: { pricingEvidenceStartTurn, updatedAt: now },
        },
      },
    });
    fundCommits.push({
      currency,
      fund,
      closing,
      paid,
      pricingEvidenceStartTurn,
      credit,
      groupRequests: group.map(({ request }) => request),
    });
  }
  const members = orderedPlans.map(({ transition }) => transition);
  const currenciesLabel = [...byCurrency.keys()].sort().join("+");
  const digest = createHash("sha256")
    .update(members.map(({ key }) => key).join(":"))
    .digest("hex");
  const key = turnMoveKey("insurance-premium-wave", `${currenciesLabel}:${digest}`, turn);
  try {
    await withSessionDb(db, async (tx) => {
      await requireFreshBankStageKeys(
        tx,
        members.map(({ key }) => key)
      );
      const vaults = orderedPlans.flatMap(({ transition, result }) => {
        const amount = result.premiumPaid;
        if (!(amount > 0)) return [];
        return [
          {
            updateOne: {
              filter: {
                ...transition.legs[0]!.filter,
                "bankCharter.cashReserves": { $gte: amount },
                ...representedCashDelta("bankCharter.cashReserves", -amount),
                pendingMoneyMoveReceipt: { $exists: false },
                pendingSettlementProjection: { $exists: false },
              },
              update: {
                $inc: { "bankCharter.cashReserves": -amount, moneyMoveRevision: 1 },
                $set: { updatedAt: now },
              },
            },
          },
        ];
      });
      if (vaults.length) {
        if (fundCommits.every(({ credit }) => !(credit > 0))) throw new BankStageBatchGuardMiss();
        const banks = await corporationsCollection(tx).bulkWrite(vaults);
        if (banks.matchedCount !== vaults.length) throw new BankStageBatchGuardMiss();
      }
      const updated = await depositInsuranceFundsCollection(tx).bulkWrite(fundOps);
      if (updated.matchedCount !== fundOps.length) throw new BankStageBatchGuardMiss();
      await insertBankStageAliases(tx, key, members);
    });
  } catch (error) {
    if (
      (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) &&
      !boundSession(db)
    )
      return;
    throw error;
  }
  for (const commit of fundCommits) {
    commit.fund.balance = commit.closing.balance;
    commit.fund.insuredDepositExposureTurnsLifetime = commit.closing.exposure;
    if (commit.paid > 0) commit.fund.premiumsCollectedLifetime = commit.closing.paid;
    commit.fund.pricingEvidenceStartTurn = commit.pricingEvidenceStartTurn;
    forgetSettlementTarget(db, "cash", "depositInsuranceFunds", commit.currency);
    forgetSettlementTarget(db, "projection", "depositInsuranceFunds", commit.currency);
    for (const { input } of commit.groupRequests)
      forgetSettlementTarget(db, "cash", "corporations", input.bankId);
  }
  return orderedPlans.map(({ result }) => result);
}
