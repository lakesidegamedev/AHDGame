import { ObjectId, type Db } from "mongodb";
import { expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { serviceNpcBulkBook } from "../npcBulkLoanService";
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
