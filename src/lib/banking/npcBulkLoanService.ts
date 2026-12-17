import type { BankingTransition } from "@/lib/banking/rules/boundary";
import { createHash } from "node:crypto";
import { isDuplicateKeyError } from "@/lib/api/errors";
import { representedCashDelta } from "@/lib/banking/rules/representedCashDelta";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { forgetSettlementTarget } from "@/lib/banking/settlementReadSnapshot";
import { ObjectId, type Db, type AnyBulkWriteOperation, type Document } from "mongodb";
import type { KeyedQueue } from "@/lib/turn/settlementLanes";

import type { BankLoan } from "@/lib/db/types/bank";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { CurrencyCode } from "@/lib/constants/currencies";

import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

import { fundedNpcFlowDelta } from "@/lib/banking/rules/loans";
import { npcBulkCashUnit, npcBulkPrincipalAndCash, truncateNpcBulkCash } from "./rules/npcBulkCash";

import { reviveObjectIds, settleTransition } from "@/lib/banking/settlementJournal";
import { oid, type TransitionLeg, type TransitionProjection } from "@/lib/banking/rules/boundary";

import { emitTx, type TxInput } from "@/lib/financialTxLog/emit";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";

import { getCashReserves } from "@/lib/banking/bankCash";

import { loanCharterEpochFilter } from "@/lib/banking/loanEpoch";
import { turnMoveKey } from "@/lib/banking/moneyMove";
import {
  DEFAULT_LENDING_PROFILE,
  bandOriginationTargets,
  getCreditBand,
  type CreditBandId,
  type LendingProfileId,
} from "@/lib/banking/rules/creditBands";

import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

export const BANK_CHARTER_ONLY = { projection: { bankCharter: 1 } };

export const BROAD_MONEY_ONLY = { projection: { externalBroadMoney: 1 } };

export /** Rolling term for the synthetic NPC bulk book (re-sized each bankingTurn). */
const NPC_BULK_TERM_TURNS = TURNS_PER_YEAR;

export type NpcBulkState = {
  primeRatePercent: number;
  /** Total lending capacity from deposits after the reserve requirement. */
  loanFundingCapacity: number;
  cashReserves: number;
  totalLoans: number;
  cbDocId: string;
  cb?: Pick<CentralBank, "externalBroadMoney">;
  bankName: string;
  /** Cash the bank must retain; origination may only spend above this. */
  requiredReserves: number;
  /** CEO's stance: which credit bands this bank will originate into. */
  lendingProfile?: LendingProfileId;
};

export type NpcBulkResult = {
  cashReserves: number;
  totalLoans: number;
  interestCollected: number;
  feesCollected: number;
  writtenOff: number;
  shortfall: number;
};

type NpcBulkReceipt = {
  _id: string;
  legs: TransitionLeg[];
  projections?: { projection: TransitionProjection }[];
  event?: { meta?: { originationFees?: number; interestPaid?: number; writtenOff?: number } };
};

const NPC_BULK_RECEIPT_PROJECTION = { legs: 1, projections: 1, "event.meta": 1 } as const;

const npcBulkReceiptKey = (bankId: ObjectId, charteredTurn: number, turn: number) =>
  turnMoveKey("npc-book-settlement", `${bankId.toHexString()}:${charteredTurn}`, turn);

export type NpcBulkInput = {
  receipt: NpcBulkReceipt | null;
  loans: readonly BankLoan[];
};

export async function loadNpcBulkInputs(
  db: Db,
  turn: number,
  banks: readonly { bankId: ObjectId; charteredTurn: number }[]
): Promise<Map<string, NpcBulkInput>> {
  if (!banks.length) return new Map();
  const [receipts, loans] = await Promise.all([
    bankMoneyMovesCollection<NpcBulkReceipt>(db)
      .find(
        {
          _id: {
            $in: banks.map(({ bankId, charteredTurn }) =>
              npcBulkReceiptKey(bankId, charteredTurn, turn)
            ),
          },
        },
        { projection: NPC_BULK_RECEIPT_PROJECTION }
      )
      .toArray(),
    bankLoansCollection(db)
      .find({
        bankCorporationId: { $in: banks.map(({ bankId }) => bankId) },
        borrowerType: "npcBulk",
        status: { $in: ["current", "arrears"] },
      })
      .toArray(),
  ]);
  const receiptsByKey = new Map(receipts.map((receipt) => [receipt._id, receipt]));
  const loansByBank = new Map<string, BankLoan[]>();
  for (const loan of loans) {
    const id = loan.bankCorporationId.toString();
    const book = loansByBank.get(id) ?? [];
    book.push(loan);
    loansByBank.set(id, book);
  }
  return new Map(
    banks.map(({ bankId, charteredTurn }) => [
      bankId.toHexString(),
      {
        receipt: receiptsByKey.get(npcBulkReceiptKey(bankId, charteredTurn, turn)) ?? null,
        loans: (loansByBank.get(bankId.toHexString()) ?? []).filter((loan) =>
          loan.charteredTurn === undefined
            ? loan.originatedTurn >= charteredTurn
            : loan.charteredTurn === charteredTurn
        ),
      },
    ])
  );
}

