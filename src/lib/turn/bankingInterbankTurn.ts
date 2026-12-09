import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import type { Corporation } from "@/lib/db/types";
import {
  cashDeltaIsRepresented,
  representedCashDelta,
} from "@/lib/banking/rules/representedCashDelta";
import { forgetSettlementTarget } from "@/lib/banking/settlementReadSnapshot";
import { isDuplicateKeyError } from "@/lib/api/errors";
import {
  BankStageBatchGuardMiss,
  insertBankStageAliases,
  requireFreshBankStageKeys,
} from "@/lib/banking/npcBulkLoanService";
/**
 * Interbank and central-bank facility interest for the banking turn. Split
 * out of bankingTurn.ts, which runs it every turn from processBankingTurn.
 */
import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { getBankId } from "@/lib/centralBank/helpers";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { turnMoveKey } from "@/lib/banking/moneyMove";
import {
  facilityInterestTransition,
  facilityInterestAmounts,
} from "@/lib/banking/rules/facilityInterest";
import { serviceOneInterbankLoan } from "@/lib/banking/serviceInterbankLoan";
import {
  settleTransition,
  recoverProjections,
  unfinishedSettlementFilter,
} from "@/lib/banking/settlementJournal";
import type {
  BankingTransition,
  TransitionLeg,
  TransitionProjection,
} from "@/lib/banking/rules/boundary";
import { cbMarginRatePercent } from "@/lib/banking/interbank";
import { interestBearingCbMarginDebt } from "@/lib/banking/rules/facilityInterest";
import { discountWindowRatePercent } from "@/lib/banking/rules/discountWindow";
import { getCashReserves } from "@/lib/banking/bankCash";
import type { BankingTurnSummary } from "./bankingTurn";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { interbankLoansCollection } from "@/lib/db/repositories/interbankLoans";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { KeyedQueue, runInLanes } from "./settlementLanes";

/**
 * Service interbank interest from borrower to lender, and central-bank
 * facility interest from bank vaults to central-bank reserves.
 * Runs even when no deposit-taking banks need a pass this turn.
 */
