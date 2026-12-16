import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { BankLoan } from "@/lib/db/types/bank";
import { decideNamedLoanRepayment } from "../rules/namedLoanRepayment";
import { settleTransition } from "../settlementJournal";
import { repayNamedLoan } from "../loanRepayment";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/audit/recordAudit", () => ({
  recordAudit: vi.fn(),
  recordAuditBulk: vi.fn(),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTx: vi.fn().mockResolvedValue(undefined),
}));

function setupWorld(loanOverrides: Partial<BankLoan> = {}) {
  const memory = createInMemoryDb();
  const bankId = new ObjectId();
  const borrowerId = new ObjectId();
  const loanId = new ObjectId();

  memory.seed("gameState", [{ _id: "current", currentTurn: 120 }]);
  memory.seed("corporations", [
    {
      _id: bankId,
      name: "Chase National",
      countryId: "US",
      liquidCurrencyCode: "USD",
      liquidCapital: 1_000_000,
      bankCharter: {
        type: "universal",
        status: "active",
        currency: "USD",
        charteredTurn: 10,
        cashReserves: 500_000,
        totalLoans: 100_000,
        totalDeposits: 400_000,
      },
    },
    {
      _id: borrowerId,
      name: "Acme Steel",
      countryId: "US",
      liquidCurrencyCode: "USD",
      liquidCapital: 250_000,
    },
  ]);

  const loan: BankLoan = {
    _id: loanId,
    bankCorporationId: bankId,
    charteredTurn: 10,
    currency: "USD",
    borrowerType: "corporation",
    borrowerId,
    principal: 100_000,
    outstanding: 100_000,
    ratePercent: 6,
    originatedTurn: 100,
    termTurns: 48,
    status: "current",
    ...loanOverrides,
  };
  memory.seed("bankLoans", [{ ...loan }]);

  return { memory, db: memory as unknown as Db, bankId, borrowerId, loanId, loan };
}