export /**
 * Service the household book, one tranche per credit band.
 *
 * Two rules govern what the CEO's lending profile may touch:
 *
 *  - It selects which bands are ORIGINATED into from here on. Bands outside
 *    the profile get a target of zero and wind down at the ordinary flow cap;
 *    they are not called in, repriced, or written off early.
 *  - A tranche already on the book keeps the rate it was originated at. Rate
 *    changes reach the book only through new origination.
 *
 * A pre-split book has no `creditBand`; it is serviced as its own tranche with
 * a target of zero at its stored rate, so it runs off gradually while banded
 * tranches build. Total size is unchanged; only composition shifts, at the
 * flow cap.
 */
async function serviceNpcBulkBook(
  db: Db,
  turn: number,
  bankCorporationId: ObjectId,
  charteredTurn: number,
  currency: CurrencyCode,
  lendingRatePercent: number,
  state: NpcBulkState,
  preloaded?: NpcBulkInput,
  txThresholds?: TxThresholds,
  interestEntries?: TxInput[]
): Promise<NpcBulkResult> {
  const settlementKey = npcBulkReceiptKey(bankCorporationId, charteredTurn, turn);
  const recorded = preloaded
    ? preloaded.receipt
    : await bankMoneyMovesCollection<NpcBulkReceipt>(db).findOne(
        { _id: settlementKey },
        { projection: NPC_BULK_RECEIPT_PROJECTION }
      );
  if (recorded) {
    // The original quote owns the cash AND the book. A retry can see a pool
    // already debited by that quote, so it must finish the recorded writes
    // instead of calculating a new repayment from the smaller balance.
    const settled = await settleTransition(db, {
      key: settlementKey,
      kind: "npc_book_settlement",
      turn,
      currency,
      legs: recorded.legs,
      projections: recorded.projections?.map((row) => row.projection) ?? [],
      event: { kind: "loan.paid", command: "bank.household.service" },
    });
    if (settled.status === "partial" || settled.status === "rejected" || settled.error) {
      throw new Error(settled.error ?? "Household loan book is awaiting settlement recovery");
    }
    const [bank, loans, pool] = await Promise.all([
      corporationsCollection(db).findOne({ _id: bankCorporationId }, BANK_CHARTER_ONLY),
      bankLoansCollection(db)
        .aggregate<{ total: number }>([
          {
            $match: {
              bankCorporationId,
              status: { $in: ["current", "arrears"] },
              ...loanCharterEpochFilter(charteredTurn),
            },
          },
          { $group: { _id: null, total: { $sum: "$outstanding" } } },
        ])
        .toArray(),
      centralBanksCollection(db).findOne({ _id: state.cbDocId }, BROAD_MONEY_ONLY),
    ]);
    if (state.cb && pool) state.cb.externalBroadMoney = pool.externalBroadMoney;
    // New journals freeze the original income split with their claim. Older
    // fee receipts can still recover the fee from the protected book memo.
    const recordedFee =
      recorded.projections?.reduce((sum, row) => {
        const increment =
          row.projection.collection === "corporations" ? row.projection.update?.$inc : null;
        const value =
          increment !== null &&
          typeof increment === "object" &&
          "bankCharter.loanOriginationFeesLifetime" in increment
            ? increment["bankCharter.loanOriginationFeesLifetime"]
            : 0;
        return sum + (typeof value === "number" && Number.isFinite(value) ? value : 0);
      }, 0) ?? 0;
    return {
      cashReserves: getCashReserves(bank?.bankCharter),
      totalLoans: loans[0]?.total ?? 0,
      interestCollected: recorded.event?.meta?.interestPaid ?? 0,
      feesCollected: recorded.event?.meta?.originationFees ?? recordedFee,
      writtenOff: recorded.event?.meta?.writtenOff ?? 0,
      shortfall: 0,
    };
  }
  const existing =
    preloaded?.loans ??
    (await bankLoansCollection(db)
      .find({
        bankCorporationId,
        borrowerType: "npcBulk",
        status: { $in: ["current", "arrears"] },
        ...loanCharterEpochFilter(charteredTurn),
      })
      .toArray());

  const plan = planNpcBulkBook(
    turn,
    bankCorporationId,
    charteredTurn,
    currency,
    lendingRatePercent,
    state,
    existing,
    new Date()
  );
  if (plan.transition) {
    const settled = await settleTransition(db, plan.transition);
    if (settled.status === "partial" || settled.status === "rejected" || settled.error) {
      throw new Error(settled.error ?? "Household loan book could not settle");
    }
    if (settled.status === "replayed" && preloaded) {
      return serviceNpcBulkBook(
        db,
        turn,
        bankCorporationId,
        charteredTurn,
        currency,
        lendingRatePercent,
        state,
        undefined,
        txThresholds,
        interestEntries
      );
    }
    if (state.cb) state.cb.externalBroadMoney = plan.openingPool + plan.netToPool;
  }

  if (plan.entry) {
    if (interestEntries) interestEntries.push(plan.entry);
    else await emitTx(db, plan.entry, txThresholds);
  }
  return plan.result;
}

function poolBalance(state: NpcBulkState): number {
  const opening = state.cb?.externalBroadMoney;
  return typeof opening === "number" && Number.isFinite(opening) ? Math.max(0, opening) : 0;
}

