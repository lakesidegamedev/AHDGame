import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { makeCorporation } from "@/lib/test-utils/factories";
import { BANKING_POLICY_ALL_ON } from "@/lib/banking/rules/policy";
import type { BankingSnapshot } from "@/lib/banking/rules/boundary";
import type { CorporateSector } from "@/lib/db/types";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";

vi.mock("@/lib/banking/constructionFinance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/banking/constructionFinance")>()),
  requestConstructionFinance: vi.fn(async (input: { principal: number }) =>
    input.principal > 100
      ? { ok: false, error: `Bank reserves cannot fund ${input.principal} anchor` }
      : input.principal > 50
        ? { ok: true, pending: true, loanId: "l", claimId: "c" }
        : { ok: true, pending: false, loanId: "l", claimId: "c" }
  ),
}));

import {
  attemptNppConstructionFinance,
  financeFailureReason,
  type NppConstructionFinanceCandidate,
} from "./nppConstructionFinanceAttempts";
import { requestConstructionFinance } from "@/lib/banking/constructionFinance";

const candidate = (principal: number) =>
  ({
    sector: { _id: new ObjectId() },
    corporation: { _id: new ObjectId() },
    bankId: new ObjectId(),
    principal,
    termTurns: 48,
    costLocal: principal,
    order: {},
  }) as never;

