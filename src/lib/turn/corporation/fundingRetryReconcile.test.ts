import type { Db } from "mongodb";
import { expect, it, vi } from "vitest";
import { applyMoneyMove } from "@/lib/banking/moneyMove";
import { floatPoolToHouseholdMoves } from "@/lib/market/producerMarket/liveFundingRules";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { producerMoveApplier } from "./producerMoveApplier";
import { recoverFloatPayoutMoves } from "./fundingRetryReconcile";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

it.each([true, false])(
  "replays a paid bond coupon when the retry replans it: %s",
  async (replan) => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("bondMarketPools", [{ _id: "USD", cashLocal: 100 }]);
    memory.seed("producerEconomyAccounts", [{ _id: "household", cash: 0 }]);
    const quote = (amountLocal: number) =>
      floatPoolToHouseholdMoves("world", 340, [
        {
          poolKind: "bond",
          currencyCode: "USD",
          localPerAnchor: 1,
          totalDebitLocal: amountLocal,
          credits: [{ walletId: "household", amountLocal }],
        },
      ]);

    // Cash was paid just before the worker stopped, leaving no shadow ledger entry.
    expect((await applyMoneyMove(db, quote(12)[0]!)).status).toBe("applied");
    const planned = replan ? quote(20) : [];
    const { resumed, fresh } = await recoverFloatPayoutMoves(db, "world", 340, planned);
    expect(fresh).toEqual([]);
    await producerMoveApplier(db, 340)(resumed);

    expect(memory.collection("bondMarketPools").docs[0].cashLocal).toBe(88);
    expect(memory.collection("producerEconomyAccounts").docs[0].cash).toBe(12);
    expect(memory.collection("bankMoneyMoves").docs).toHaveLength(1);
    const entries = memory.collection("ledgerEntries").docs;
    expect(entries).toHaveLength(1);
    expect(entries[0].legs).toEqual(
      expect.arrayContaining([expect.objectContaining({ amount: 12 })])
    );
  }
);