function planNpcBulkBook(
  turn: number,
  bankCorporationId: ObjectId,
  charteredTurn: number,
  currency: CurrencyCode,
  lendingRatePercent: number,
  state: NpcBulkState,
  existing: readonly BankLoan[],
  now: Date
): {
  result: NpcBulkResult;
  transition?: BankingTransition;
  openingPool: number;
  netToPool: number;
  entry?: TxInput;
} {
  const bankIdHex = bankCorporationId.toString();
  const settlementKey = npcBulkReceiptKey(bankCorporationId, charteredTurn, turn);
  let { cashReserves, totalLoans } = state;
  let creditedToPool = 0;
  let interestCollected = 0;
  let feesCollected = 0;
  let writtenOff = 0;
  let shortfall = 0;

  // Idempotency: the whole book is stamped together, so one processed tranche
  // means the pass already ran for this bank this turn.
  if (existing.some((loan) => loan.lastProcessedTurn === turn)) {
    return {
      result: { cashReserves, totalLoans, interestCollected, feesCollected, writtenOff, shortfall },
      openingPool: poolBalance(state),
      netToPool: 0,
    };
  }

  const currentTotal = existing.reduce((sum, loan) => sum + Math.max(0, loan.outstanding ?? 0), 0);
  const nonNpcLoans = Math.max(0, totalLoans - currentTotal);
  const npcFundingCapacity = Math.max(0, state.loanFundingCapacity - nonNpcLoans);

  const byBand = new Map<string, BankLoan>();
  const legacy: BankLoan[] = [];
  for (const loan of existing) {
    if (loan.creditBand) byBand.set(loan.creditBand, loan);
    else legacy.push(loan);
  }

  type TrancheWork = {
    loan: BankLoan | null;
    band: CreditBandId | undefined;
    target: number;
    ratePercent: number;
    defaultRatePercent: number;
  };

  const work: TrancheWork[] = [];

  // Targets come from the shared rules helper, so the console shows the same
  // numbers this loop steers toward. Demand for a band is its share of the
  // bank's funding capacity, taken at the rate that band is actually charged:
  // price still moves volume, it just moves it per band now instead of across
  // the whole book at once.
  const targets = bandOriginationTargets({
    primeRatePercent: state.primeRatePercent,
    fundingCapacity: npcFundingCapacity,
    lendingRatePercent,
    profile: state.lendingProfile,
  });
  for (const entry of targets) {
    const loan = byBand.get(entry.band) ?? null;
    if (!entry.open && !loan) continue;

    work.push({
      loan,
      band: entry.band,
      target: entry.target,
      // An existing tranche keeps its originated rate; only a fresh one prices
      // at today's rate.
      ratePercent: loan ? (loan.ratePercent ?? entry.ratePercent) : entry.ratePercent,
      defaultRatePercent: getCreditBand(entry.band).defaultRatePercent,
    });
  }

  for (const loan of legacy) {
    work.push({
      loan,
      band: undefined,
      target: 0,
      ratePercent: loan.ratePercent ?? lendingRatePercent,
      defaultRatePercent: getCreditBand(undefined).defaultRatePercent,
    });
  }

  const bookProjections: TransitionProjection[] = [];
  /** Interest the household pool owes this bank across every credit band. */
  let interestFromPool = 0;
  const openingPool = poolBalance(state);
  let poolAvailable = openingPool;
  const cashUnit = npcBulkCashUnit(cashReserves, openingPool);

  for (const tranche of work) {
    const current = Math.max(0, tranche.loan?.outstanding ?? 0);
    const desired = fundedNpcFlowDelta(current, tranche.target, {
      cashReserves,
      requiredReserves: state.requiredReserves,
      householdPool: poolAvailable,
    });
    // Principal changes only by what the payer can actually deliver. In
    // particular a winding-down household book cannot repay an empty pool.
    const {
      principal: adjust,
      fee,
      cash: fundedCash,
    } = npcBulkPrincipalAndCash(desired, currency, cashUnit);
    cashReserves -= fundedCash;
    creditedToPool += fundedCash;
    poolAvailable += fundedCash;
    feesCollected += fee;

    const nextOutstandingBeforeYield = Math.max(0, current + adjust);
    if (nextOutstandingBeforeYield <= 0 && current <= 0) continue;

    totalLoans = Math.max(0, totalLoans + adjust);

    // Interest is real cash the unmodeled NPC economy pays out of the central
    // bank's externalBroadMoney pool (the named counterparty). Defaults destroy
    // loan asset only - no cash moves for a writeoff.
    const interest = (nextOutstandingBeforeYield * (tranche.ratePercent / 100)) / TURNS_PER_YEAR;
    const defaults =
      (nextOutstandingBeforeYield * (tranche.defaultRatePercent / 100)) / TURNS_PER_YEAR;

    const interestAffordable = truncateNpcBulkCash(Math.min(interest, poolAvailable), cashUnit);
    if (interestAffordable > 0) {
      // Accumulated rather than written per tranche: one move for the whole
      // book, so the household pool and the vault cannot be left disagreeing
      // by however many credit bands happened to be processed before a crash.
      interestFromPool += interestAffordable;
      poolAvailable -= interestAffordable;
      cashReserves += interestAffordable;
      interestCollected += interestAffordable;
    }
    if (interest > interestAffordable) {
      shortfall += interest - interestAffordable;
    }
    writtenOff += defaults;

    const afterDefaults = Math.max(0, nextOutstandingBeforeYield - defaults);
    totalLoans = Math.max(0, totalLoans - defaults);

    if (tranche.loan) {
      bookProjections.push({
        collection: "bankLoans",
        filter: { _id: oid(tranche.loan._id.toString()) },
        update: {
          $set: {
            charteredTurn,
            outstanding: afterDefaults,
            principal: Math.max(tranche.loan.principal ?? 0, afterDefaults),
            ratePercent: tranche.ratePercent,
            status: afterDefaults <= 0 ? "repaid" : "current",
            lastProcessedTurn: turn,
          },
        },
        note: "household tranche follows the settled principal and interest",
      });
    } else if (afterDefaults > 0) {
      bookProjections.push({
        collection: "bankLoans",
        insert: {
          _id: oid(new ObjectId().toString()),
          bankCorporationId: oid(bankIdHex),
          charteredTurn,
          currency,
          borrowerType: "npcBulk",
          creditBand: tranche.band,
          principal: afterDefaults,
          outstanding: afterDefaults,
          ratePercent: tranche.ratePercent,
          originatedTurn: turn,
          termTurns: NPC_BULK_TERM_TURNS,
          status: "current",
          lastProcessedTurn: turn,
        },
        note: "new household tranche is backed by the settled loan proceeds",
      });
    }
  }

  let transition: BankingTransition | undefined;
  const netToPool = creditedToPool - interestFromPool;
  if (bookProjections.length > 0) {
    bookProjections.push({
      collection: "corporations",
      filter: { _id: oid(bankIdHex) },
      update: {
        $inc: {
          "bankCharter.totalLoans": totalLoans - state.totalLoans,
          ...(feesCollected > 0
            ? { "bankCharter.loanOriginationFeesLifetime": feesCollected }
            : {}),
        },
      },
      note: "the cached loan total follows the household book",
    });
    // Principal and interest share one net cash transfer and one recorded
    // book. The journal keeps the original quote through every retry, including
    // a crash between the money movement and the first tranche write.
    const amount = Math.abs(netToPool);
    transition = {
      key: settlementKey,
      kind: "npc_book_settlement",
      turn,
      currency,
      legs:
        amount > 0
          ? [
              {
                kind: netToPool > 0 ? "debit" : "credit",
                amount,
                collection: "corporations",
                filter: { _id: oid(bankIdHex) },
                path: "bankCharter.cashReserves",
                note: "the lending bank's vault",
              },
              {
                kind: netToPool > 0 ? "credit" : "debit",
                amount,
                collection: "centralBanks",
                filter: { _id: state.cbDocId },
                path: "externalBroadMoney",
                note: "the household money pool",
              },
            ]
          : [],
      projections: bookProjections,
      event: {
        kind: "loan.paid",
        command: "bank.household.service",
        amount: interestFromPool,
        meta: {
          tranches: work.length,
          interestPaid: interestFromPool,
          originationFees: feesCollected,
          writtenOff,
        },
      },
    };
    cashReserves = state.cashReserves - netToPool;
  }
  // The book's interest belongs to ring-fenced reserves, not parent-company cash.
  const entry: TxInput | undefined =
    interestCollected > 0
      ? {
          type: "bank_npc_loan_interest",
          turn,
          createdAt: now,
          subjectType: "corporation",
          subjectId: bankCorporationId,
          subjectName: state.bankName,
          amount: interestCollected,
          currencyCode: currency,
          counterpartyType: "system",
          counterpartyName: "NPC households",
          meta: {
            borrowerType: "npcBulk",
            bankVaultMovement: true,
            tranches: work.length,
            lendingProfile: state.lendingProfile ?? DEFAULT_LENDING_PROFILE,
          },
        }
      : undefined;
  return {
    result: { cashReserves, totalLoans, interestCollected, feesCollected, writtenOff, shortfall },
    transition,
    openingPool,
    netToPool,
    entry,
  };
}

