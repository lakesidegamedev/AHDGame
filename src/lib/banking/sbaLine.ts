import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { BankLoan } from "@/lib/db/types/bank";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { getRoundedPublicMarketCap } from "@/lib/corporations/marketQuote";
import { getBankId } from "@/lib/centralBank/helpers";
import {
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { withSessionDb } from "@/lib/db/sessionDb";
import { emitTx } from "@/lib/financialTxLog/emit";
import { loadSbaOffer, loadSbaSize, sbaCreditBlock } from "./sbaOffer";
import { loadCorporateUnderwritingMetrics } from "./corporateUnderwritingLoader";
import { averageCorpIncomePerTurn, committedNamedLoanPaymentPerTurn } from "./lending";
import { SBA_MAX_USD, SBA_STRESS_TERM, sbaPayment, sbaRates, sbaRoom } from "./rules/sba";
import { perTurnInterestOn } from "./rules/loans";

// A reserved lender id keeps this book out of private charter servicing.
const lender = new ObjectId("000000000000000000005ba0");
type QuoteInputs = {
  offer: Awaited<ReturnType<typeof loadSbaOffer>>;
  income?: number;
  metrics?: Awaited<ReturnType<typeof loadCorporateUnderwritingMetrics>>;
};
export async function sbaCreditDetails(db: Db, corp: Corporation, turn: number) {
  const size = await loadSbaSize(db, corp);
  const currency = resolveCorpLiquidCurrencyCode(corp);
  const offer = currency ? await loadSbaOffer(db, corp, currency, turn, { size }) : undefined;
  return {
    sbaSize: size,
    sbaBlock: sbaCreditBlock(corp, size),
    sbaLine: await quoteSba(db, corp, turn, { offer }),
  };
}

export async function quoteSba(db: Db, corp: Corporation, turn: number, inputs?: QuoteInputs) {
  return quoteWithLine(db, corp, turn, inputs);
}

async function quoteWithLine(
  db: Db,
  corp: Corporation,
  turn: number,
  inputs?: QuoteInputs,
  checkedLine?: BankLoan | null
) {
  const currency = resolveCorpLiquidCurrencyCode(corp);
  if (!currency) return null;
  const id = corp._id;
  const row =
    checkedLine === undefined
      ? await bankLoansCollection(db).findOne({ _id: id, sbaLine: true, borrowerId: id })
      : checkedLine;
  const offer = inputs ? inputs.offer : await loadSbaOffer(db, corp, currency, turn);
  if (!offer && !row?.outstanding) return null;
  const drawn = row?.outstanding ?? 0;
  const terms = offer ? sbaRates(offer.benchmark, offer.relief) : null;
  const rate = terms?.line ?? row?.ratePercent ?? 0;
  let available = 0;
  if (
    offer &&
    !corp.suspended &&
    !corp.ceoVacant &&
    corp.nppInsolventSinceTurn == null &&
    (!row || row.status === "current" || row.status === "repaid") &&
    (!row || row.currency === currency)
  ) {
    const income = inputs?.income ?? (await averageCorpIncomePerTurn(db, id, turn));
    const [metrics, existing, fx, badDebt] = await Promise.all([
      inputs?.metrics ?? loadCorporateUnderwritingMetrics(db, corp, currency, turn, income),
      committedNamedLoanPaymentPerTurn(db, { type: "corporation", id }, turn, currency),
      loadFxRatesByCurrency(db),
      bankLoansCollection(db).findOne(
        {
          borrowerType: "corporation",
          borrowerId: id,
          status: { $in: ["arrears", "defaulted"] },
          outstanding: { $gt: 0 },
        },
        { projection: { _id: 1 } }
      ),
    ]);
    if (!badDebt)
      available = sbaRoom({
        equity: metrics.netBookEquity,
        equityCap: metrics.equityCap,
        marketCap: getRoundedPublicMarketCap(corp, corp.totalShares ?? 10_000_000),
        debt: metrics.existingTotalDebt,
        income,
        committed: existing + metrics.otherDebtServicePerTurn,
        rate,
        currencyLimit: (SBA_MAX_USD * (fx.get(currency) ?? 0)) / (fx.get("USD") ?? 0),
        drawn,
      });
  }
  return {
    turn,
    version: row?.sbaVersion ?? 0,
    currency: row?.currency ?? currency,
    available,
    drawn,
    arrears: row?.unpaidInterest ?? 0,
    rate,
    interest: perTurnInterestOn(drawn, rate),
    benchmark: offer?.benchmark,
    privateRate: offer?.relief ? terms?.borrower : undefined,
    status: row?.status,
  };
}
export type SbaQuote = NonNullable<Awaited<ReturnType<typeof quoteSba>>>;
export type SbaAction = {
  action: "draw" | "repay";
  amount: number;
  version: number;
  turn: number;
  rate: number;
};

export async function changeSba(
  db: Db,
  id: ObjectId,
  turn: number,
  authorize: (c: Corporation) => boolean,
  request: SbaAction | number
) {
  return withSessionDb(db, async (tx) => {
    const corp = await corporationsCollection(tx).findOne({ _id: id });
    if (!corp || !authorize(corp)) return { error: "Company authorization changed." };
    const loans = bankLoansCollection(tx);
    const row = await loans.findOne({ _id: id });
    if (row && (!row.sbaLine || !row.borrowerId?.equals(id)))
      return { error: "Credit line unavailable." };
    const automatic = typeof request === "number";
    const draw = automatic || request.action === "draw";
    const currency = resolveCorpLiquidCurrencyCode(corp);
    if (!currency || (row && row.currency !== currency))
      return { error: "Treasury currency mismatch." };
    if (!automatic && (request.turn !== turn || request.version !== (row?.sbaVersion ?? 0)))
      return { error: "Refresh the company credit quote." };
    // The line (including absence) was read and authorized inside this transaction.
    // Retry attempts re-read it. Preserve the exact lookup for non-boolean legacy flags.
    const quote = draw
      ? await quoteWithLine(
          tx,
          corp,
          turn,
          undefined,
          row && row.sbaLine !== true ? undefined : row
        )
      : null;
    if (draw && (!quote || (!automatic && quote.rate !== request.rate)))
      return { error: "Refresh the company credit quote." };
    if (automatic && row?.sbaLastPaymentTurn === turn) return { error: "Already acted this turn." };
    const amount = automatic ? Math.min(request, quote?.available ?? 0) : request.amount;
    if (
      !(amount > 0) ||
      !Number.isFinite(amount) ||
      (draw && (!Number.isSafeInteger(amount) || amount > (quote?.available ?? 0)))
    )
      return { error: "Amount exceeds available credit or is invalid." };
    if (!draw && (!row || !row.outstanding)) return { error: "Nothing to repay." };
    const payment = sbaPayment(
      row?.outstanding ?? 0,
      row?.unpaidInterest ?? 0,
      draw ? 0 : amount,
      0,
      row?.arrearsTurns ?? 0,
      false
    );
    const paid = payment.principal + payment.interest;
    if (!draw && paid > corp.liquidCapital) return { error: "Insufficient company cash." };
    const delta = draw ? amount : -paid;
    const principal = draw ? amount : -payment.principal;
    const authority = getBankId(getCountryIdForCurrency(currency));
    const next: BankLoan = {
      ...row,
      _id: id,
      bankCorporationId: lender,
      sbaLine: true,
      sbaCountry: corp.countryId,
      borrowerType: "corporation",
      borrowerId: id,
      currency,
      ratePercent: quote?.rate ?? row!.ratePercent,
      originatedTurn: row?.outstanding ? row.originatedTurn : turn,
      termTurns: SBA_STRESS_TERM,
      outstanding: draw ? (row?.outstanding ?? 0) + amount : payment.outstanding,
      principal: draw ? (row?.outstanding ?? 0) + amount : payment.outstanding,
      status: draw ? "current" : payment.status,
      unpaidInterest: payment.unpaidInterest,
      arrearsTurns: payment.arrearsTurns,
      sbaVersion: (row?.sbaVersion ?? 0) + 1,
      sbaLastPaymentTurn: turn,
      sbaLastPayment: delta,
    };
    if (row) await loans.replaceOne({ _id: id }, next);
    else await loans.insertOne(next);
    await corporationsCollection(tx).updateOne(
      { _id: id },
      {
        $inc: {
          liquidCapital: delta,
          ...(payment.interest ? { [`bankLoanInterestPaidByTurn.${turn}`]: payment.interest } : {}),
        },
        $set: {
          updatedAt: new Date(),
          ...(payment.interest ? { [`bankLoanInterestCurrencyByTurn.${turn}`]: currency } : {}),
        },
      }
    );
    const cb = await centralBanksCollection(tx).updateOne(
      { _id: authority },
      {
        $inc: {
          sbaOutstanding: principal,
          reserveBalance: payment.interest,
          sbaInterestReceived: payment.interest,
        },
      }
    );
    if (!cb.matchedCount) throw new Error("Missing SBA currency authority");
    await emitTx(tx, {
      type: draw ? "bank_loan_origination" : "bank_loan_repayment",
      turn,
      createdAt: new Date(),
      subjectType: "corporation",
      subjectId: id,
      subjectName: corp.name,
      amount: delta,
      currencyCode: currency,
      counterpartyName: "Central bank SBA line",
      meta: {
        principal,
        interest: payment.interest,
        ratePercent: next.ratePercent,
        version: next.sbaVersion,
      },
    });
    return { amount: delta, outstanding: next.outstanding };
  });
}
