import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import type { Corporation } from "@/lib/db/types/corporation";
import { withSessionDb } from "@/lib/db/sessionDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import {
  dissolutionBankLoanShortfall,
  quoteDissolutionBankLoanPayoff,
  repayDissolutionBankLoans,
} from "./dissolutionBankLoanPayoff";

function setup(liquidCapital: number) {
  const f = createTransactionalMemoryDb();
  const borrower = {
    _id: new ObjectId(),
    name: "Borrower",
    liquidCapital,
    liquidCurrencyCode: "USD",
  };
  const bank = {
    _id: new ObjectId(),
    name: "Bank",
    bankCharter: {
      status: "active",
      currency: "USD",
      charteredTurn: 1,
      cashReserves: 10,
      totalLoans: 40,
    },
  };
  const loan = {
    _id: new ObjectId(),
    status: "current",
    outstanding: 40,
    bankCorporationId: bank._id,
    borrowerId: borrower._id,
    borrowerType: "corporation",
    currency: "USD",
    charteredTurn: 1,
    originatedTurn: 2,
  };
  f.memory.seed("corporations", [borrower, bank]);
  f.memory.seed("bankLoans", [loan]);
  return { ...f, borrower: borrower as Corporation, bank, loan };
}

describe("bank loan payoff on dissolution", () => {
  it("quotes existing cash and settles both sides atomically, including after an instalment this turn", async () => {
    const { db, borrower, bank, loan } = setup(40);
    await db
      .collection("bankLoans")
      .updateOne({ _id: loan._id }, { $set: { lastProcessedTurn: 3 } });
    expect(await quoteDissolutionBankLoanPayoff(db, borrower)).toMatchObject({ total: 40 });

    await expect(
      withSessionDb(db, async (tx) => {
        await repayDissolutionBankLoans(tx, borrower, 3, 40);
        throw new Error("closing failed");
      })
    ).rejects.toThrow("closing failed");
    expect(await db.collection("corporations").findOne({ _id: borrower._id })).toMatchObject({
      liquidCapital: 40,
    });
    expect(await db.collection("bankLoans").findOne({ _id: loan._id })).toMatchObject({
      outstanding: 40,
      status: "current",
    });

    await withSessionDb(db, (tx) => repayDissolutionBankLoans(tx, borrower, 3, 40));
    expect(await db.collection("corporations").findOne({ _id: borrower._id })).toMatchObject({
      liquidCapital: 0,
    });
    expect(await db.collection("corporations").findOne({ _id: bank._id })).toMatchObject({
      bankCharter: { cashReserves: 50, totalLoans: 0 },
    });
    expect(await db.collection("bankLoans").findOne({ _id: loan._id })).toMatchObject({
      outstanding: 0,
      status: "repaid",
    });
  });

  it("quotes the payoff and blocks execution if realized cash is insufficient", async () => {
    const { db, borrower, bank } = setup(39);
    const { total, currency } = await quoteDissolutionBankLoanPayoff(db, borrower);
    expect(dissolutionBankLoanShortfall(total, 39, 1, currency)).toBeNull();
    expect(dissolutionBankLoanShortfall(total, 38, 1, currency)).toMatch(
      /payoff is .*40\.00.*38\.00.*1\.00 in estimated proceeds.*1\.00 more to dissolve/
    );
    await expect(
      withSessionDb(db, (tx) => repayDissolutionBankLoans(tx, borrower, 3, 40))
    ).rejects.toThrow(/payoff is .*40\.00.*39\.00.*1\.00 more to dissolve/);
    expect(await db.collection("corporations").findOne({ _id: bank._id })).toMatchObject({
      bankCharter: { cashReserves: 10, totalLoans: 40 },
    });
  });
});