export type NpcBulkBookRequest = {
  bankId: ObjectId;
  charteredTurn: number;
  currency: CurrencyCode;
  lendingRatePercent: number;
  state: NpcBulkState;
  preloaded?: NpcBulkInput;
  thresholds?: TxThresholds;
  interestEntries?: TxInput[];
};

class HouseholdVaultGuardMiss extends Error {}

/** After a vault guard rolls back, identify contiguous groups that can still
 * settle together. These hints never replace the transaction's exact guards. */
async function matchingVaults(db: Db, requests: NpcBulkBookRequest[]) {
  const banks = await corporationsCollection(db)
    .find(
      { _id: { $in: requests.map(({ bankId }) => bankId) } },
      { projection: { "bankCharter.cashReserves": 1, "bankCharter.totalLoans": 1 } }
    )
    .toArray();
  const byId = new Map(banks.map((bank) => [bank._id.toHexString(), bank.bankCharter]));
  return requests.map(({ bankId, state }) => {
    const vault = byId.get(bankId.toHexString());
    return vault?.cashReserves === state.cashReserves && vault.totalLoans === state.totalLoans;
  });
}

export async function settleNpcBulkBookWave(
  db: Db,
  turn: number,
  requests: NpcBulkBookRequest[],
  canBatch: boolean
): Promise<NpcBulkResult[]> {
  if (!requests.length) return [];
  let retryGroups: boolean[] | undefined;
  const uniqueCurrencies = new Set(requests.map(({ currency }) => currency));
  if (canBatch && requests.every((request) => request.state.cb && request.preloaded)) {
    const results = await settleNpcBulkBookBatch(db, turn, requests);
    if (Array.isArray(results)) return results;
    if (uniqueCurrencies.size > 1) {
      const byCurrency = new Map<
        CurrencyCode,
        Array<{ index: number; request: NpcBulkBookRequest }>
      >();
      requests.forEach((request, index) => {
        const group = byCurrency.get(request.currency) ?? [];
        group.push({ index, request });
        byCurrency.set(request.currency, group);
      });
      const out = new Array<NpcBulkResult>(requests.length);
      for (const group of byCurrency.values()) {
        const groupResults = await settleNpcBulkBookWave(
          db,
          turn,
          group.map(({ request }) => request),
          canBatch
        );
        group.forEach(({ index }, i) => {
          out[index] = groupResults[i]!;
        });
      }
      return out;
    }
    const first = requests[0]!;
    // Split only one shared pool with distinct banks. A failed retry goes
    // directly to the usual serial path, with no recursive subdivision.
    const isolateVaults =
      results === "vaultChanged" &&
      requests.length >= 3 &&
      requests.every(
        ({ state }) => state.cb === first.state.cb && state.cbDocId === first.state.cbDocId
      ) &&
      new Set(requests.map(({ bankId }) => bankId.toHexString())).size === requests.length;
    const [pool, inputs, matches] = await Promise.all([
      centralBanksCollection(db).findOne({ _id: first.state.cbDocId }, BROAD_MONEY_ONLY),
      loadNpcBulkInputs(db, turn, requests),
      isolateVaults ? matchingVaults(db, requests) : undefined,
    ]);
    if (pool) first.state.cb!.externalBroadMoney = pool.externalBroadMoney;
    requests = requests.map((request) => ({
      ...request,
      preloaded: inputs.get(request.bankId.toHexString()) ?? request.preloaded,
    }));
    if (pool && matches?.includes(false)) retryGroups = matches;
  }
  const results: NpcBulkResult[] = [];
  for (let i = 0; i < requests.length; i++) {
    // Every group sees the balance left by the preceding group or single bank.
    if (retryGroups?.[i]) {
      let end = i + 1;
      while (retryGroups[end]) end++;
      if (end > i + 1) {
        const batch = await settleNpcBulkBookBatch(db, turn, requests.slice(i, end));
        if (Array.isArray(batch)) {
          results.push(...batch);
          i = end - 1;
          continue;
        }
        retryGroups = undefined;
      }
    }
    const request = requests[i]!;
    results.push(
      await serviceNpcBulkBook(
        db,
        turn,
        request.bankId,
        request.charteredTurn,
        request.currency,
        request.lendingRatePercent,
        request.state,
        request.preloaded,
        request.thresholds,
        request.interestEntries
      )
    );
  }
  return results;
}

