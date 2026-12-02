/** Index for the bounded retry queue of approved committee funding votes. */
import type { Db } from "mongodb";
import { pendingTreasuryTransactionsCollection } from "@/lib/db/repositories/pendingTreasuryTransactions";

export async function ensureFundsVoteIndexes(db: Db): Promise<void> {
  await pendingTreasuryTransactionsCollection(db).createIndex(
    { fundsVoteCheckedAt: 1, _id: 1 },
    {
      name: "pendingTreasuryTransactions_ready_vote",
      partialFilterExpression: { status: "open", fundsVoteNeedsSettlement: true },
    }
  );
}
