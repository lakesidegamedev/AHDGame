import { expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import {
  createDepositFlowBatcher,
  loadBatchedDepositFlows,
} from "@/lib/banking/npcBulkLoanService";
import { turnMoveKey } from "@/lib/banking/moneyMove";
import { KeyedQueue } from "./settlementLanes";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import { loadBankPassLocksAndDepositors } from "./bankingPassLocks";

it("preloads unique loan borrowers and leaves shared borrowers for live bank reads", async () => {
  const memory = createInMemoryDb();
  const banks = [new ObjectId(), new ObjectId()];
  const unique = new ObjectId();
  const shared = new ObjectId();
  memory.seed("characters", [
    { _id: unique, name: "Unique", currencyBalances: { personal: { USD: 100 } } },
    { _id: shared, name: "Shared", currencyBalances: { personal: { USD: 200 } } },
  ]);
  memory.seed("bankLoans", [
    {
      _id: new ObjectId(),
      bankCorporationId: banks[0],
      borrowerType: "character",
      borrowerId: unique,
      status: "current",
    },
    {
      _id: new ObjectId(),
      bankCorporationId: banks[0],
      borrowerType: "character",
      borrowerId: shared,
      status: "current",
    },
    {
      _id: new ObjectId(),
      bankCorporationId: banks[1],
      borrowerType: "character",
      borrowerId: shared,
      status: "current",
    },
  ]);
  const reads = vi.spyOn(memory.collection("characters"), "find");
  const loaded = await loadBankPassLocksAndDepositors(
    memory as unknown as Db,
    7,
    banks.map((_id) => ({ corp: { _id }, charter: { currency: "USD" as const } }))
  );
  expect(loaded.loanBorrowers.characters.get(String(unique))?.currencyBalances?.personal?.USD).toBe(
    100
  );
  expect(loaded.loanBorrowers.characters.has(String(shared))).toBe(false);
  expect(loaded.borrowerKeysByBank.get(String(banks[0]))).toContain(`characters:${shared}`);
  expect(loaded.borrowerKeysByBank.get(String(banks[1]))).toContain(`characters:${shared}`);
  expect(reads).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  "preserves individual deposit flow keys and rolls back a missed wave guard (%s)",
  async (secondBankActive) => {
    const { db, memory } = createTransactionalMemoryDb();
    const turn = 40;
    const cbDocId = "US";
    const currency = "USD";
    const bankIds = [new ObjectId(), new ObjectId()];
    memory.seed("centralBanks", [{ _id: cbDocId, externalBroadMoney: 100 }]);
    memory.seed(
      "corporations",
      bankIds.map((_id, index) => ({
        _id,
        bankCharter: {
          status: index === 0 || secondBankActive ? "active" : "failed",
          cashReserves: 50,
          npcDeposits: 20,
        },
      }))
    );
    const batcher = createDepositFlowBatcher(db, turn, new KeyedQueue());
    const fallback = vi.fn(async () => {});
    const apply = vi.fn();
    const flowKeys = bankIds.map((bankId) => turnMoveKey("npc-deposit-in", String(bankId), turn));
    await Promise.all(
      bankIds.map((_id, index) => {
        const delta = 10 + index;
        const bank = { _id, "bankCharter.status": "active" };
        const transition: BankingTransition = {
          key: flowKeys[index]!,
          kind: "npc_deposit_flow",
          turn,
          currency,
          legs: [
            {
              kind: "debit",
              amount: delta,
              collection: "centralBanks",
              filter: { _id: cbDocId },
              path: "externalBroadMoney",
              note: "household cash",
            },
            {
              kind: "credit",
              amount: delta,
              collection: "corporations",
              filter: bank,
              path: "bankCharter.cashReserves",
              note: "vault cash",
            },
          ],
          projections: [
            {
              collection: "corporations",
              filter: bank,
              update: { $inc: { "bankCharter.npcDeposits": delta } },
              note: "household deposits",
            },
          ],
          event: { kind: "account.deposited", command: "bank.household.flow", amount: delta },
        };
        return batcher.add("centralBanks:US", {
          bankId: _id,
          cbDocId,
          currency,
          flowKeys: [transition.key],
          openingPool: () => 100,
          apply,
          fallback,
          plan: () => ({ delta, transition }),
        });
      })
    );
    const pool = await centralBanksCollection(db).findOne({ _id: cbDocId });
    const banks = await corporationsCollection(db)
      .find({ _id: { $in: bankIds } })
      .toArray();
    const wave = await bankMoneyMovesCollection(db)
      .find({ kind: "npc_deposit_flow_batch" })
      .toArray();
    expect(pool?.externalBroadMoney).toBe(secondBankActive ? 79 : 100);
    expect(banks.map((row) => row.bankCharter?.cashReserves)).toEqual(
      secondBankActive ? [60, 61] : [50, 50]
    );
    expect(banks.map((row) => row.bankCharter?.npcDeposits)).toEqual(
      secondBankActive ? [30, 31] : [20, 20]
    );
    expect(wave).toHaveLength(secondBankActive ? 1 : 0);
    expect(await loadBatchedDepositFlows(db, turn)).toEqual(
      new Set(secondBankActive ? flowKeys : [])
    );
    expect(apply).toHaveBeenCalledTimes(secondBankActive ? 2 : 0);
    expect(fallback).toHaveBeenCalledTimes(secondBankActive ? 0 : 2);
  }
);