async function settleNpcBulkBookBatch(
  db: Db,
  turn: number,
  requests: NpcBulkBookRequest[]
): Promise<NpcBulkResult[] | "vaultChanged" | undefined> {
  if (
    requests.some(
      ({ preloaded }) =>
        preloaded?.receipt || preloaded?.loans.some((loan) => loan.lastProcessedTurn === turn)
    )
  )
    return;
  const byCb = new Map<
    string,
    {
      currency: CurrencyCode;
      state: NpcBulkState;
      items: Array<{ index: number; request: NpcBulkBookRequest }>;
    }
  >();
  for (const [index, request] of requests.entries()) {
    const existing = byCb.get(request.state.cbDocId);
    if (existing) {
      if (existing.currency !== request.currency) return;
      existing.items.push({ index, request });
    } else {
      byCb.set(request.state.cbDocId, {
        currency: request.currency,
        state: request.state,
        items: [{ index, request }],
      });
    }
  }
  const now = new Date();
  const orderedPlans = new Array<
    ReturnType<typeof planNpcBulkBook> & { request: NpcBulkBookRequest }
  >(requests.length);
  const poolOps: AnyBulkWriteOperation<CentralBank>[] = [];
  const projectedByCb: Array<{ state: NpcBulkState; projected: number }> = [];
  for (const { currency, state, items } of byCb.values()) {
    const openingPool = poolBalance(state);
    if (state.cb?.externalBroadMoney !== openingPool) return;
    let projected = openingPool;
    let hasMembers = false;
    for (const { index, request } of items) {
      const plan = planNpcBulkBook(
        turn,
        request.bankId,
        request.charteredTurn,
        currency,
        request.lendingRatePercent,
        { ...request.state, cb: { externalBroadMoney: projected } },
        request.preloaded!.loans,
        now
      );
      if (
        plan.openingPool + plan.netToPool < 0 ||
        !Number.isFinite(plan.result.cashReserves) ||
        plan.result.cashReserves < 0
      )
        return;
      if (plan.transition) hasMembers = true;
      projected += plan.netToPool;
      orderedPlans[index] = { ...plan, request };
    }
    const net = projected - openingPool;
    if (openingPool + net !== projected) return;
    if (hasMembers) {
      poolOps.push({
        updateOne: {
          filter: {
            _id: state.cbDocId,
            externalBroadMoney: openingPool,
            pendingMoneyMoveReceipt: { $exists: false },
          },
          update: {
            $inc: { externalBroadMoney: net, ...(net !== 0 ? { moneyMoveRevision: 1 } : {}) },
            $set: { updatedAt: now },
          },
        },
      });
      projectedByCb.push({ state, projected });
    }
  }
  const members = orderedPlans.flatMap(({ transition }) => (transition ? [transition] : []));
  if (!members.length) return orderedPlans.map(({ result }) => result);
  const loans: AnyBulkWriteOperation<Document>[] = [];
  let loanUpdates = 0;
  const vaults = orderedPlans.flatMap(({ transition, request, netToPool, result }) => {
    if (!transition) return [];
    const originals = new Map(
      request.preloaded!.loans.map((loan) => [loan._id.toHexString(), loan])
    );
    for (const projection of transition.projections) {
      if (projection.collection !== "bankLoans") continue;
      if ("insert" in projection && projection.insert) {
        loans.push({
          insertOne: { document: reviveObjectIds(projection.insert) },
        });
        continue;
      }
      if (!projection.filter || !projection.update)
        throw new Error("Household loan update is missing");
      const filter = reviveObjectIds(projection.filter) as { _id: ObjectId };
      const prior = originals.get(filter._id.toHexString())!;
      loans.push({
        updateOne: {
          filter: {
            ...filter,
            status: prior.status,
            outstanding: prior.outstanding ?? null,
            principal: prior.principal ?? null,
            ratePercent: prior.ratePercent ?? null,
            lastProcessedTurn: prior.lastProcessedTurn ?? null,
            charteredTurn: prior.charteredTurn ?? null,
          },
          update: projection.update,
        },
      });
      loanUpdates++;
    }

    return [
      {
        updateOne: {
          filter: {
            _id: request.bankId,
            "bankCharter.status": "active",
            "bankCharter.charteredTurn": request.charteredTurn,
            "bankCharter.currency": request.currency,
            "bankCharter.cashReserves": request.state.cashReserves,
            "bankCharter.totalLoans": request.state.totalLoans,
            pendingMoneyMoveReceipt: { $exists: false },
            pendingSettlementProjection: { $exists: false },
            ...representedCashDelta("bankCharter.cashReserves", -netToPool),
          },
          update: {
            $inc: {
              "bankCharter.totalLoans": result.totalLoans - request.state.totalLoans,
              "bankCharter.cashReserves": -netToPool,
              ...(result.feesCollected > 0
                ? { "bankCharter.loanOriginationFeesLifetime": result.feesCollected }
                : {}),
              ...(netToPool !== 0 ? { moneyMoveRevision: 1 } : {}),
            },
            $set: { updatedAt: now },
          },
        },
      },
    ];
  });
  const currenciesLabel = [...new Set([...byCb.values()].map((entry) => entry.currency))]
    .sort()
    .join("+");
  const digest = createHash("sha256")
    .update(members.map(({ key }) => key).join(":"))
    .digest("hex");
  try {
    await withSessionDb(db, async (tx) => {
      await requireFreshBankStageKeys(
        tx,
        requests.map(({ bankId, charteredTurn }) => npcBulkReceiptKey(bankId, charteredTurn, turn))
      );
      await settleBankStageBatch(
        tx,
        {
          key: turnMoveKey("npc-book-wave", `${currenciesLabel}:${digest}`, turn),
          write: async () => {
            const pools = await centralBanksCollection(tx).bulkWrite(poolOps);
            if (pools.matchedCount !== poolOps.length) throw new BankStageBatchGuardMiss();
            const banks = await corporationsCollection(tx).bulkWrite(vaults);
            if (banks.matchedCount !== vaults.length) throw new HouseholdVaultGuardMiss();
            if (loans.length) {
              const book = await bankLoansCollection<Document>(tx).bulkWrite(loans);
              if (book.matchedCount !== loanUpdates) throw new BankStageBatchGuardMiss();
            }
          },
        },
        members
      );
    });
  } catch (error) {
    if (error instanceof HouseholdVaultGuardMiss && !boundSession(db)) return "vaultChanged";
    if (
      (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) &&
      !boundSession(db)
    )
      return;
    throw error;
  }
  for (const { state, projected } of projectedByCb) {
    if (state.cb) state.cb.externalBroadMoney = projected;
    forgetSettlementTarget(db, "cash", "centralBanks", state.cbDocId);
  }
  for (const { request, entry, transition } of orderedPlans) {
    if (transition) {
      forgetSettlementTarget(db, "cash", "corporations", request.bankId);
      forgetSettlementTarget(db, "projection", "corporations", request.bankId);
    }
    if (entry && request.interestEntries) request.interestEntries.push(entry);
    else if (entry) await emitTx(db, entry, request.thresholds);
  }
  return orderedPlans.map(({ result }) => result);
}