describe("repayNamedLoan concurrency and locking", () => {
  it("serializes concurrent partial paydowns on standard loans without double-debit or stale overwrite", async () => {
    const { memory, db, bankId, borrowerId, loanId } = setupWorld();

    // Two concurrent partial paydowns triggered at the same instant (e.g. double-click).
    const [first, second] = await Promise.all([
      repayNamedLoan(db, loanId, 25_000, "cmd-a"),
      repayNamedLoan(db, loanId, 25_000, "cmd-b"),
    ]);

    const results = [first, second];
    const successes = results.filter((r) => r.ok);
    const conflicts = results.filter((r) => !r.ok && r.conflict);

    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(1);

    const borrower = await memory.collection("corporations").findOne({ _id: borrowerId });
    const bank = await memory.collection("corporations").findOne({ _id: bankId });
    const loan = await memory.collection("bankLoans").findOne({ _id: loanId });

    // Exactly one $25,000 paydown applied; lock released cleanly afterward.
    expect(borrower?.liquidCapital).toBe(225_000);
    expect((bank?.bankCharter as { cashReserves: number }).cashReserves).toBe(525_000);
    expect((bank?.bankCharter as { totalLoans: number }).totalLoans).toBe(75_000);
    expect(loan?.outstanding).toBe(75_000);
    expect(loan?.status).toBe("current");
    expect(loan?.constructionSettlementOwner).toBeUndefined();
    expect(loan?.repaymentLockAt).toBeUndefined();
  });

  it("blocks concurrent full payoff double-click and rejects a follow-up payoff after repaid", async () => {
    const { memory, db, bankId, borrowerId, loanId } = setupWorld();

    const [first, second] = await Promise.all([
      repayNamedLoan(db, loanId, "payOff", "payoff-a"),
      repayNamedLoan(db, loanId, "payOff", "payoff-b"),
    ]);

    expect([first, second].filter((r) => r.ok)).toHaveLength(1);
    expect([first, second].filter((r) => !r.ok)).toHaveLength(1);

    // A third request arriving after the lock is released sees status="repaid" and does nothing.
    const third = await repayNamedLoan(db, loanId, "payOff", "payoff-c");
    expect(third.ok).toBe(false);

    const borrower = await memory.collection("corporations").findOne({ _id: borrowerId });
    const bank = await memory.collection("corporations").findOne({ _id: bankId });
    const loan = await memory.collection("bankLoans").findOne({ _id: loanId });

    expect(borrower?.liquidCapital).toBe(150_000);
    expect((bank?.bankCharter as { cashReserves: number }).cashReserves).toBe(600_000);
    expect((bank?.bankCharter as { totalLoans: number }).totalLoans).toBe(0);
    expect(loan?.outstanding).toBe(0);
    expect(loan?.status).toBe("repaid");
    expect(loan?.constructionSettlementOwner).toBeUndefined();
  });

  it("refuses a competing repayment while an active in-flight lock is held", async () => {
    const { memory, db, borrowerId, loanId } = setupWorld({
      constructionSettlementOwner: "loan-early-repay:other:120:live",
      repaymentLockAt: new Date(),
    });

    const res = await repayNamedLoan(db, loanId, 20_000, "cmd-blocked");
    expect(res).toMatchObject({ ok: false, conflict: true });

    const borrower = await memory.collection("corporations").findOne({ _id: borrowerId });
    expect(borrower?.liquidCapital).toBe(250_000);
  });

  it("reclaims an expired abandoned repayment lock that never started a journal record", async () => {
    const { memory, db, borrowerId, loanId } = setupWorld();
    await memory.collection("bankLoans").updateOne(
      { _id: loanId },
      {
        $set: {
          constructionSettlementOwner: `loan-early-repay:${loanId.toHexString()}:120:crashed`,
          repaymentLockAt: new Date(Date.now() - 120_000),
        },
      }
    );

    const res = await repayNamedLoan(db, loanId, 20_000, "cmd-recover");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.remainingOutstanding).toBe(80_000);

    const borrower = await memory.collection("corporations").findOne({ _id: borrowerId });
    const loan = await memory.collection("bankLoans").findOne({ _id: loanId });
    expect(borrower?.liquidCapital).toBe(230_000);
    expect(loan?.outstanding).toBe(80_000);
    expect(loan?.constructionSettlementOwner).toBeUndefined();
  });

  it("computes payOff from the fresh locked loan balance including accrued unpaid interest", async () => {
    const { memory, db, bankId, borrowerId, loanId } = setupWorld({
      status: "arrears",
      arrearsTurns: 2,
      outstanding: 40_000,
      unpaidInterest: 1_500,
    });

    const res = await repayNamedLoan(db, loanId, "payOff", "cmd-arrears-payoff");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.payment).toBe(41_500);
    expect(res.interestPaid).toBe(1_500);
    expect(res.principalPaid).toBe(40_000);
    expect(res.remainingOutstanding).toBe(0);

    const borrower = await memory.collection("corporations").findOne({ _id: borrowerId });
    const bank = await memory.collection("corporations").findOne({ _id: bankId });
    const loan = await memory.collection("bankLoans").findOne({ _id: loanId });
    expect(borrower?.liquidCapital).toBe(208_500);
    expect((bank?.bankCharter as { cashReserves: number }).cashReserves).toBe(541_500);
    expect((bank?.bankCharter as { totalLoans: number }).totalLoans).toBe(60_000);
    expect(loan?.status).toBe("repaid");
    expect(loan?.unpaidInterest).toBe(0);
  });

  it("refuses to overwrite a newer loan balance if a stale repayment projection executes", async () => {
    const { memory, db, bankId, loanId, loan: staleLoan } = setupWorld({ outstanding: 100_000 });

    const evaluated = decideNamedLoanRepayment({
      loan: staleLoan,
      amount: 25_000,
      borrowerAvailable: 250_000,
      turn: 120,
      creditTarget: {
        collection: "corporations",
        filter: { _id: { $oid: bankId.toHexString() } },
        path: "bankCharter.cashReserves",
        note: "early repayment reaches the lending bank",
      },
      commandId: "stale-cmd",
    });
    expect(evaluated.allowed).toBe(true);
    if (!evaluated.allowed) return;

    // Simulate a newer write changing outstanding before the stale projection lands.
    await memory
      .collection("bankLoans")
      .updateOne({ _id: loanId }, { $set: { outstanding: 60_000 } });

    const settled = await settleTransition(db, evaluated.transition);
    expect(settled.status).toBe("partial");
    const loanAfter = await memory.collection("bankLoans").findOne({ _id: loanId });
    expect(loanAfter?.outstanding).toBe(60_000);
  });
});
