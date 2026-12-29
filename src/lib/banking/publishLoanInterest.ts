import type { Db, ObjectId } from "mongodb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { settledLoanInterestForHistory } from "@/lib/corporations/rules/settledLoanInterest";
// These projections are small. Most turns fit each lookup in its first batch.
const REPORT_BATCH_SIZE = 5_000;

/**
 * Publish cash-side interest receipts before the exchange reads settled history.
 * Every corporation with a history row for the turn gets a figure: one with no
 * bank loan paid zero, so its settled income is never read as missing evidence.
 */
export async function publishBankLoanInterestHistory(db: Db, turn: number): Promise<number> {
  const rows = await corporationHistoryCollection(db)
    .find(
      { turn, settledBankLoanInterestPaid: { $exists: false } },
      { batchSize: REPORT_BATCH_SIZE, projection: { corporationId: 1, currencyCode: 1 } }
    )
    .toArray();
  if (!rows.length) return 0;
  const idsByKey = new Map<string, ObjectId>();
  for (const row of rows) {
    if (row.corporationId == null) continue;
    idsByKey.set(String(row.corporationId), row.corporationId);
  }
  if (!idsByKey.size) return 0;
  const ids = [...idsByKey.values()];
  // Both projections are keyed by the corporations the history rows name.
  const [loans, corps] = await Promise.all([
    bankLoansCollection(db)
      .find(
        {
          borrowerType: "corporation",
          $or: [{ status: { $in: ["current", "arrears"] } }, { lastProcessedTurn: turn }],
        },
        {
          batchSize: REPORT_BATCH_SIZE,
          projection: { _id: 0, borrowerId: 1, status: 1, originatedTurn: 1, lastProcessedTurn: 1 },
        }
      )
      .toArray(),
    corporationsCollection(db)
      .find(
        { _id: { $in: ids } },
        {
          batchSize: REPORT_BATCH_SIZE,
          projection: {
            _id: 1,
            [`bankLoanInterestPaidByTurn.${turn}`]: 1,
            [`bankLoanInterestCurrencyByTurn.${turn}`]: 1,
          },
        }
      )
      .toArray(),
  ]);
  const loansById = new Map<string, typeof loans>();
  for (const loan of loans) {
    if (loan.borrowerId == null) continue;
    const id = String(loan.borrowerId);
    const group = loansById.get(id);
    if (group) group.push(loan);
    else loansById.set(id, [loan]);
  }
  const corpById = new Map(corps.map((corp) => [corp._id.toString(), corp]));
  const updates = rows.flatMap((row) => {
    const id = row.corporationId.toString(),
      corp = corpById.get(id);
    if (!corp) return [];
    const paid = settledLoanInterestForHistory({
      turn,
      historyCurrency: row.currencyCode,
      paid: corp.bankLoanInterestPaidByTurn?.[String(turn)],
      paidCurrency: corp.bankLoanInterestCurrencyByTurn?.[String(turn)],
      loans: loansById.get(id) ?? [],
    });
    return paid === null
      ? []
      : [
          {
            updateOne: {
              filter: { _id: row._id, turn, currencyCode: row.currencyCode ?? { $exists: false } },
              update: { $set: { settledBankLoanInterestPaid: paid } },
            },
          },
        ];
  });
  if (updates.length) await corporationHistoryCollection(db).bulkWrite(updates, { ordered: false });
  return updates.length;
}