describe("NPP construction finance attempts", () => {
  it("buckets failure messages without their amounts", () => {
    expect(financeFailureReason("Bank reserves cannot fund 1,234.5 anchor")).toBe(
      "Bank reserves cannot fund # anchor"
    );
    expect(financeFailureReason(undefined)).toBe("unknown");
  });

  it("counts funded, pending and failed, and tallies why the failures failed", async () => {
    const db = createMockDb();
    const requests = [candidate(10), candidate(60), candidate(200), candidate(300)];
    const result = await attemptNppConstructionFinance({
      db: db as never,
      turn: 734,
      requests,
      backlogCount: 5,
    });
    expect(db.collection("corporateSectors").find).toHaveBeenCalledTimes(1);
    expect(db.collection("corporateSectors").findOne).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(requestConstructionFinance)
        .mock.calls.map(([request]) => request.preloadedExistingClaim)
    ).toEqual([{}, {}, {}, {}]);
    expect(result).toEqual({
      funded: 1,
      pending: 1,
      failed: 7,
      failureReasons: {
        "not attempted (no lender or over cap)": 5,
        "Bank reserves cannot fund # anchor": 2,
      },
    });
  });

  it("skips later larger requests to a bank after a reserve refusal", async () => {
    const db = createMockDb();
    const bankId = new ObjectId();
    const requests = [candidate(200), candidate(300), candidate(80)].map(
      (request: NppConstructionFinanceCandidate) => ({
        ...request,
        bankId,
      })
    );
    const result = await attemptNppConstructionFinance({
      db: db as never,
      turn: 734,
      requests,
      backlogCount: 0,
    });
    expect(
      vi.mocked(requestConstructionFinance).mock.calls.map(([request]) => request.principal)
    ).toEqual([200, 80]);
    expect(result.failed).toBe(2);
    expect(result.pending).toBe(1);
  });

  it.each([true, false])(
    "batches claims and receipts with manual approval %s",
    async (requireApproval) => {
      const { db, memory } = createTransactionalMemoryDb();
      const turn = 12;
      const bankId = new ObjectId();
      const bankSnapshot: BankingSnapshot = {
        turn,
        policy: BANKING_POLICY_ALL_ON,
        bankId: bankId.toHexString(),
        currency: "USD",
        charter: {
          type: "retail",
          status: "active",
          currency: "USD",
          charteredTurn: 2,
          cashReserves: 2_000_000,
          postedCapital: 1_000_000,
          npcDeposits: 1_000_000,
          totalDeposits: 1_000_000,
          totalLoans: 0,
          depositOffset: 0,
          lendingOffset: 2,
          requireApproval,
        },
        reserveRatio: 0.2,
        playerDepositsAreLiabilities: false,
        corporationLiquidCapital: 0,
        primeRate: 3,
        centralBankId: "US",
      };
      const bankCorporation = makeCorporation({ _id: bankId, bankCharter: bankSnapshot.charter! });
      const requests: NppConstructionFinanceCandidate[] = Array.from({ length: 2 }, () => {
        const corporation = makeCorporation({ liquidCapital: 50_000, liquidCurrencyCode: "USD" });
        return {
          corporation,
          sector: {
            _id: new ObjectId(),
            corporationId: corporation._id,
            stateId: "US-CA",
            sectorType: "manufacturing",
            forSale: null,
            strategyId: "standard",
            buildQueue: [],
          } as unknown as CorporateSector,
          bankId,
          costLocal: 100_000,
          principal: 75_000,
          termTurns: 48,
          order: { unitsOrdered: 100, costPaidAnchor: 100_000, startTurn: turn, onlineTurn: 16 },
          preloadedFundingContext: {
            turn,
            policy: BANKING_POLICY_ALL_ON,
            bankSnapshot,
            bankCorporation,
            cashWitnessContext: null,
            borrowerSnapshot: {
              type: "corporation",
              id: corporation._id.toHexString(),
              incomePerTurn: 10_000,
              committedPaymentPerTurn: 0,
              blocked: false,
              currencyMatches: true,
            },
          },
        };
      });
      memory.seed("gameConfig", [
        {
          _id: "default",
          privateBankingEnabled: true,
          treasuryCashLedgerEnabled: true,
          bankConstructionFinanceEnabled: true,
        },
      ]);
      memory.seed(
        "corporateSectors",
        requests.map(({ sector }) => ({ ...sector }))
      );
      memory.seed("corporations", [
        { ...bankCorporation },
        ...requests.map(({ corporation }) => ({ ...corporation })),
      ]);
      const fault = withInjectedCrash(memory, {
        collection: "bankMoneyMoves",
        op: "insertMany",
        onCall: 1,
        afterWrite: true,
      });
      const batch = { turn, requests, backlogCount: 0 };
      await expect(attemptNppConstructionFinance({ db: fault.db, ...batch })).rejects.toThrow();
      expect(fault.crashed).toBe(true);
      expect(memory.collection("bankLoans").docs).toHaveLength(0);
      expect(memory.collection("bankMoneyMoves").docs).toHaveLength(0);
      expect(
        memory.collection("corporateSectors").docs.every((row) => !row.constructionFinancing)
      ).toBe(true);

      const loanInsert = vi.spyOn(memory.collection("bankLoans"), "insertMany");
      await expect(attemptNppConstructionFinance({ db, ...batch })).resolves.toMatchObject({
        funded: requireApproval ? 0 : 2,
        pending: requireApproval ? 2 : 0,
        failed: 0,
      });
      expect(loanInsert).toHaveBeenCalledTimes(1);
      expect(memory.collection("gameConfig").docs[0].bankConstructionAdmissions).toEqual([]);
      const loans = memory.collection("bankLoans").docs;
      const receipts = memory.collection("bankMoneyMoves").docs;
      expect(loans).toHaveLength(2);
      expect(receipts.filter((row) => row.kind === "named_loan_request")).toHaveLength(2);
      expect(memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual([
        bankCorporation.liquidCapital,
        ...(requireApproval ? [50_000, 50_000] : [24_250, 24_250]),
      ]);
      for (const loan of loans) {
        expect(loan).toMatchObject({
          status: requireApproval ? "pending" : "current",
          outstanding: 75_000,
        });
        const key = `named_loan_request:${bankId}:${loan._id}`;
        expect(receipts.find((row) => row._id === key)).toMatchObject({
          _id: `named_loan_request:${bankId}:${loan._id}`,
          status: "applied",
          legs: [],
          projections: [{ applied: true }],
        });
      }
    }
  );
});