export async function serviceInterbankAndCbMargin(
  db: Db,
  turn: number,
  summary: BankingTurnSummary,
  propTrading: boolean,
  centralBanks: ReadonlyMap<string, { primeRate?: number; discountWindowSpreadPp?: number | null }>
): Promise<void> {
  if (propTrading) {
    // A loan may already carry this turn's stamp while its journal still owns
    // unfinished income projections. Never replay live cash legs here.
    const pending = await bankMoneyMovesCollection<{ _id: string; legs: { applied: boolean }[] }>(
      db
    )
      .find(
        { ...unfinishedSettlementFilter(), kind: "interbank_interest", turn },
        { projection: { _id: 1, legs: 1 } }
      )
      .toArray();
    for (const receipt of pending) {
      if (!receipt.legs.every((leg) => leg.applied)) continue;
      const recovered = await recoverProjections(db, receipt._id);
      if (recovered.status === "partial" || recovered.status === "rejected" || recovered.error)
        throw new Error(recovered.error ?? "Interbank income recovery unfinished");
    }
  }
  const loans = propTrading
    ? await interbankLoansCollection(db)
        .find({
          status: "current",
          lastProcessedTurn: { $ne: turn },
        })
        .toArray()
    : [];

  const loanLocks = new KeyedQueue();
  await runInLanes(loans, 8, (loan) =>
    loanLocks.run(
      [loan.borrowerCorporationId, loan.lenderCorporationId].map((id) => `corporations:${id}`),
      async () => {
        const result = await serviceOneInterbankLoan(db, turn, loan);
        summary.interbankInterestPaid += result.interestPaid;
        summary.interbankDefaultsWrittenOff += result.writtenOff;
      }
    )
  );

  const marginBanks = await (
    await getCorporationsCollection(db)
  )
    .find({
      "bankCharter.status": "active",
      // Either central-bank facility puts a bank in this pass. Selecting on the
      // margin line alone would leave a bank that drew ONLY on the discount
      // window (B8) unserviced forever, borrowing interest-free.
      $and: [
        {
          $or: [
            ...(propTrading ? [{ "bankCharter.cbMarginDebt": { $gt: 0 } }] : []),
            { "bankCharter.discountWindowDebt": { $gt: 0 } },
          ],
        },
        {
          $or: [
            { "bankCharter.lastCbMarginTurn": { $ne: turn } },
            { "bankCharter.lastCbMarginTurn": { $exists: false } },
            { "bankCharter.lastDiscountWindowTurn": { $ne: turn } },
            { "bankCharter.lastDiscountWindowTurn": { $exists: false } },
          ],
        },
      ],
    })
    .project<Pick<Corporation, "_id" | "bankCharter">>({ _id: 1, bankCharter: 1 })
    .toArray();

  const receiptKeys = marginBanks.flatMap((corp) => [
    turnMoveKey("cb-margin-interest", corp._id.toString(), turn),
    turnMoveKey("discount-window-interest", corp._id.toString(), turn),
  ]);
  type Receipt = {
    _id: string;
    kind: string;
    turn: number;
    currency: string;
    legs: TransitionLeg[];
    projections?: { projection: TransitionProjection }[];
  };
  const receipts =
    receiptKeys.length > 0
      ? await bankMoneyMovesCollection<Receipt>(db)
          .find(
            { _id: { $in: receiptKeys } },
            { projection: { kind: 1, turn: 1, currency: 1, legs: 1, projections: 1 } }
          )
          .toArray()
      : [];
  const receiptByKey = new Map(receipts.map((receipt) => [receipt._id, receipt]));

  const cbKey = (corp: (typeof marginBanks)[number]) =>
    corp.bankCharter
      ? getBankId(getCountryIdForCurrency(corp.bankCharter.currency as CurrencyCode))
      : `bank:${corp._id}`;
  const transitionFor = (
    corp: Pick<Corporation, "_id" | "bankCharter">,
    facility: "cbMargin" | "discountWindow",
    availableCash: number
  ): BankingTransition | undefined => {
    const charter = corp.bankCharter;
    if (!charter || charter.status !== "active") return;
    const currency = charter.currency as CurrencyCode;
    const cbDocId = getBankId(getCountryIdForCurrency(currency));
    const storedPrime = centralBanks.get(cbDocId)?.primeRate;
    const prime = typeof storedPrime === "number" && Number.isFinite(storedPrime) ? storedPrime : 0;
    const enabled = facility === "discountWindow" || propTrading;
    // Injected liquidity is owed but interest-free (#1694).
    const debt =
      facility === "cbMargin"
        ? interestBearingCbMarginDebt(charter)
        : Math.max(0, charter.discountWindowDebt ?? 0);
    const stamp =
      facility === "cbMargin" ? charter.lastCbMarginTurn : charter.lastDiscountWindowTurn;
    if (!enabled || debt <= 0 || stamp === turn) return;
    const key = turnMoveKey(
      facility === "cbMargin" ? "cb-margin-interest" : "discount-window-interest",
      corp._id.toString(),
      turn
    );
    const prior = receiptByKey.get(key);
    // Old interrupted primitive-only receipts do not prove their original
    // charge. Leave them for explicit recovery instead of inventing arrears.
    if (prior && !prior.projections)
      throw new Error("Legacy facility receipt requires explicit recovery");
    return prior
      ? {
          key,
          kind: prior.kind,
          turn: prior.turn,
          currency: prior.currency,
          legs: prior.legs,
          projections: prior.projections!.map((row) => row.projection),
          event: { kind: "loan.paid", command: "bank.turn.facilityInterest" },
        }
      : facilityInterestTransition({
          key,
          bankId: corp._id.toString(),
          centralBankId: cbDocId,
          currency,
          turn,
          facility,
          debt,
          ratePercent:
            facility === "cbMargin"
              ? cbMarginRatePercent(prime)
              : discountWindowRatePercent(prime, centralBanks.get(cbDocId)?.discountWindowSpreadPp),
          availableCash,
        });
  };
  const publish = (
    corp: Pick<Corporation, "_id">,
    transition: BankingTransition,
    applied: boolean
  ) => {
    const amounts = facilityInterestAmounts(transition);
    if (applied)
      emitBankingAuditEvent(
        {
          ...transition.event,
          turn,
          currency: transition.currency,
          bankId: corp._id.toString(),
          settlementId: transition.key,
          outcome: "ok",
          amount: amounts.paid,
        },
        db
      );
    if (transition.kind === "cb_margin_interest") {
      summary.cbMarginInterestPaid += amounts.paid;
      summary.cbMarginInterestShortfall += amounts.shortfall;
    }
  };
  const groups = new Map<string, typeof marginBanks>();
  for (const bank of marginBanks) {
    const id = cbKey(bank);
    const group = groups.get(id) ?? [];
    group.push(bank);
    groups.set(id, group);
  }
  const canBatch = !boundSession(db) && typeof db.client?.startSession === "function";
  const reserves =
    canBatch && groups.size
      ? await centralBanksCollection(db)
          .find({ _id: { $in: [...groups.keys()] } }, { projection: { reserveBalance: 1 } })
          .toArray()
      : [];
  const reserveByBank = new Map(reserves.map(({ _id, reserveBalance }) => [_id, reserveBalance]));
  const facilities = ["cbMargin", "discountWindow"] as const;
  await runInLanes([...groups], 8, async ([cbId, banks]) => {
    const opening = reserveByBank.get(cbId);
    if (
      opening !== undefined &&
      banks.every(
        (bank) =>
          !receiptByKey.has(turnMoveKey("cb-margin-interest", String(bank._id), turn)) &&
          !receiptByKey.has(turnMoveKey("discount-window-interest", String(bank._id), turn))
      )
    ) {
      const members: BankingTransition[] = [];
      let closing = opening;
      let total = 0;
      let representable = true;
      const vaults = banks.flatMap((corp) => {
        const charter = corp.bankCharter!;
        const startingCash = getCashReserves(charter);
        let cash = startingCash;
        let paid = 0;
        const inc: Record<string, number> = {};
        const set: Record<string, unknown> = {};
        const first = members.length;
        for (const facility of facilities) {
          const transition = transitionFor(corp, facility, cash);
          if (!transition) continue;
          members.push(transition);
          const amounts = facilityInterestAmounts(transition);
          representable &&=
            cashDeltaIsRepresented(cash, -amounts.paid) &&
            cashDeltaIsRepresented(closing, amounts.paid);
          cash -= amounts.paid;
          closing += amounts.paid;
          total += amounts.paid;
          paid += amounts.paid;
          const { $inc, $set } = transition.projections[0]!.update!;
          for (const [path, delta] of Object.entries($inc ?? {}))
            inc[path] = (inc[path] ?? 0) + Number(delta);
          Object.assign(set, $set);
        }
        if (members.length === first) return [];
        representable &&= startingCash - paid === cash;
        return [
          {
            updateOne: {
              filter: {
                _id: corp._id,
                "bankCharter.status": "active",
                "bankCharter.charteredTurn": charter.charteredTurn,
                "bankCharter.currency": charter.currency,
                "bankCharter.cashReserves": charter.cashReserves ?? null,
                "bankCharter.cbMarginDebt": charter.cbMarginDebt ?? null,
                "bankCharter.cbLiquidityAdvanceDebt": charter.cbLiquidityAdvanceDebt ?? null,
                "bankCharter.discountWindowDebt": charter.discountWindowDebt ?? null,
                "bankCharter.lastCbMarginTurn": charter.lastCbMarginTurn ?? null,
                "bankCharter.lastDiscountWindowTurn": charter.lastDiscountWindowTurn ?? null,
                pendingMoneyMoveReceipt: { $exists: false },
                pendingSettlementProjection: { $exists: false },
              },
              update: {
                $inc: {
                  ...inc,
                  ...(paid > 0 ? { "bankCharter.cashReserves": -paid, moneyMoveRevision: 1 } : {}),
                },
                $set: { ...set, updatedAt: new Date() },
              },
            },
          },
        ];
      });
      if (!members.length) return;
      if (
        representable &&
        cashDeltaIsRepresented(opening, total) &&
        Math.abs(opening + total - closing) <= 0.005
      ) {
        try {
          await withSessionDb(db, async (tx) => {
            await requireFreshBankStageKeys(
              tx,
              members.map(({ key }) => key)
            );
            if (total > 0) {
              const credited = await centralBanksCollection(tx).updateOne(
                {
                  _id: cbId,
                  reserveBalance: opening,
                  ...representedCashDelta("reserveBalance", total),
                  pendingMoneyMoveReceipt: { $exists: false },
                },
                {
                  $inc: { reserveBalance: total, moneyMoveRevision: 1 },
                  $set: { updatedAt: new Date() },
                }
              );
              if (credited.matchedCount !== 1) throw new BankStageBatchGuardMiss();
            }
            const debited = await corporationsCollection(tx).bulkWrite(vaults);
            if (debited.matchedCount !== vaults.length) throw new BankStageBatchGuardMiss();
            await insertBankStageAliases(
              tx,
              turnMoveKey("facility-interest-wave", cbId, turn),
              members
            );
          });
          forgetSettlementTarget(db, "cash", "centralBanks", cbId);
          for (const {
            updateOne: {
              filter: { _id },
            },
          } of vaults) {
            forgetSettlementTarget(db, "cash", "corporations", _id);
            forgetSettlementTarget(db, "projection", "corporations", _id);
          }
          for (const member of members)
            publish(
              { _id: member.projections[0]!.filter!._id as Corporation["_id"] },
              member,
              true
            );
          return;
        } catch (error) {
          if (!(error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)))
            throw error;
        }
      }
    }
    for (const corp of banks) {
      let availableCash = getCashReserves(corp.bankCharter);
      for (const facility of facilities) {
        const transition = transitionFor(corp, facility, availableCash);
        if (!transition) continue;
        const result = await settleTransition(db, transition);
        if (result.status === "partial" || result.status === "rejected" || result.error)
          throw new Error(
            `Facility interest settlement unfinished: ${result.error ?? result.status}`
          );
        publish(corp, transition, result.newlyAppliedProjections.includes(0));
        if (result.status === "applied")
          availableCash = Math.max(0, availableCash - facilityInterestAmounts(transition).paid);
      }
    }
  });
}
