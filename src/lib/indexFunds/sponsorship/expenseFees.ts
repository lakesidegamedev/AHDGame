import { bankMayManageFunds } from "./rules/eligibility";
/** Sponsor fees transfer marked fund backing to corporate income once per turn. */
import { ObjectId, type Db } from "mongodb";
import type { IndexFund, IndexFundTransaction } from "@/lib/db/types";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  anchorToCorpLiquidCapital,
  loadFxRatesRecord,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { emitTxBulk, loadTxThresholds } from "@/lib/financialTxLog/emit";
import { sumFundBondHoldingsByFundId } from "@/lib/bonds/fundBondHoldings";
import { loadOpenOrdersEscrowByFundId, loadQueuedRedemptionUnitsByFundId } from "../fundValuation";
import { computeHoldingsValueAnchor } from "../fundAllocation";
import { feeDecision, markedFundBacking } from "./rules/accounting";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { indexFundTransactionsCollection } from "@/lib/db/repositories/indexFundTransactions";
export { feeDecision } from "./rules/accounting";

export interface ExpenseFeeOutcome {
  fundsCharged: number;
  totalFeeAnchor: number;
  suspended: number;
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

/**
 * Required transaction: fee receipts, both cash legs and the replay guard commit
 * together. A standalone database refuses this operation without moving money.
 * Balances and open claims are reloaded before pricing fees against marked backing.
 */
export async function chargeSponsorExpenseFees(
  db: Db,
  funds: IndexFund[],
  currentTurn: number,
  preloaded?: {
    exchangeRates?: Partial<Record<string, number>>;
    txThresholds?: TxThresholds;
    bondPrincipalByFundId?: ReadonlyMap<string, number>;
  }
): Promise<ExpenseFeeOutcome> {
  const sponsored = funds.filter((fund) => fund.sponsorCorporationId && fund.expenseRatioAnnual);
  const ids = sponsored.map((fund) => fund._id);
  const empty: ExpenseFeeOutcome = { fundsCharged: 0, totalFeeAnchor: 0, suspended: 0 };
  if (!ids.length) return empty;
  const loadBook = async () => {
    const rates = preloaded?.exchangeRates ?? (await loadFxRatesRecord(db));
    const bonds =
      preloaded?.bondPrincipalByFundId ?? (await sumFundBondHoldingsByFundId(db, sponsored, rates));
    return { rates, bonds };
  };
  const loadThresholds = () => preloaded?.txThresholds ?? loadTxThresholds(db);
  const [{ rates, bonds }, thresholds] = boundSession(db)
    ? [await loadBook(), await loadThresholds()]
    : await Promise.all([loadBook(), loadThresholds()]);
  const loadPlan = async (tx: Db) => {
    const current = await indexFundsCollection(tx)
      .find(
        {
          _id: { $in: ids },
          status: "active",
          $or: [
            { lastExpenseFeeTurn: { $exists: false } },
            { lastExpenseFeeTurn: { $lt: currentTurn } },
          ],
        },
        { projection: { floatSettlementPlan: 0 } }
      )
      .toArray();
    if (!current.length) return { rows: [], suspended: 0 };
    const [sponsors, escrow] = await Promise.all([
      corporationsCollection(tx)
        .find(
          {
            _id: {
              $in: current.flatMap((fund) =>
                fund.sponsorCorporationId ? [fund.sponsorCorporationId] : []
              ),
            },
          },
          { projection: { name: 1, countryId: 1, liquidCurrencyCode: 1, bankCharter: 1 } }
        )
        .toArray(),
      loadOpenOrdersEscrowByFundId(
        tx,
        current.map((fund) => fund._id)
      ),
    ]);
    const sponsorById = new Map(sponsors.map((sponsor) => [String(sponsor._id), sponsor]));
    let suspended = 0;
    const rows = current.flatMap((fund) => {
      const sponsor = sponsorById.get(String(fund.sponsorCorporationId));
      if (
        !sponsor ||
        (fund.mandate?.mode === "picked_stocks" && !bankMayManageFunds(sponsor.bankCharter))
      )
        return [];
      const id = String(fund._id);
      const aumAnchor = markedFundBacking({
        cashAnchor: fund.cashAnchor,
        stockValueAnchor: computeHoldingsValueAnchor(fund),
        bondValueAnchor: bonds.get(id) ?? 0,
        orderEscrowAnchor: escrow.get(id) ?? 0,
      });
      const { feeAnchor, reason } = feeDecision({
        status: fund.status,
        expenseRatioAnnual: fund.expenseRatioAnnual,
        aumAnchor,
        backingRatio: fund.backingRatio,
        cashAnchor: fund.cashAnchor,
      });
      if (feeAnchor <= 0) {
        if (reason === "impaired" || reason === "no_cash") suspended++;
        return [];
      }
      return [{ fund, sponsor, feeAnchor, aumAnchor }];
    });
    return { rows, suspended };
  };

  if (preloaded?.bondPrincipalByFundId && !boundSession(db)) {
    const preflight = await loadPlan(db);
    if (!preflight.rows.length) return { ...empty, suspended: preflight.suspended };
  }

  return withSessionDb(db, async (tx) => {
    const { rows, suspended } = await loadPlan(tx);
    const outcome = { ...empty, suspended };
    if (!rows.length) return outcome;
    const queue = await loadQueuedRedemptionUnitsByFundId(
      tx,
      rows.map(({ fund }) => fund._id)
    );
    const fundUpdates = [];
    const sponsorUpdates = [];
    const receipts: IndexFundTransaction[] = [];
    const witnesses = [];
    const now = new Date();
    for (const { fund, sponsor, feeAnchor, aumAnchor } of rows) {
      const id = String(fund._id);
      const currencyCode = resolveCorpLiquidCurrencyCode(sponsor);
      const rate = currencyCode ? rates[currencyCode] : 1;
      if (!rate || !Number.isFinite(rate) || rate <= 0)
        throw new Error("Sponsor exchange rate unavailable");
      const feeLocal = anchorToCorpLiquidCapital(feeAnchor, sponsor, rate);
      const totalClaims = fund.unitSupply + (queue.get(id) ?? 0);
      fundUpdates.push({
        updateOne: {
          filter: { _id: fund._id, cashAnchor: { $gte: feeAnchor } },
          update: {
            $inc: { cashAnchor: -feeAnchor, feesPaidToSponsorAnchor: feeAnchor },
            $set: {
              lastExpenseFeeTurn: currentTurn,
              updatedAt: now,
              ...(totalClaims > 0 ? { quotedNav: (aumAnchor - feeAnchor) / totalClaims } : {}),
            },
          },
        },
      });
      sponsorUpdates.push({
        updateOne: {
          filter: { _id: sponsor._id },
          update: { $inc: { liquidCapital: feeLocal } },
        },
      });
      receipts.push({
        _id: new ObjectId(),
        fundId: fund._id,
        kind: "expense_fee",
        turn: currentTurn,
        corporationId: sponsor._id,
        amountAnchor: -feeAnchor,
        note: `Expense fee to ${sponsor.name}`,
        createdAt: now,
      });
      witnesses.push({
        type: "corp_revenue" as const,
        turn: currentTurn,
        createdAt: now,
        subjectType: "corporation" as const,
        subjectId: sponsor._id,
        subjectName: sponsor.name,
        amount: feeLocal,
        anchorAmount: feeAnchor,
        currencyCode: (currencyCode ?? "USD") as CurrencyCode,
        counterpartyType: "system" as const,
        counterpartyName: fund.name,
        meta: {
          kind: "fund_expense_fee",
          fundId: id,
          fundCurrency: fund.anchorCurrencyCode,
          expenseRatioAnnual: fund.expenseRatioAnnual,
          aumAnchor,
        },
      });
      outcome.fundsCharged += 1;
      outcome.totalFeeAnchor += feeAnchor;
    }
    if (!receipts.length) return outcome;
    const debits = await indexFundsCollection(tx).bulkWrite(fundUpdates);
    if (debits.matchedCount !== receipts.length) throw new Error("Fund fee debit failed");
    const credits = await corporationsCollection(tx).bulkWrite(sponsorUpdates);
    if (credits.matchedCount !== receipts.length) throw new Error("Sponsor fee credit failed");
    await indexFundTransactionsCollection(tx).insertMany(receipts);
    await emitTxBulk(tx, witnesses, thresholds);
    return outcome;
  });
}
