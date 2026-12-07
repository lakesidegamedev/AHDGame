/**
 * A named loan's whole life through the real turn, on the in-memory store.
 *
 * Two lifecycles: application to payoff, and application to write-off. Both
 * check the properties the journal exists for: money is conserved at every
 * turn, the loan advances exactly once per turn however many times the turn
 * runs, and the bank's cached loan total tracks the record.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { BankCharter, BankLoan } from "@/lib/db/types/bank";
import { ARREARS_DEFAULT_TURNS } from "@/lib/banking/rules/loans";
import { originateLoan } from "@/lib/banking/lending";
import { processBankingTurn } from "../bankingTurn";
import { withInjectedCrash, InjectedCrash } from "@/lib/test-utils/faultyDb";
import { recoverBankingSettlements } from "@/lib/banking/recovery";
import { revokeCharter } from "@/lib/banking/charter";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn(), recordAuditBulk: vi.fn() }));

const START = 100;
const PRINCIPAL = 9_600;
const ORIGINATION_FEE = 96;
const TERM = 8;

function makeWorld(borrowerCash: number): {
  db: InMemoryDb;
  bankId: ObjectId;
  borrowerId: ObjectId;
} {
  const { memory: db } = createTransactionalMemoryDb();
  const bankId = new ObjectId();
  const borrowerId = new ObjectId();
  db.seed("gameConfig", [{ _id: "default", privateBankingEnabled: true }]);
  db.seed("gameState", [{ _id: "current", currentTurn: START, preset: "2019-default" }]);
  db.seed("centralBanks", [
    {
      _id: "US",
      countryId: "US",
      primeRate: 4,
      inflationHistory: [{ turn: 1, rate: 0 }],
      externalBroadMoney: 0,
      bankReserveRequirement: 0.1,
    },
  ]);
  db.seed("corporations", [
    {
      _id: bankId,
      name: "Lifecycle Bank",
      type: "financial",
      countryId: "US",
      liquidCapital: 0,
      liquidCurrencyCode: "USD",
      userId: new ObjectId(),
      bankCharter: {
        type: "investment",
        status: "active",
        currency: "USD",
        charteredTurn: 1,
        postedCapital: 1_000_000,
        cashReserves: 1_000_000,
        npcDeposits: 0,
        totalDeposits: 0,
        totalLoans: 0,
        depositOffset: 0,
        lendingOffset: 0,
        blacklist: {},
      } satisfies BankCharter,
    },
    {
      _id: borrowerId,
      name: "Borrower Inc",
      type: "manufacturing",
      countryId: "US",
      liquidCapital: borrowerCash,
      liquidCurrencyCode: "USD",
      userId: new ObjectId(),
    },
  ]);
  db.seed(
    "corporationHistory",
    Array.from({ length: 12 }, (_, i) => ({
      _id: new ObjectId(),
      corporationId: borrowerId,
      turn: START - 11 + i,
      income: 200_000,
    }))
  );
  db.seed("corporateSectors", [
    {
      _id: new ObjectId(),
      corporationId: borrowerId,
      countryId: "US",
      stateId: "CA",
      sectorType: "manufacturing",
      revenue: 1_000_000,
      profit: 200_000,
      capitalStock: 20,
    },
  ]);
  return { db, bankId, borrowerId };
}

function corp(db: InMemoryDb, id: ObjectId) {
  return db.collection("corporations").docs.find((d) => (d._id as ObjectId).equals(id)) as {
    liquidCapital: number;
    bankCharter?: BankCharter;
  };
}

function money(db: InMemoryDb): number {
  return (
    db.collection("corporations").docs as { liquidCapital: number; bankCharter?: BankCharter }[]
  ).reduce((sum, c) => sum + c.liquidCapital + (c.bankCharter?.cashReserves ?? 0), 0);
}

function theLoan(db: InMemoryDb): BankLoan {
  return db.collection("bankLoans").docs[0] as unknown as BankLoan;
}

describe("named loan lifecycle through the banking turn", () => {
  beforeEach(() => vi.clearAllMocks());

  it("preserves an actual origination racing the end-of-turn loan-book stamp", async () => {
    const { db, bankId, borrowerId } = makeWorld(1_000_000);
    const native = db as unknown as Db;
    expect(
      (
        await originateLoan(
          native,
          bankId,
          { type: "corporation", id: borrowerId },
          PRINCIPAL,
          TERM
        )
      ).ok
    ).toBe(true);
    const before = money(db);
    const corporations = db.collection("corporations");
    const updateOne = corporations.updateOne.bind(corporations);
    let injected = false;
    const spy = vi
      .spyOn(corporations, "updateOne")
      .mockImplementation(async (filter, update, options) => {
        if (
          !injected &&
          !Array.isArray(update) &&
          update.$set !== null &&
          typeof update.$set === "object" &&
          "bankCharter.lastBankingTurn" in update.$set &&
          update.$set["bankCharter.lastBankingTurn"] === START + 1
        ) {
          injected = true;
          expect(
            (
              await originateLoan(
                native,
                bankId,
                { type: "corporation", id: borrowerId },
                PRINCIPAL,
                TERM
              )
            ).ok
          ).toBe(true);
        }
        return updateOne(filter, update, options);
      });
    await processBankingTurn(native, START + 1);
    spy.mockRestore();
    expect(injected).toBe(true);
    const activeBook = db
      .collection("bankLoans")
      .docs.reduce(
        (sum, loan) =>
          sum +
          (["current", "arrears"].includes(String(loan.status)) ? Number(loan.outstanding) : 0),
        0
      );
    expect(corp(db, bankId).bankCharter!.totalLoans).toBeCloseTo(activeBook, 6);
    expect(money(db)).toBeCloseTo(before, 6);
  });

  it("services a borrower's second loan against the balance the first left", async () => {
    // Two equal loans, one payment of cash. The preload reads the borrower
    // once; the running balance must carry the first loan's debit into the
    // second decision, exactly as the old per-loan read did.
    const { db, bankId, borrowerId } = makeWorld(150);
    const native = db as unknown as Db;
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(native);
    const mkLoan = () => ({
      _id: new ObjectId(),
      bankCorporationId: bankId,
      currency: "USD",
      borrowerType: "corporation",
      borrowerId,
      principal: 100,
      outstanding: 100,
      ratePercent: 0,
      originatedTurn: START - 1,
      termTurns: 1,
      charteredTurn: 1,
      status: "current",
      lastProcessedTurn: START - 1,
    });
    db.seed("bankLoans", [mkLoan(), mkLoan()]);
    corp(db, bankId).bankCharter!.totalLoans = 200;

    const bankCashBefore = corp(db, bankId).bankCharter!.cashReserves ?? 0;
    await processBankingTurn(native, START + 1);

    // The first loan takes its full 100; the second may only take the 50 that
    // is left, and must be recorded as a partial payment. A stale preload
    // would have asked for the full 100 and the guarded debit would have
    // refused, leaving the second loan untouched.
    expect(corp(db, borrowerId).liquidCapital).toBeCloseTo(0, 6);
    expect((corp(db, bankId).bankCharter!.cashReserves ?? 0) - bankCashBefore).toBeCloseTo(150, 6);
    const loans = db.collection("bankLoans").docs as unknown as BankLoan[];
    expect(loans.filter((loan) => loan.lastProcessedTurn === START + 1)).toHaveLength(2);
    expect(loans.filter((loan) => loan.status === "repaid")).toHaveLength(1);
    const partial = loans.find((loan) => loan.status === "arrears");
    expect(partial?.outstanding).toBeCloseTo(50, 6);
  });

  it("runs from application to payoff, conserving money and advancing once per turn", async () => {
    const { db, bankId, borrowerId } = makeWorld(1_000_000);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const before = money(db);

    const originated = await originateLoan(
      db as unknown as Db,
      bankId,
      { type: "corporation", id: borrowerId },
      PRINCIPAL,
      TERM
    );
    expect(originated.ok).toBe(true);
    expect(theLoan(db)).toMatchObject({ principal: PRINCIPAL, originationFee: ORIGINATION_FEE });
    expect(money(db)).toBe(before);
    expect(corp(db, bankId).bankCharter!.cashReserves).toBe(
      1_000_000 - PRINCIPAL + ORIGINATION_FEE
    );
    expect(corp(db, borrowerId).liquidCapital).toBe(1_000_000 + PRINCIPAL - ORIGINATION_FEE);

    let paidInterest = 0;
    // Straight-line principal over the exact term: N instalments fall on
    // turns START + 1 through START + TERM inclusive.
    for (let turn = START + 1; turn <= START + TERM; turn += 1) {
      const first = await processBankingTurn(db as unknown as Db, turn);
      if (turn === START + 1) {
        expect(corp(db, bankId).bankCharter!.lastBankingNamedLoanOriginationFees).toBe(
          ORIGINATION_FEE
        );
        expect(corp(db, bankId).bankCharter!.lastBankingLoanOriginationFees).toBe(ORIGINATION_FEE);
      }
      paidInterest += first.loanInterestCollected;
      const outstandingAfterFirst = theLoan(db).outstanding;
      // Running the same turn again is a replay: nothing advances, nothing is charged.
      const again = await processBankingTurn(db as unknown as Db, turn);
      expect(again.banksProcessed).toBe(0);
      expect(theLoan(db).outstanding).toBe(outstandingAfterFirst);
      expect(theLoan(db).lastProcessedTurn).toBe(turn);
      expect(money(db)).toBeCloseTo(before, 6);
      expect(corp(db, bankId).bankCharter!.totalLoans).toBeCloseTo(theLoan(db).outstanding, 6);
    }

    const loan = theLoan(db);
    expect(loan.status).toBe("repaid");
    expect(loan.outstanding).toBeCloseTo(0, 6);
    expect(corp(db, bankId).bankCharter!.totalLoans).toBeCloseTo(0, 6);
    // The bank retains the origination fee and receives every instalment's interest.
    expect(corp(db, bankId).bankCharter!.cashReserves).toBeCloseTo(
      1_000_000 + ORIGINATION_FEE + paidInterest,
      6
    );
    expect(paidInterest).toBeGreaterThan(0);
    expect(corp(db, borrowerId).liquidCapital).toBeCloseTo(
      1_000_000 - ORIGINATION_FEE - paidInterest,
      6
    );
  });

  it("runs from application to write-off when the borrower cannot pay", async () => {
    const { db, bankId, borrowerId } = makeWorld(0);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    const originated = await originateLoan(
      db as unknown as Db,
      bankId,
      { type: "corporation", id: borrowerId },
      PRINCIPAL,
      TERM
    );
    expect(originated.ok).toBe(true);
    expect(theLoan(db)).toMatchObject({ principal: PRINCIPAL, originationFee: ORIGINATION_FEE });
    expect(money(db)).toBe(1_000_000);
    expect(corp(db, borrowerId).liquidCapital).toBe(PRINCIPAL - ORIGINATION_FEE);
    // The borrower spends the proceeds at once.
    corp(db, borrowerId).liquidCapital = 0;
    const before = money(db);

    for (let i = 1; i < ARREARS_DEFAULT_TURNS; i += 1) {
      const summary = await processBankingTurn(db as unknown as Db, START + i);
      expect(summary.defaultsWrittenOff).toBe(0);
      expect(theLoan(db).status).toBe("arrears");
      expect(theLoan(db).arrearsTurns).toBe(i);
      expect(theLoan(db).outstanding).toBe(PRINCIPAL);
      expect(money(db)).toBe(before);
    }

    const defaulted = await processBankingTurn(db as unknown as Db, START + ARREARS_DEFAULT_TURNS);
    expect(defaulted.defaultsWrittenOff).toBeCloseTo(PRINCIPAL, 6);
    expect(theLoan(db).status).toBe("defaulted");
    expect(corp(db, bankId).bankCharter!.totalLoans).toBeCloseTo(0, 6);
    // A write-off destroys the asset, not cash: the world's money is unchanged
    // and the bank retains its fee but never recovers its principal.
    expect(money(db)).toBe(before);
    expect(corp(db, bankId).bankCharter!.cashReserves).toBe(
      1_000_000 - PRINCIPAL + ORIGINATION_FEE
    );

    // A defaulted loan is not serviced again.
    const after = await processBankingTurn(db as unknown as Db, START + ARREARS_DEFAULT_TURNS + 1);
    expect(after.defaultsWrittenOff).toBe(0);
    expect(theLoan(db).status).toBe("defaulted");
  });
});

describe("construction loan servicing through the banking turn", () => {
  it.each(["borrower debit", "completed receipt"])(
    "holds the original epoch across a crash after %s and recovers once",
    async (boundary) => {
      const { db, bankId, borrowerId } = makeWorld(1_000_000);
      const native = db as unknown as Db;
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(native);
      await db
        .collection("gameConfig")
        .updateOne(
          { _id: "default" },
          { $set: { bankConstructionFinanceEnabled: true, treasuryCashLedgerEnabled: true } }
        );
      const originated = await originateLoan(
        native,
        bankId,
        { type: "corporation", id: borrowerId },
        PRINCIPAL,
        TERM
      );
      if (!originated.ok) throw new Error(originated.error);
      await db.collection("bankLoans").updateOne(
        { _id: originated.loan._id },
        {
          $set: {
            constructionCollateral: {
              claimId: "crash-pledge",
              sectorId: new ObjectId(),
              quotedCostLocal: 20_000,
              constructionCostLocal: 20_000,
            },
          },
        }
      );
      const initialMoney = money(db);
      // Construction loans settle in one bank-level batch per turn.
      const key = `loan-service-construction-batch:${bankId}:${START + 1}`;
      const crash = withInjectedCrash(db, {
        collection: boundary === "borrower debit" ? "corporations" : "bankMoneyMoves",
        op: "updateOne",
        onCall: 1,
        afterWrite: true,
        matches: (args) => {
          const filter = args[0] as Record<string, unknown>;
          const update = args[1] as {
            $inc?: Record<string, unknown>;
            $set?: Record<string, unknown>;
          };
          return boundary === "borrower debit"
            ? Number(update.$inc?.liquidCapital) < 0 &&
                (update.$set?.pendingMoneyMoveReceipt as { key?: string } | undefined)?.key === key
            : filter._id === key && update.$set?.status === "applied";
        },
      });
      await expect(processBankingTurn(crash.db, START + 1)).rejects.toBeInstanceOf(InjectedCrash);
      if (boundary === "borrower debit") {
        // The turn is retried before recovery runs. The retry must not take
        // a second payment, and must not release the lease guarding the
        // crashed move's undelivered credit.
        const cashAfterCrash = corp(db, borrowerId).liquidCapital;
        await processBankingTurn(native, START + 1);
        expect(corp(db, borrowerId).liquidCapital).toBe(cashAfterCrash);
        expect(
          (await native.collection("corporations").findOne({ _id: bankId }))
            ?.bankConstructionFunding
        ).toMatchObject({ kind: "servicing", service: { key } });
        expect(theLoan(db).constructionSettlementOwner).toBe(key);
      }
      const bank = await native.collection("corporations").findOne({ _id: bankId });
      expect(bank?.bankConstructionFunding).toMatchObject({ kind: "servicing", service: { key } });
      const revocation = await revokeCharter(native, bankId, "lease test");
      expect(revocation.ok).toBe(false);
      const recovery = await recoverBankingSettlements(native, START + 2);
      expect(recovery.stillPartial).toEqual([]);
      expect(
        (await native.collection("corporations").findOne({ _id: bankId }))?.bankConstructionFunding
      ).toBeUndefined();
      expect(theLoan(db).constructionSettlementOwner).toBeUndefined();
      expect(theLoan(db).outstanding).toBeLessThan(PRINCIPAL);
      expect(corp(db, bankId).bankCharter!.totalLoans).toBeCloseTo(theLoan(db).outstanding);
      expect(money(db)).toBeCloseTo(initialMoney);
      const after = money(db);
      const outstanding = theLoan(db).outstanding;
      await recoverBankingSettlements(native, START + 2);
      expect(money(db)).toBe(after);
      expect(theLoan(db).outstanding).toBe(outstanding);
    }
  );
  it.each([false, true])(
    "retains security until payoff or funded foreclosure (default=%s)",
    async (defaults) => {
      const { db, bankId, borrowerId } = makeWorld(1_000_000);
      await db
        .collection("gameConfig")
        .updateOne(
          { _id: "default" },
          { $set: { bankConstructionFinanceEnabled: true, treasuryCashLedgerEnabled: true } }
        );
      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
      const originated = await originateLoan(
        db as unknown as Db,
        bankId,
        { type: "corporation", id: borrowerId },
        PRINCIPAL,
        TERM
      );
      if (!originated.ok) throw new Error(originated.error);
      const sectorId = new ObjectId();
      const claimId = "pledged-build";
      await db.collection("bankLoans").updateOne(
        { _id: originated.loan._id },
        {
          $set: {
            constructionCollateral: {
              claimId,
              sectorId,
              quotedCostLocal: 20_000,
              constructionCostLocal: 20_000,
            },
            constructionSettlementOwner: `construction:${claimId}:funding`,
          },
        }
      );
      db.seed("corporateSectors", [
        {
          _id: sectorId,
          corporationId: borrowerId,
          countryId: "US",
          constructionFinancing: {
            borrowerId: String(borrowerId),
            currency: "USD",
            order: { startTurn: START },
            claimId,
            loanId: String(originated.loan._id),
            bankId: String(bankId),
            charteredTurn: originated.loan.charteredTurn,
            status: "building",
            escrowLocal: 0,
            loanFunded: true,
            borrowerContributionPaid: true,
          },
        },
      ]);
      if (defaults) corp(db, borrowerId).liquidCapital = 0;
      const before = money(db);
      const last = defaults ? START + ARREARS_DEFAULT_TURNS : START + TERM;
      for (let turn = START + 1; turn <= last; turn++) {
        await processBankingTurn(db as unknown as Db, turn);
        expect(theLoan(db).constructionSettlementOwner).toBeUndefined();
        expect(corp(db, bankId).bankCharter!.totalLoans).toBeCloseTo(
          theLoan(db).status === "defaulted" ? 0 : theLoan(db).outstanding,
          6
        );
        expect(money(db)).toBeCloseTo(before, 6);
      }
      const sector = await db.collection("corporateSectors").findOne({ _id: sectorId });
      expect(sector).toMatchObject({
        constructionFinancing: {
          status: defaults ? "building" : "released",
          ...(defaults ? { defaultedTurn: last } : {}),
        },
      });
      expect(theLoan(db).status).toBe(defaults ? "defaulted" : "repaid");
    }
  );

  it("waits for a cancellation receipt to finish before quoting a repayment", async () => {
    const { db, bankId, borrowerId } = makeWorld(1_000_000);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const originated = await originateLoan(
      db as unknown as Db,
      bankId,
      { type: "corporation", id: borrowerId },
      PRINCIPAL,
      TERM
    );
    if (!originated.ok) throw new Error(originated.error);
    const sectorId = new ObjectId();
    await db.collection("bankLoans").updateOne(
      { _id: originated.loan._id },
      {
        $set: {
          constructionCollateral: {
            claimId: "claim",
            sectorId,
            quotedCostLocal: 20_000,
            constructionCostLocal: 20_000,
          },
          constructionSettlementOwner: "construction:claim:cancel",
        },
      }
    );
    const cash = corp(db, borrowerId).liquidCapital;
    await processBankingTurn(db as unknown as Db, START + 1);
    expect(corp(db, borrowerId).liquidCapital).toBe(cash);
    expect(theLoan(db).outstanding).toBe(PRINCIPAL);
    expect(theLoan(db).lastProcessedTurn).toBeUndefined();
  });
  it("services a whole construction book in one batch and recovers every loan it owns", async () => {
    const { db, bankId, borrowerId } = makeWorld(1_000_000);
    const native = db as unknown as Db;
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(native);
    await db
      .collection("gameConfig")
      .updateOne(
        { _id: "default" },
        { $set: { bankConstructionFinanceEnabled: true, treasuryCashLedgerEnabled: true } }
      );
    const secondBorrowerId = new ObjectId();
    db.seed("corporations", [
      {
        _id: secondBorrowerId,
        name: "Second Borrower",
        type: "manufacturing",
        countryId: "US",
        liquidCapital: 1_000_000,
        liquidCurrencyCode: "USD",
        userId: new ObjectId(),
      },
    ]);
    db.seed(
      "corporationHistory",
      Array.from({ length: 12 }, (_, i) => ({
        _id: new ObjectId(),
        corporationId: secondBorrowerId,
        turn: START - 11 + i,
        income: 200_000,
      }))
    );
    const pledge = (claimId: string) => ({
      claimId,
      sectorId: new ObjectId(),
      quotedCostLocal: 20_000,
      constructionCostLocal: 20_000,
    });
    const ids: ObjectId[] = [];
    for (const [borrower, claimId] of [
      [borrowerId, "first"],
      [borrowerId, "second"],
      [secondBorrowerId, "third"],
      [secondBorrowerId, "unfinished"],
    ] as const) {
      const originated = await originateLoan(
        native,
        bankId,
        { type: "corporation", id: borrower },
        PRINCIPAL,
        TERM
      );
      if (!originated.ok) throw new Error(originated.error);
      ids.push(originated.loan._id);
      await db.collection("bankLoans").updateOne(
        { _id: originated.loan._id },
        {
          $set: {
            constructionCollateral: pledge(claimId),
            // A cancellation receipt still owns the last loan.
            ...(claimId === "unfinished"
              ? { constructionSettlementOwner: "construction:unfinished:cancel" }
              : {}),
          },
        }
      );
    }
    const loanById = (id: ObjectId) =>
      db
        .collection("bankLoans")
        .docs.find((d) => (d._id as ObjectId).equals(id)) as unknown as BankLoan;
    const key = `loan-service-construction-batch:${bankId}:${START + 1}`;
    const initialMoney = money(db);

    // Crash once the batch's receipt is applied but before the lease is released.
    const crash = withInjectedCrash(db, {
      collection: "bankMoneyMoves",
      op: "updateOne",
      onCall: 1,
      afterWrite: true,
      matches: (args) => {
        const filter = args[0] as Record<string, unknown>;
        const update = args[1] as { $set?: Record<string, unknown> };
        return filter._id === key && update.$set?.status === "applied";
      },
    });
    await expect(processBankingTurn(crash.db, START + 1)).rejects.toBeInstanceOf(InjectedCrash);
    expect(
      (await native.collection("corporations").findOne({ _id: bankId }))?.bankConstructionFunding
    ).toMatchObject({
      kind: "servicing",
      loanId: String(ids[0]),
      service: { key, loanIds: ids.map(String) },
    });
    for (const id of ids.slice(0, 3)) expect(loanById(id).constructionSettlementOwner).toBe(key);
    expect(loanById(ids[3]).constructionSettlementOwner).toBe("construction:unfinished:cancel");

    const recovery = await recoverBankingSettlements(native, START + 2);
    expect(recovery.stillPartial).toEqual([]);
    expect(
      (await native.collection("corporations").findOne({ _id: bankId }))?.bankConstructionFunding
    ).toBeUndefined();
    for (const id of ids.slice(0, 3)) {
      expect(loanById(id).constructionSettlementOwner).toBeUndefined();
      expect(loanById(id).lastProcessedTurn).toBe(START + 1);
      expect(loanById(id).outstanding).toBeLessThan(PRINCIPAL);
    }
    // The foreign-owned loan was neither charged nor advanced.
    expect(loanById(ids[3]).constructionSettlementOwner).toBe("construction:unfinished:cancel");
    expect(loanById(ids[3]).lastProcessedTurn).toBeUndefined();
    expect(loanById(ids[3]).outstanding).toBe(PRINCIPAL);
    expect(money(db)).toBeCloseTo(initialMoney, 6);
    const book = ids.reduce((sum, id) => sum + loanById(id).outstanding, 0);
    expect(corp(db, bankId).bankCharter!.totalLoans).toBeCloseTo(book, 6);
    // One journaled move for the three, none per loan.
    const moves = db.collection("bankMoneyMoves").docs as { _id: string; turn?: number }[];
    expect(moves.filter((move) => move._id === key)).toHaveLength(1);
    expect(moves.filter((move) => move._id.startsWith("loan-service:"))).toHaveLength(0);

    // The next turn services the batch again without a crash and releases cleanly.
    await processBankingTurn(native, START + 2);
    for (const id of ids.slice(0, 3)) {
      expect(loanById(id).lastProcessedTurn).toBe(START + 2);
      expect(loanById(id).constructionSettlementOwner).toBeUndefined();
    }
    expect(
      (await native.collection("corporations").findOne({ _id: bankId }))?.bankConstructionFunding
    ).toBeUndefined();
    expect(money(db)).toBeCloseTo(initialMoney, 6);
  });
  async function constructionWorld(withPlainLoan = false) {
    const { db, bankId, borrowerId } = makeWorld(1_000_000);
    const native = db as unknown as Db;
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(native);
    await db
      .collection("gameConfig")
      .updateOne(
        { _id: "default" },
        { $set: { bankConstructionFinanceEnabled: true, treasuryCashLedgerEnabled: true } }
      );
    const ids: ObjectId[] = [];
    for (const claimId of ["a", "b", ...(withPlainLoan ? ["plain"] : [])]) {
      const originated = await originateLoan(
        native,
        bankId,
        { type: "corporation", id: borrowerId },
        PRINCIPAL,
        TERM
      );
      if (!originated.ok) throw new Error(originated.error);
      ids.push(originated.loan._id);
      if (claimId === "plain") continue;
      await db.collection("bankLoans").updateOne(
        { _id: originated.loan._id },
        {
          $set: {
            constructionCollateral: {
              claimId,
              sectorId: new ObjectId(),
              quotedCostLocal: 20_000,
              constructionCostLocal: 20_000,
            },
          },
        }
      );
    }
    const loanById = (id: ObjectId) =>
      db
        .collection("bankLoans")
        .docs.find((d) => (d._id as ObjectId).equals(id)) as unknown as BankLoan;
    return { db, native, bankId, borrowerId, ids, loanById };
  }

  it.each([
    ["after the lease, before any lock", "bankLoans", "updateMany", false],
    ["after the locks clear, before the lease clears", "corporations", "updateOne", false],
  ] as const)(
    "leaves nothing a later turn cannot clear when the batch crashes %s",
    async (_label, collection, op, afterWrite) => {
      const { db, native, bankId, ids, loanById } = await constructionWorld();
      const key = `loan-service-construction-batch:${bankId}:${START + 1}`;
      const before = money(db);
      const crash = withInjectedCrash(db, {
        collection,
        op,
        onCall: 1,
        afterWrite,
        matches: (args) => {
          const filter = args[0] as Record<string, unknown>;
          const update = args[1] as {
            $set?: Record<string, unknown>;
            $unset?: Record<string, unknown>;
          };
          return collection === "bankLoans"
            ? (update.$set as { constructionSettlementOwner?: string } | undefined)
                ?.constructionSettlementOwner === key
            : filter["bankConstructionFunding.service.key"] === key &&
                "bankConstructionFunding" in (update.$unset ?? {});
        },
      });
      await expect(processBankingTurn(crash.db, START + 1)).rejects.toBeInstanceOf(InjectedCrash);
      expect(
        (await native.collection("corporations").findOne({ _id: bankId }))?.bankConstructionFunding
      ).toMatchObject({ service: { key } });

      const recovery = await recoverBankingSettlements(native, START + 2);
      expect(recovery.stillPartial).toEqual([]);
      expect(
        (await native.collection("corporations").findOne({ _id: bankId }))?.bankConstructionFunding
      ).toBeUndefined();
      for (const id of ids) expect(loanById(id).constructionSettlementOwner).toBeUndefined();
      expect(money(db)).toBeCloseTo(before, 6);

      // The next turn services both loans normally.
      await processBankingTurn(native, START + 2);
      for (const id of ids) expect(loanById(id).lastProcessedTurn).toBe(START + 2);
      expect(money(db)).toBeCloseTo(before, 6);
    }
  );

  it("charges a construction borrower's plain loan once, in the plain batch", async () => {
    const { db, native, borrowerId, ids, loanById } = await constructionWorld(true);
    const cash = corp(db, borrowerId).liquidCapital;
    await processBankingTurn(native, START + 1);
    const plain = ids[2];
    expect(loanById(plain).lastProcessedTurn).toBe(START + 1);
    const moves = db.collection("bankMoneyMoves").docs as {
      _id: string;
      legs?: { kind: string; amount: number; filter?: { _id?: unknown } }[];
    }[];
    // Nothing per loan, and the plain loan only under the plain batch.
    expect(moves.filter((move) => move._id.startsWith("loan-service:"))).toHaveLength(0);
    const charged = moves
      .filter((move) => move._id.includes(`:${START + 1}`) && move._id.startsWith("loan-service"))
      .flatMap((move) => move.legs ?? [])
      .filter((leg) => leg.kind === "debit")
      .reduce((sum, leg) => sum + leg.amount, 0);
    expect(cash - corp(db, borrowerId).liquidCapital).toBeCloseTo(charged, 6);
    for (const id of ids) expect(loanById(id).lastProcessedTurn).toBe(START + 1);
  });
});