export type DepositFlowRequest = {
  bankId: ObjectId;
  cbDocId: string;
  currency: CurrencyCode;
  flowKeys: string[];
  openingPool: () => number;
  plan: (pool: number) => { delta: number; transition: BankingTransition } | null;
  apply: (delta: number) => void;
  setOpeningPool?: (pool: number) => void;
  fallback: () => Promise<void>;
};

export class BankStageBatchGuardMiss extends Error {}

type BatchItem<Input, Output> = {
  input: Input;
  resolve: (value: Output) => void;
  reject: (error: unknown) => void;
};

export function createBankStageBatcher<Input, Output>(
  locks: KeyedQueue,
  settle: (inputs: Input[]) => Promise<Output[]>
) {
  const batches = new Map<string, BatchItem<Input, Output>[]>();
  return {
    seal: (key: string) => batches.delete(key),
    add(key: string, input: Input): Promise<Output> {
      const { promise, resolve, reject } = Promise.withResolvers<Output>();
      const existing = batches.get(key);
      if (existing) existing.push({ input, resolve, reject });
      else {
        const batch = [{ input, resolve, reject }];
        batches.set(key, batch);
        void locks
          .run([key], async () => {
            await new Promise<void>((ready) => setImmediate(ready));
            if (batches.get(key) === batch) batches.delete(key);
            const outputs = await settle(batch.map((row) => row.input));
            batch.forEach((row, i) => row.resolve(outputs[i]!));
          })
          .catch((error: unknown) => {
            for (const row of batch) row.reject(error);
          });
      }
      return promise;
    },
  };
}

