import { ObjectId, type Db } from "mongodb";
import { expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import {
  loadNpcBulkInputs,
  serviceNpcBulkBook,
  settleNpcBulkBookWave,
} from "../npcBulkLoanService";
import type { Corporation } from "@/lib/db/types/corporation";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

it.each([
  { direction: "repayment", loanFundingCapacity: 0, vaultDeltaSign: 1 },
  { direction: "origination", loanFundingCapacity: 1_000_000_000, vaultDeltaSign: -1 },
])(
  "settles $direction against a large household cash pool",
  async ({ loanFundingCapacity, vaultDeltaSign }) => {
    const db = createInMemoryDb();
    const bankId = new ObjectId();
    const loanId = new ObjectId();
    const openingVault = 2_500_000_000_000;
    const openingPool = 750_000_000_000_000;
    const outstanding = 60_000_001;
    db.seed("corporations", [
      { _id: bankId, bankCharter: { cashReserves: openingVault, totalLoans: outstanding } },
    ]);
    db.seed("centralBanks", [{ _id: "US", externalBroadMoney: openingPool }]);
    db.seed("bankLoans", [
      {
        _id: loanId,
        bankCorporationId: bankId,
        charteredTurn: 1,
        borrowerType: "npcBulk",
        principal: outstanding,
        outstanding,
        ratePercent: 4,
        status: "current",
      },
    ]);

    const state = {
      cashReserves: openingVault,
      totalLoans: outstanding,
      cbDocId: "US",
      cb: { externalBroadMoney: openingPool },
      bankName: "Test bank",
      primeRatePercent: 4,
      loanFundingCapacity,
      requiredReserves: 0,
    };
    const service = () => serviceNpcBulkBook(db as unknown as Db, 2, bankId, 1, "USD", 4, state);
    const result = await service();
    const pool = await db.collection("centralBanks").findOne({ _id: "US" });
    const loan = await db.collection("bankLoans").findOne({ _id: loanId });
    const bank = await (db as unknown as Db)
      .collection<Corporation>("corporations")
      .findOne({ _id: bankId });
    const debited = openingPool - Number(pool?.externalBroadMoney);
    expect(Math.sign(debited)).toBe(vaultDeltaSign);
    expect(bank?.bankCharter?.cashReserves).toBe(result.cashReserves);
    expect(result.cashReserves - openingVault).toBe(debited);
    expect(state.cb.externalBroadMoney).toBe(pool?.externalBroadMoney);
    expect(loan?.lastProcessedTurn).toBe(2);
    expect((await service()).cashReserves).toBe(result.cashReserves);
    expect((await db.collection("centralBanks").findOne({ _id: "US" }))?.externalBroadMoney).toBe(
      pool?.externalBroadMoney
    );
  }
);

it("settles household tranches against the running pool and replays every bank receipt", async () => {
  const openingPool = 800_000;
  const ids = [new ObjectId(), new ObjectId()];
  const stateFor = (cb: { externalBroadMoney: number }) => ({
    cashReserves: 2_500_000,
    totalLoans: 60_000_001,
    cbDocId: "US",
    cb,
    bankName: "Test bank",
    primeRatePercent: 4,
    loanFundingCapacity: 0,
    requiredReserves: 0,
  });
  const setup = () => {
    const { db, memory } = createTransactionalMemoryDb();
    const cb = { externalBroadMoney: openingPool };
    memory.seed("centralBanks", [{ _id: "US", ...cb }]);
    memory.seed(
      "corporations",
      ids.map((_id) => ({
        _id,
        bankCharter: {
          status: "active",
          currency: "USD",
          charteredTurn: 1,
          cashReserves: 2_500_000,
          totalLoans: 60_000_001,
        },
      }))
    );
    memory.seed(
      "bankLoans",
      ids.map((bankCorporationId) => ({
        _id: new ObjectId(),
        bankCorporationId,
        charteredTurn: 1,
        borrowerType: "npcBulk",
        principal: 60_000_001,
        outstanding: 60_000_001,
        ratePercent: 4,
        status: "current",
      }))
    );
    return { db, memory, cb };
  };
  const expected = setup();
  const sequential = [];
  for (const id of ids)
    sequential.push(
      await serviceNpcBulkBook(
        expected.db,
        2,
        id,
        1,
        "USD",
        4,
        stateFor(expected.cb),
        undefined,
        undefined,
        []
      )
    );
  const wave = setup();
  const requests = ids.map((bankId) => ({
    bankId,
    charteredTurn: 1,
    currency: "USD" as const,
    lendingRatePercent: 4,
    state: stateFor(wave.cb),
    interestEntries: [],
  }));
  const withInputs = async () => {
    const inputs = await loadNpcBulkInputs(wave.db, 2, requests);
    return requests.map((request) => ({
      ...request,
      preloaded: inputs.get(String(request.bankId)),
    }));
  };
  const results = await settleNpcBulkBookWave(wave.db, 2, await withInputs(), true);
  expect(results).toEqual(sequential);
  expect(wave.cb.externalBroadMoney).toBe(expected.cb.externalBroadMoney);
  expect(wave.memory.collection("bankMoneyMoves").docs).toEqual(
    ids.map((id) =>
      expect.objectContaining({
        kind: "npc_book_settlement",
        status: "applied",
        batchKey: expect.any(String),
        _id: expect.stringContaining(String(id)),
      })
    )
  );
  const after = wave.cb.externalBroadMoney;
  await settleNpcBulkBookWave(wave.db, 2, await withInputs(), true);
  expect(wave.cb.externalBroadMoney).toBe(after);
  expect(
    wave.memory
      .collection("bankLoans")
      .docs.every(({ lastProcessedTurn }) => lastProcessedTurn === 2)
  ).toBe(true);
});
