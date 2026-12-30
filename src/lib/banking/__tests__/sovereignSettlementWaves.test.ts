import { ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type {
  BankSovereignClaim,
  FederalBudget,
  FundedSovereignCouponClaim,
} from "@/lib/db/types/budget";
import { settleBankSovereignClaims } from "../bankSovereignClaims";
import {
  planSovereignCouponWaveBudget,
  settleSovereignCouponWave,
} from "../sovereignCouponBatchPayout";

const witness = {
  rates: new Map(),
  nppCurrencies: new Map(),
  fundCurrencies: new Map(),
  bondPoolBalances: new Map(),
};

describe("sovereign settlement waves", () => {
  it("debits both budgets and sums credits to their shared payee", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const holder = new ObjectId();
    const budgets = ["CA", "GB"].map((budgetId) => {
      const claim: FundedSovereignCouponClaim = {
        id: `sovereign-coupon:${budgetId}:7`,
        countryId: budgetId,
        bondId: String(new ObjectId()),
        currencyCode: "USD",
        dueTurn: 7,
        amountLocal: 25,
        anchorRate: 1,
        holders: [
          {
            kind: "character",
            id: String(holder),
            currencyCode: "USD",
            amountLocal: 25,
            amountAnchor: 25,
            personalBalancePath: "cashOnHand",
          },
        ],
      };
      return { budgetId, anchorRate: 1, claims: [claim] };
    });
    memory.seed(
      "federalBudget",
      budgets.map(({ budgetId }) => ({
        _id: budgetId,
        treasuryCashLocal: 100,
        treasuryBalance: 75,
      }))
    );
    memory.seed("characters", [{ _id: holder, cashOnHand: 0 }]);
    memory.seed(
      "sovereignCouponClaims",
      budgets.map(({ budgetId, claims: [claim] }) => ({
        _id: claim!.id,
        budgetId,
        claim,
      }))
    );
    const write = vi.spyOn(memory.collection("characters"), "bulkWrite");
    expect(await settleSovereignCouponWave(db, 7, budgets, witness)).toBe(true);
    expect(write).toHaveBeenCalledOnce();
    expect(memory.collection("federalBudget").docs.map((row) => row.treasuryCashLocal)).toEqual([
      75, 75,
    ]);
    expect(memory.collection("federalBudget").docs.map((row) => row.treasuryBalance)).toEqual([
      75, 75,
    ]);
    expect(memory.collection("characters").docs[0].cashOnHand).toBe(50);
    expect(memory.collection("bankMoneyMoves").docs).toHaveLength(2);
    expect(await settleSovereignCouponWave(db, 7, budgets, witness)).toBe(false);
    expect(memory.collection("characters").docs[0].cashOnHand).toBe(50);
  });

  it("keeps a clean budget in the wave when another pool needs precise cash storage", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const claims = [
      { countryId: "US", currencyCode: "USD" },
      { countryId: "JP", currencyCode: "JPY" },
    ] as const;
    const context = {
      ...witness,
      bondPoolBalances: new Map([
        ["USD", { cashLocal: 10 }],
        ["JPY", { cashLocal: 2 ** 45 - 1 }],
      ]),
    };
    const budgets = claims.map(({ countryId, currencyCode }) => {
      const claim: FundedSovereignCouponClaim = {
        id: `sovereign-coupon:${countryId}:7`,
        countryId,
        currencyCode,
        bondId: String(new ObjectId()),
        dueTurn: 7,
        amountLocal: 25,
        anchorRate: 1,
        holders: [{ kind: "publicFloat", currencyCode, amountLocal: 25, amountAnchor: 25 }],
      };
      return { id: countryId, claim };
    });
    memory.seed(
      "federalBudget",
      budgets.map(({ id }) => ({ _id: id, treasuryCashLocal: 100 }))
    );
    memory.seed(
      "sovereignCouponClaims",
      budgets.map(({ id, claim }) => ({ _id: claim.id, budgetId: id, claim }))
    );
    memory.seed(
      "bondMarketPools",
      [...context.bondPoolBalances].map(([_id, pool]) => ({ _id, ...pool }))
    );
    const wave = budgets.flatMap(({ id, claim }) => {
      const planned = planSovereignCouponWaveBudget(
        id,
        {
          cashBound: 100,
          priorMoves: [],
          batches: [],
          claims: [claim],
          fresh: [],
          readyClaimIds: new Set([claim.id]),
          skipped: false,
        },
        100,
        1,
        7,
        undefined,
        context
      );
      return planned ? [planned] : [];
    });
    expect(wave.map(({ budgetId }) => budgetId)).toEqual(["US"]);
    expect(await settleSovereignCouponWave(db, 7, wave, context)).toBe(true);
    expect(
      memory.collection("federalBudget").docs.map(({ treasuryCashLocal }) => treasuryCashLocal)
    ).toEqual([75, 100]);
  });

  it("rolls back both budget debits when a shared coupon payee is missing", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const budgets = ["CA", "GB"].map((budgetId) => {
      const claim: FundedSovereignCouponClaim = {
        id: `sovereign-coupon:${budgetId}:7`,
        countryId: budgetId,
        bondId: String(new ObjectId()),
        currencyCode: "USD",
        dueTurn: 7,
        amountLocal: 25,
        anchorRate: 1,
        holders: [
          {
            kind: "character",
            id: String(new ObjectId()),
            currencyCode: "USD",
            amountLocal: 25,
            amountAnchor: 25,
            personalBalancePath: "cashOnHand",
          },
        ],
      };
      return { budgetId, anchorRate: 1, claims: [claim] };
    });
    memory.seed(
      "federalBudget",
      budgets.map(({ budgetId }) => ({ _id: budgetId, treasuryCashLocal: 100 }))
    );
    memory.seed(
      "sovereignCouponClaims",
      budgets.map(({ budgetId, claims: [claim] }) => ({
        _id: claim!.id,
        budgetId,
        claim,
      }))
    );
    expect(await settleSovereignCouponWave(db, 7, budgets, witness)).toBe(false);
    expect(memory.collection("federalBudget").docs.map((row) => row.treasuryCashLocal)).toEqual([
      100, 100,
    ]);
    expect(
      memory.collection("sovereignCouponClaims").docs.every((row) => row.settledTurn === undefined)
    ).toBe(true);
    expect(memory.collection("bankMoneyMoves").docs).toHaveLength(0);
  });

  it("funds and releases two bank claims with their exact receipt keys and balances", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const bankId = new ObjectId();
    const claims: BankSovereignClaim[] = [10, 15].map((amountLocal, i) => ({
      id: `bank-coupon:${i}`,
      kind: "coupon",
      bankId: String(bankId),
      charteredTurn: 1,
      currencyCode: "USD",
      countryId: "US",
      turn: 6,
      amountLocal,
      anchorRate: 1,
      treasuryCashLedgerEnabled: true,
      ledgerShadow: true,
    }));
    const budget = {
      _id: "federal",
      countryId: "US",
      treasuryCashLocal: 100,
      treasuryBalance: -5,
      bankSovereignClaims: claims,
    } satisfies Pick<
      FederalBudget,
      "_id" | "countryId" | "treasuryCashLocal" | "treasuryBalance" | "bankSovereignClaims"
    >;
    memory.seed("federalBudget", [budget]);
    memory.seed("corporations", [
      {
        _id: bankId,
        bankCharter: {
          status: "active",
          currency: "USD",
          charteredTurn: 1,
          cashReserves: 5,
        },
      },
    ]);

    expect(await settleBankSovereignClaims(db, budget, 7)).toEqual({
      paidClaimIds: claims.map(({ id }) => id),
    });
    expect(memory.collection("federalBudget").docs[0]).toMatchObject({
      treasuryCashLocal: 75,
      treasuryBalance: -30,
      bankSovereignClaims: [],
    });
    expect(memory.collection("corporations").docs[0].bankCharter).toMatchObject({
      cashReserves: 30,
      sovereignCouponIncomePaidLifetime: 25,
    });
    expect(memory.collection("ledgerEntries").docs).toHaveLength(4);
    expect(memory.collection("bankMoneyMoves").docs.map(({ _id }) => _id)).toEqual([
      "bank-coupon:0:funding:7",
      "bank-coupon:0:bank:7",
      "bank-coupon:1:funding:7",
      "bank-coupon:1:bank:7",
    ]);
  });

  it("orders player coupon claims ahead of older synthetic pool claims in wave planning and hands off partial paydowns", () => {
    const holder = new ObjectId();
    const olderPool: FundedSovereignCouponClaim = {
      id: "sovereign-coupon:pool:5",
      countryId: "TR",
      bondId: String(new ObjectId()),
      currencyCode: "TRY",
      dueTurn: 5,
      amountLocal: 80,
      anchorRate: 1,
      holders: [{ kind: "publicFloat", currencyCode: "TRY", amountLocal: 80, amountAnchor: 80 }],
    };
    const newerPlayer: FundedSovereignCouponClaim = {
      id: "sovereign-coupon:player:9",
      countryId: "TR",
      bondId: String(new ObjectId()),
      currencyCode: "TRY",
      dueTurn: 9,
      amountLocal: 60,
      anchorRate: 1,
      holders: [
        {
          kind: "character",
          id: String(holder),
          currencyCode: "TRY",
          amountLocal: 60,
          amountAnchor: 60,
          personalBalancePath: "cashOnHand",
        },
      ],
    };

    // With 100 cash, player (60) wins over older pool (80).
    const planned = planSovereignCouponWaveBudget(
      "TR",
      {
        cashBound: 100,
        priorMoves: [],
        batches: [],
        claims: [olderPool, newerPlayer],
        fresh: [],
        readyClaimIds: new Set([olderPool.id, newerPlayer.id]),
        skipped: false,
      },
      100,
      1,
      10,
      undefined,
      witness
    );
    expect(planned?.claims.map((claim) => claim.id)).toEqual([newerPlayer.id]);

    // With 40 cash (< 60 player claim), wave returns undefined so the per-budget
    // lane executes the pro-rata partial paydown instead of paying synthetic pool claims.
    const handedOff = planSovereignCouponWaveBudget(
      "TR",
      {
        cashBound: 40,
        priorMoves: [],
        batches: [],
        claims: [
          {
            ...olderPool,
            amountLocal: 30,
            holders: [{ ...olderPool.holders[0]!, amountLocal: 30, amountAnchor: 30 }],
          },
          newerPlayer,
        ],
        fresh: [],
        readyClaimIds: new Set([olderPool.id, newerPlayer.id]),
        skipped: false,
      },
      40,
      1,
      10,
      undefined,
      witness
    );
    expect(handedOff).toBeUndefined();
  });
});