export function createDepositFlowBatcher(db: Db, turn: number, locks: KeyedQueue) {
  return createBankStageBatcher(locks, async (requests: DepositFlowRequest[]): Promise<void[]> => {
    if (requests.length > 1 && (await settleDepositFlowBatch(db, turn, requests)))
      return requests.map(() => undefined);
    for (const request of requests) await request.fallback();
    return requests.map(() => undefined);
  });
}

export async function settleDepositFlowWave(
  db: Db,
  turn: number,
  requests: DepositFlowRequest[],
  canBatch: boolean
) {
  if (!requests.length) return;
  const uniqueCurrencies = new Set(requests.map(({ currency }) => currency));
  if (canBatch && requests.every((request) => request.setOpeningPool)) {
    if (await settleDepositFlowBatch(db, turn, requests)) return;
    if (uniqueCurrencies.size > 1) {
      const byCurrency = new Map<CurrencyCode, DepositFlowRequest[]>();
      for (const request of requests) {
        const group = byCurrency.get(request.currency) ?? [];
        group.push(request);
        byCurrency.set(request.currency, group);
      }
      for (const group of byCurrency.values()) {
        await settleDepositFlowWave(db, turn, group, canBatch);
      }
      return;
    }
    const first = requests[0]!;
    const pool = await centralBanksCollection(db).findOne({ _id: first.cbDocId }, BROAD_MONEY_ONLY);
    if (pool?.externalBroadMoney !== undefined) first.setOpeningPool!(pool.externalBroadMoney);
  }
  for (const request of requests) await request.fallback();
}

async function settleDepositFlowBatch(db: Db, turn: number, requests: DepositFlowRequest[]) {
  const byCb = new Map<string, { currency: CurrencyCode; items: DepositFlowRequest[] }>();
  for (const request of requests) {
    const existing = byCb.get(request.cbDocId);
    if (existing) {
      if (existing.currency !== request.currency) return false;
      existing.items.push(request);
    } else {
      byCb.set(request.cbDocId, { currency: request.currency, items: [request] });
    }
  }
  const now = new Date();
  const allPlans: Array<{
    delta: number;
    transition: BankingTransition;
    request: DepositFlowRequest;
  }> = [];
  const poolOps: AnyBulkWriteOperation<CentralBank>[] = [];
  const batchMoves: Array<{
    _id: string;
    kind: string;
    status: string;
    turn: number;
    currency: CurrencyCode;
    event: { kind: string; command: string };
    createdAt: Date;
    completedAt: Date;
    projectionsCompletedAt: Date;
  }> = [];
  const aliasGroups: Array<{ key: string; transitions: BankingTransition[] }> = [];
  const cbIdsToForget: string[] = [];
  for (const [cbDocId, { currency, items }] of byCb) {
    const opening = items[0]!.openingPool();
    let projected = opening;
    const plans = items.flatMap((request) => {
      const plan = request.plan(projected);
      if (!plan) return [];
      projected -= plan.delta;
      return [{ ...plan, request, affordable: projected >= 0 }];
    });
    const net = opening - projected;
    if (!plans.length) continue;
    // Preserve the closing cash produced by the sequential quotes.
    if (plans.some((p) => !p.affordable) || opening - net !== projected) return false;
    const digest = createHash("sha256")
      .update(plans.map(({ transition }) => transition.key).join(":"))
      .digest("hex");
    const key = turnMoveKey("npc-deposit-wave", `${currency}:${digest}`, turn);
    const transitions = plans.map(({ transition }) => transition);
    poolOps.push({
      updateOne: {
        filter: {
          _id: cbDocId,
          externalBroadMoney: opening,
          ...representedCashDelta("externalBroadMoney", -net),
          pendingMoneyMoveReceipt: { $exists: false },
        },
        update: {
          $inc: { externalBroadMoney: -net, ...(net ? { moneyMoveRevision: 1 } : {}) },
          $set: { updatedAt: now },
        },
      },
    });
    batchMoves.push({
      _id: key,
      kind: "npc_deposit_flow_batch",
      status: "applied",
      turn,
      currency,
      event: { kind: "account.deposited", command: "bank.household.flow.batch" },
      createdAt: now,
      completedAt: now,
      projectionsCompletedAt: now,
    });
    aliasGroups.push({ key, transitions });
    cbIdsToForget.push(cbDocId);
    allPlans.push(
      ...plans.map(({ delta, transition, request }) => ({ delta, transition, request }))
    );
  }
  if (!allPlans.length) return true;
  const vaults = allPlans.map(({ transition, delta, request }) => ({
    updateOne: {
      filter: {
        ...transition.legs[1]!.filter,
        _id: request.bankId,
        ...(delta < 0 ? { "bankCharter.cashReserves": { $gte: -delta } } : {}),
        ...representedCashDelta("bankCharter.cashReserves", delta),
        pendingMoneyMoveReceipt: { $exists: false },
        pendingSettlementProjection: { $exists: false },
      },
      update: {
        $inc: {
          "bankCharter.cashReserves": delta,
          "bankCharter.npcDeposits": delta,
          moneyMoveRevision: 1,
        },
        $set: { updatedAt: now },
      },
    },
  }));
  try {
    await withSessionDb(db, async (tx) => {
      await requireFreshBankStageKeys(
        tx,
        requests.flatMap(({ flowKeys }) => flowKeys)
      );
      const pools = await centralBanksCollection(tx).bulkWrite(poolOps);
      if (pools.matchedCount !== poolOps.length) throw new BankStageBatchGuardMiss();
      const banks = await corporationsCollection(tx).bulkWrite(vaults);
      if (banks.matchedCount !== vaults.length) throw new BankStageBatchGuardMiss();
      await bankMoneyMovesCollection<(typeof batchMoves)[number]>(tx).insertMany(batchMoves);
      const aliasDocs: BankStageAlias[] = [];
      const createdAt = new Date();
      for (const { key, transitions } of aliasGroups) {
        for (const member of transitions) {
          aliasDocs.push({
            _id: member.key,
            kind: member.kind,
            status: "applied",
            batchKey: key,
            turn: member.turn,
            currency: member.currency,
            event: member.event,
            legs: reviveObjectIds(member.legs).map((leg) => ({ ...leg, applied: true })),
            projections: member.projections.map((projection) => ({
              collection: projection.collection,
              note: projection.note,
              projection,
              applied: true,
              appliedAt: createdAt,
            })),
            createdAt,
            completedAt: createdAt,
            projectionsCompletedAt: createdAt,
          });
        }
      }
      if (aliasDocs.length)
        await bankMoneyMovesCollection<BankStageAlias>(tx).insertMany(aliasDocs);
    });
  } catch (error) {
    // A guard miss throws from the transaction body, so no wave leg can survive.
    if (
      (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) &&
      !boundSession(db)
    )
      return false;
    throw error;
  }
  for (const cbDocId of cbIdsToForget) forgetSettlementTarget(db, "cash", "centralBanks", cbDocId);
  for (const { delta, request } of allPlans) {
    forgetSettlementTarget(db, "cash", "corporations", request.bankId);
    forgetSettlementTarget(db, "projection", "corporations", request.bankId);
    request.apply(delta);
  }
  return true;
}

export async function requireFreshBankStageKeys(db: Db, keys: string[]) {
  const existing = await bankMoneyMovesCollection<{ _id: string }>(db).findOne(
    { _id: { $in: keys } },
    { projection: { _id: 1 } }
  );
  if (existing) throw new BankStageBatchGuardMiss();
}

type BankStageAlias = {
  _id: string;
  kind: string;
  status: "applied";
  batchKey: string;
  turn: number;
  currency: string;
  event: BankingTransition["event"];
  legs: (BankingTransition["legs"][number] & { applied: true })[];
  projections: {
    collection: string;
    note: string;
    projection: BankingTransition["projections"][number];
    applied: true;
    appliedAt: Date;
  }[];
  createdAt: Date;
  completedAt: Date;
  projectionsCompletedAt: Date;
};

export async function settleBankStageBatch(
  tx: Db,
  wave: BankingTransition | { key: string; write: () => Promise<void> },
  members: BankingTransition[]
) {
  if ("write" in wave) await wave.write();
  else {
    const receipt = await settleTransition(tx, wave);
    if (
      receipt.status !== "applied" ||
      receipt.appliedLegs.length !== wave.legs.length ||
      receipt.appliedProjections.length !== wave.projections.length
    )
      throw new BankStageBatchGuardMiss();
  }
  await insertBankStageAliases(tx, wave.key, members);
}

export async function insertBankStageAliases(
  tx: Db,
  batchKey: string,
  members: BankingTransition[]
) {
  if (!members.length) return;
  // Per-bank keys keep their original quote and can only appear with the committed wave.
  const createdAt = new Date();
  await bankMoneyMovesCollection<BankStageAlias>(tx).insertMany(
    members.map((member) => ({
      _id: member.key,
      kind: member.kind,
      status: "applied",
      batchKey,
      turn: member.turn,
      currency: member.currency,
      event: member.event,
      legs: reviveObjectIds(member.legs).map((leg) => ({ ...leg, applied: true })),
      projections: member.projections.map((projection) => ({
        collection: projection.collection,
        note: projection.note,
        projection,
        applied: true,
        appliedAt: createdAt,
      })),
      createdAt,
      completedAt: createdAt,
      projectionsCompletedAt: createdAt,
    }))
  );
}

export async function loadBatchedDepositFlows(db: Db, turn: number) {
  const rows = await bankMoneyMovesCollection<BankStageAlias>(db)
    .find(
      { turn, kind: "npc_deposit_flow", status: "applied", batchKey: { $exists: true } },
      {
        projection: { _id: 1 },
      }
    )
    .toArray();
  return new Set(rows.map(({ _id }) => _id));
}
